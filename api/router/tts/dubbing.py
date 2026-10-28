"""字幕/歌词配音接口：按时间轴逐行合成后混音。"""

import logging
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import get_db
from api.languages import to_tts_name
from api.offline_task_manager import TaskCancelled, enqueue_task
from api.tts.dub import mix_timeline
from api.utils.subtitle_parser import parse_lrc, parse_srt

from .common import _generate_one_segment, _resolve_speed, _save_tts_audio, _wait_for_gpu

router = APIRouter(prefix="/api/tts", tags=["tts"])
logger = logging.getLogger(__name__)


class TTSDubRequest(BaseModel):
    subtitle_file_id: Optional[str] = None
    lyrics_file_id: Optional[str] = None
    voice_id: str
    language: Optional[str] = "zh"  # 语言代码，进模型前转成语言名
    speed: Optional[float] = 1.0  # 语速倍率，1.0 为原始速度
    folder_id: Optional[str] = None
    priority: int = 0


@router.post("/dub")
async def tts_dub(req: TTSDubRequest):
    """
    启动配音任务：校验通过后立即返回 task_id，逐行合成在后台线程执行。
    整篇字幕往往远超前端 10 分钟超时，前端用 GET /tts/tasks/{task_id} 轮询进度。
    """
    if not req.subtitle_file_id and not req.lyrics_file_id:
        raise HTTPException(status_code=400, detail="请选择字幕文件或歌词文件（二选一）")
    if req.subtitle_file_id and req.lyrics_file_id:
        raise HTTPException(status_code=400, detail="只能选择字幕或歌词其一，不能同时选择")

    db = get_db()
    voice = db.get_tts_voice(req.voice_id)
    if not voice:
        raise HTTPException(status_code=400, detail=f"不支持的音色: {req.voice_id}")

    file_id = req.subtitle_file_id or req.lyrics_file_id
    file_record = db.get_file(file_id)
    if not file_record:
        raise HTTPException(status_code=404, detail="字幕/歌词文件不存在")

    path = db.get_full_file_path(file_record.file_path)
    if not path.exists():
        raise HTTPException(status_code=404, detail="字幕/歌词文件路径不存在")

    suffix = (path.suffix or "").lower()
    if req.subtitle_file_id and suffix != ".srt":
        raise HTTPException(status_code=400, detail="请选择 .srt 字幕文件")
    if req.lyrics_file_id and suffix != ".lrc":
        raise HTTPException(status_code=400, detail="请选择 .lrc 歌词文件")

    content = path.read_text(encoding="utf-8", errors="replace")
    if suffix == ".srt":
        lines = parse_srt(content)
    else:
        lines = parse_lrc(content)

    lines = [x for x in lines if (x.get("text") or "").strip()]
    if not lines:
        raise HTTPException(status_code=400, detail="字幕/歌词中没有有效文本行")

    language = to_tts_name(req.language)
    speed = _resolve_speed(req.speed)

    base_name = Path(file_record.original_filename or path.name).stem
    task = enqueue_task(
        "tts_dub",
        f"配音合成 · {file_record.original_filename}",
        payload={
            "lines": [(float(x["time"]), (x.get("text") or "").strip()) for x in lines],
            "voice_id": req.voice_id,
            "language": language,
            "speed": speed,
            "output_filename": f"{base_name}_dub.wav",
            "source_file_id": file_id,
            "folder_id": req.folder_id or None,
        },
        priority=req.priority,
    )
    return {"task_id": task["id"], "status": "pending", "total": len(lines)}


def _run_dub_job(
    state: dict,
    lines: List,
    voice_id: str,
    language: str,
    speed: float,
    output_filename: str,
    source_file_id: str,
    folder_id: Optional[str],
) -> None:
    """逐行合成并按起始时间混音；逐行更新进度供前端轮询。"""
    db = get_db()
    total = len(lines)
    try:
        if hasattr(state, "check_cancelled"):
            state.check_cancelled()
        voice = db.get_tts_voice(voice_id)
        if not voice:
            raise HTTPException(status_code=404, detail=f"音色不存在: {voice_id}")

        _wait_for_gpu(state)
        state["status"] = "processing"

        segments = []
        for idx, (start_sec, text) in enumerate(lines, start=1):
            if hasattr(state, "check_cancelled"):
                state.check_cancelled()
            if not text:
                state["done"] = idx
                continue
            state["message"] = f"正在合成第 {idx}/{total} 行…"
            wav_bytes, sr = _generate_one_segment(db, voice, text, language, speed)
            segments.append((start_sec, wav_bytes, sr))
            state["done"] = idx
            state["progress"] = round(idx / total * 100, 1)

        if not segments:
            raise HTTPException(status_code=400, detail="没有可合成的有效行")

        state["message"] = "正在混音并保存…"
        mixed_bytes, _ = mix_timeline(segments)
        state["result"] = _save_tts_audio(
            db,
            mixed_bytes,
            output_filename,
            file_category="raw",
            folder_id=folder_id,
            metadata={
                "dubbing_source_file_id": source_file_id,
                "tts_voice_id": voice_id,
                "tts_speed": speed,
            },
        )
        state["progress"] = 100.0
        state["status"] = "completed"
        state["message"] = f"配音完成（{len(segments)} 行）"
    except TaskCancelled:
        raise
    except HTTPException as e:
        logger.warning(f"Dub task failed: {e.detail}")
        state["status"] = "failed"
        state["error"] = e.detail
    except Exception as e:
        logger.exception(f"Dub task failed: {e}")
        state["status"] = "failed"
        state["error"] = f"配音合成失败: {e}"
