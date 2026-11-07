"""文件字幕/歌词翻译的离线任务执行体。

HTTP 层只做校验与入队（见 ``subtitles.py``）：逐批调大模型、限流退避、
按原时间轴写出文件都由后台 worker 在这里完成，进度与取消统一走 TaskState。
"""

import logging
import tempfile
from pathlib import Path
from typing import List

from fastapi import HTTPException

from api.convert_translate import RateLimitBackoff, translate_cues, translation_usable
from api.db.file_manager import get_db
from api.languages import label as language_label

from .subtitles import (
    _load_lyrics_or_subtitle_content,
    _write_lrc_from_lines,
    _write_srt_from_lines,
)

logger = logging.getLogger(__name__)


def _check_cancelled(state) -> None:
    checker = getattr(state, "check_cancelled", None)
    if callable(checker):
        checker()


def _load_lines(db, file_id: str):
    """读取 sentence 行；这里不是 HTTP 上下文，把 HTTPException 换成能落进任务错误的异常。"""
    try:
        file, lines, fmt, _ = _load_lyrics_or_subtitle_content(db, file_id)
    except HTTPException as exc:
        raise RuntimeError(f"源文件不可用：{exc.detail}") from exc
    if not lines:
        raise RuntimeError("源文件无有效句子，无法翻译")
    return file, lines, fmt


def run_file_translate_job(state: dict, payload: dict) -> None:
    """逐语言翻译并写出文件；结果（含部分成功的文件）始终写回 ``state["result"]``。"""
    db = get_db()
    file, lines, fmt = _load_lines(db, payload["file_id"])
    provider = db.get_llm_provider(payload["provider_id"])
    if not provider:
        raise RuntimeError("大模型提供方不存在，请先在设置里配置")

    languages = list(payload.get("target_languages") or [])
    if not languages:
        raise RuntimeError("没有指定目标语言")
    bilingual = bool(payload.get("bilingual"))
    model_id = payload["model_id"]
    stem = Path(file.original_filename).stem
    ext = ".lrc" if fmt == "lrc" else ".srt"
    folder_id = getattr(file, "folder_id", None)
    created: List[dict] = []

    state.set_stage("translate", "字幕翻译")
    state["total"] = len(languages)
    state["done"] = 0
    state["progress"] = 0.0
    state["result"] = {"files": list(created)}

    def _on_limit_wait(attempt: int, maximum: int, seconds: float) -> None:
        state["message"] = (
            f"大模型限流，休眠 {int(seconds)} 秒后自动重试（第 {attempt}/{maximum} 次）…"
        )

    limit_backoff = RateLimitBackoff(
        on_wait=_on_limit_wait,
        check_cancelled=lambda: _check_cancelled(state),
    )

    def _save(generated_lines: List[dict], filename: str) -> None:
        """写临时文件再入库，避免直接覆盖存储目录里的同名文件。"""
        with tempfile.TemporaryDirectory() as temp_dir:
            out_path = Path(temp_dir) / filename
            if fmt == "lrc":
                _write_lrc_from_lines(generated_lines, out_path)
            else:
                _write_srt_from_lines(generated_lines, out_path)
            record = db.add_file(
                source_path=str(out_path),
                original_filename=filename,
                file_type=file.file_type,
                file_category="convert",
                folder_id=folder_id,
            )
        created.append({"id": record.id, "original_filename": record.original_filename})

    try:
        for index, lang in enumerate(languages):
            _check_cancelled(state)
            lang_name = language_label(lang)
            state["message"] = f"正在翻译为{lang_name}…"
            cues = [{"text": line.get("text") or ""} for line in lines]

            def _on_batch(
                batch_no: int,
                start: int,
                texts: List[str],
                total: int,
                total_batches: int,
                _index: int = index,
                _name: str = lang_name,
            ) -> None:
                _check_cancelled(state)
                state["message"] = (
                    f"翻译为{_name}：分片 {batch_no}/{total_batches}"
                    f"（第 {start + 1}-{min(start + len(texts), total)}/{total} 句）"
                )
                state["progress"] = round(
                    (_index + batch_no / max(total_batches, 1)) / len(languages) * 100, 1
                )

            translated = translate_cues(
                provider,
                model_id,
                lang,
                cues,
                _on_batch,
                check_cancelled=lambda: _check_cancelled(state),
                limit_backoff=limit_backoff,
            )
            if len(translated) != len(lines) or not translation_usable(
                translated, [cue["text"] for cue in cues]
            ):
                raise RuntimeError(f"翻译到{lang_name}时译文缺失过多，已中止生成")

            lines_target_only: List[dict] = []
            lines_bilingual: List[dict] = []
            for orig, trans in zip(lines, translated):
                target = (trans or "").strip()
                # 连同 end 等原时间轴字段一起带下去，翻译后字幕显示时长不变
                lines_target_only.append(dict(orig, text=target))
                if bilingual:
                    src = orig.get("text") or ""
                    line_text = f"{src} / {target}" if (src and target) else (target or src)
                    lines_bilingual.append(dict(orig, text=line_text))

            _save(lines_target_only, f"{stem}_{lang}{ext}")
            if bilingual:
                _save(lines_bilingual, f"{stem}_{lang}_bilingual{ext}")
            state["done"] = index + 1
            state["progress"] = round((index + 1) / len(languages) * 100, 1)

        state["progress"] = 100.0
        state["message"] = f"已生成 {len(created)} 个翻译文件"
        logger.info("文件翻译完成：%s，生成 %d 个文件", file.original_filename, len(created))
    finally:
        # 中途失败/取消也把已生成的文件留在结果里，避免产物在文件库里「查不到」
        state["result"] = {"files": list(created)}
