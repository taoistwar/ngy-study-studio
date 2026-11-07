"""字幕/歌词内容读取；整句翻译在校验后交给离线任务队列。"""

import json
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, HTTPException

from api.db.file_manager import get_db
from api.offline_task_manager import enqueue_task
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


def _find_active_translate_task(
    db, file_id: str, languages: List[str], bilingual: bool
) -> Optional[dict]:
    """同文件同参数的任务还在排队/执行时复用，避免重复提交重复消耗配额。"""
    matches = [
        task
        for task in db.list_offline_tasks(
            statuses=["pending", "processing"], task_type="file_translate"
        )
        if (task.get("payload") or {}).get("file_id") == file_id
        and (task.get("payload") or {}).get("target_languages") == languages
        and bool((task.get("payload") or {}).get("bilingual")) == bool(bilingual)
    ]
    if not matches:
        return None
    return next((task for task in matches if task.get("status") == "pending"), matches[0])


@router.post("/{file_id}/translate")
async def translate_file(file_id: str, req: TranslateRequest):
    """校验后把翻译交给离线任务队列，立即返回 task_id 供前端轮询。

    翻译是分钟级调用，不能在 HTTP 请求里同步跑；写文件与进度都由
    ``api/router/files/translate_job.py`` 在后台 worker 里完成。
    """
    db = get_db()
    file, lines, _fmt, _ = _load_lyrics_or_subtitle_content(db, file_id)
    if not lines:
        raise HTTPException(status_code=400, detail="文件无有效句子")

    provider = db.get_llm_provider(req.provider_id)
    if not provider:
        raise HTTPException(status_code=404, detail="大模型提供方不存在")
    models = []
    try:
        models = json.loads(provider.models_json) if provider.models_json else []
    except (TypeError, ValueError):
        pass
    if not any(m.get("id") == req.model_id for m in models if isinstance(m, dict)):
        raise HTTPException(status_code=400, detail="未找到指定模型")

    if not req.target_languages:
        raise HTTPException(status_code=400, detail="请至少选择一种目标语言")
    for lang in req.target_languages:
        if lang == req.source_language:
            raise HTTPException(
                status_code=400,
                detail="目标语言不能与源语言相同，请更换目标语言或源语言",
            )

    active = _find_active_translate_task(
        db, file_id, req.target_languages, req.bilingual
    )
    if active:
        return {"task_id": active["id"], "status": active["status"], "reused": True}

    task = enqueue_task(
        "file_translate",
        f"字幕/歌词翻译 · {file.original_filename}",
        payload={
            "file_id": file_id,
            "provider_id": req.provider_id,
            "model_id": req.model_id,
            "source_language": req.source_language,
            "target_languages": req.target_languages,
            "bilingual": req.bilingual,
        },
    )
    return {"task_id": task["id"], "status": "pending"}
