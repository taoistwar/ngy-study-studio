"""字幕/歌词内容读取与整句翻译。"""

import asyncio
import json
import tempfile
from pathlib import Path
from typing import List

from fastapi import APIRouter, HTTPException

from api.convert_translate import translate_cues, translation_usable
from api.db.file_manager import get_db
from api.utils.subtitle_parser import parse_lrc, parse_srt_cues

from .models import TranslateRequest

router = APIRouter()


def _load_lyrics_or_subtitle_content(db, file_id: str):
    """Load file and parse to lines. Raises HTTPException if not lyrics/subtitles."""
    file = db.get_file(file_id)
    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")
    if file.file_type not in ("lyrics", "subtitles"):
        raise HTTPException(status_code=400, detail="仅支持歌词(lyrics)或字幕(subtitles)类型文件")
    path = db.get_full_file_path(file.file_path)
    if not path.exists():
        raise HTTPException(status_code=404, detail="文件内容不存在")
    content = path.read_text(encoding="utf-8", errors="replace")
    ext = (path.suffix or "").lower()
    is_srt = ext == ".srt"
    if not content:
        return file, [], "srt" if is_srt else "lrc", content
    if is_srt:
        # SRT 的结束时间是原文件给的，不能靠「下一句开始时间」反推，
        # 否则字幕之间的空白会被填满，译文在屏幕上停留得比原文久
        lines = [
            {"time": p["start"], "end": p["end"], "text": p["text"]}
            for p in parse_srt_cues(content)
        ]
    else:
        lines = [{"time": p["time"], "text": p["text"]} for p in parse_lrc(content)]
    fmt = "srt" if is_srt else "lrc"
    return file, lines, fmt, content


# 翻译提示词与切批规则在 api/llm/translate.py，与课节语言版本共用


def _write_lrc_from_lines(lines: List[dict], output_path: Path) -> None:
    """Write LRC file from list of {time, text}."""
    with open(output_path, "w", encoding="utf-8") as f:
        for seg in lines:
            t = seg["time"]
            minutes = int(t // 60)
            secs = t % 60
            ts = f"{minutes:02d}:{secs:05.2f}"
            text = (seg.get("text") or "").strip()
            f.write(f"[{ts}]{text}\n")


def _write_srt_from_lines(lines: List[dict], output_path: Path) -> None:
    """Write SRT from {time, text, end?}; 有原始 end 就沿用，否则用下一句开始前 1ms。"""

    def fmt_ts(seconds: float) -> str:
        h = int(seconds // 3600)
        m = int((seconds % 3600) // 60)
        s = int(seconds % 60)
        ms = int((seconds % 1) * 1000)
        return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"

    with open(output_path, "w", encoding="utf-8") as f:
        for idx, seg in enumerate(lines):
            start = seg["time"]
            original_end = seg.get("end")
            if isinstance(original_end, (int, float)) and original_end > start:
                end = float(original_end)
            elif idx + 1 < len(lines):
                end = max(start + 0.01, lines[idx + 1]["time"] - 0.001)
            else:
                end = start + 5.0
            text = (seg.get("text") or "").strip()
            f.write(f"{idx + 1}\n")
            f.write(f"{fmt_ts(start)} --> {fmt_ts(end)}\n")
            f.write(f"{text}\n\n")


@router.get("/{file_id}/content")
async def get_file_content(file_id: str):
    """Get parsed content for lyrics/subtitles file. Returns content, lines, format."""
    db = get_db()
    file, lines, fmt, content = _load_lyrics_or_subtitle_content(db, file_id)
    return {"content": content, "lines": lines, "format": fmt}


@router.post("/{file_id}/translate")
async def translate_file(file_id: str, req: TranslateRequest):
    """Translate lyrics/subtitles to target languages using LLM. Returns new file ids and names."""
    db = get_db()
    file, lines, fmt, _ = _load_lyrics_or_subtitle_content(db, file_id)
    if not lines:
        raise HTTPException(status_code=400, detail="文件无有效句子")

    provider = db.get_llm_provider(req.provider_id)
    if not provider:
        raise HTTPException(status_code=404, detail="大模型提供方不存在")
    models = []
    try:
        models = json.loads(provider.models_json) if provider.models_json else []
    except Exception:
        pass
    model_obj = next((m for m in models if m.get("id") == req.model_id), None)
    if not model_obj:
        raise HTTPException(status_code=400, detail="未找到指定模型")

    if not req.target_languages:
        raise HTTPException(status_code=400, detail="请至少选择一种目标语言")

    for lang in req.target_languages:
        if lang == req.source_language:
            raise HTTPException(
                status_code=400,
                detail="目标语言不能与源语言相同，请更换目标语言或源语言",
            )

    stem = Path(file.original_filename).stem
    ext = ".lrc" if fmt == "lrc" else ".srt"
    folder_id = getattr(file, "folder_id", None)
    created = []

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

    for lang in req.target_languages:
        # 与课节语言版本共用同一套切批/补漏/校验，不再让模型漏行静默产出空文件
        cues = [{"text": line.get("text") or ""} for line in lines]
        # 翻译是分钟级 HTTP 调用，放线程里跑，避免阻塞整个事件循环
        translated = await asyncio.to_thread(
            translate_cues, provider, req.model_id, lang, cues
        )
        if len(translated) != len(lines) or not translation_usable(
            translated, [cue["text"] for cue in cues]
        ):
            raise HTTPException(
                status_code=502,
                detail=f"翻译到{lang}时译文缺失过多，已中止生成，请稍后重试",
            )

        lines_target_only = []
        lines_bilingual = []  # 仅当 req.bilingual 时使用
        for orig, trans in zip(lines, translated):
            target = (trans or "").strip()
            # 连同 end 等原时间轴字段一起带下去，翻译后字幕显示时长不变
            lines_target_only.append(dict(orig, text=target))
            if req.bilingual:
                src = orig.get("text") or ""
                line_text = f"{src} / {target}" if (src and target) else (target or src)
                lines_bilingual.append(dict(orig, text=line_text))

        # 1) 仅目标语言
        _save(lines_target_only, f"{stem}_{lang}{ext}")

        # 2) 双语（源 + 目标），仅当勾选双语时
        if req.bilingual:
            _save(lines_bilingual, f"{stem}_{lang}_bilingual{ext}")

    return {"files": created}
