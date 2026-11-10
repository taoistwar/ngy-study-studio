"""单句合成接口：提交合成任务、文本分段、手工拼接、任务进度查询。"""

import asyncio
import logging
import uuid
from typing import List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import get_db
from api.languages import to_tts_name
from api.offline_task_manager import TaskCancelled, enqueue_task
from api.tts.dub import concat_wav_files
from api.tts.model import TTS_CHUNK_MAX_CHARS, split_text_for_tts

from .common import (
    _generate_one_segment,
    _is_synth_segment,
    _resolve_speed,
    _save_tts_audio,
    _task_elapsed,
    _wait_for_gpu,
)

router = APIRouter(prefix="/api/tts", tags=["tts"])
logger = logging.getLogger(__name__)


class TTSGenerateRequest(BaseModel):
    text: str
    voice_id: Optional[str] = None  # id from tts_voices
    speaker: Optional[str] = None  # backward compat: treated as voice_id if voice_id not set
    language: Optional[str] = "zh"  # 语言代码，进模型前转成语言名
    speed: Optional[float] = 1.0  # 语速倍率，1.0 为原始速度
    folder_id: Optional[str] = None
    parent_id: Optional[str] = None
    # 传入表示这是在分段合成流程里单独重做某一段：结果按「片段音频」单独落库，便于逐段试听
    segment_index: Optional[int] = None
    priority: int = 0


class TTSSplitRequest(BaseModel):
    text: str
    max_chars: Optional[int] = None


class TTSComposeRequest(BaseModel):
    file_ids: List[str]  # 按顺序拼接（通常是同一段文本的各分段音频）
    filename: Optional[str] = None
    folder_id: Optional[str] = None
    parent_id: Optional[str] = None


@router.post("/generate")
async def tts_generate(req: TTSGenerateRequest):
    """
    启动单句合成任务：校验通过后立即返回 task_id，真正合成交给后台线程。
    长文本单条就可能跑十几分钟，挂在请求上会被前端 10 分钟超时误判为失败，
    前端用 GET /tts/tasks/{task_id} 轮询进度，完成后从 result 取文件信息。
    """
    if not req.text or not req.text.strip():
        raise HTTPException(status_code=400, detail="文本不能为空")

    voice_id = req.voice_id or req.speaker
    if not voice_id:
        raise HTTPException(status_code=400, detail="请选择音色 (voice_id 或 speaker)")

    db = get_db()
    voice = db.get_tts_voice(voice_id)
    if not voice:
        raise HTTPException(status_code=400, detail=f"不支持的音色: {voice_id}")

    language = to_tts_name(req.language)
    speed = _resolve_speed(req.speed)

    # 长文本会在模型层按 ~100 字自动分段合成，这里用同一规则先算出段数，进度才有意义
    total_chunks = len(split_text_for_tts(req.text)) or 1
    label = " ".join(req.text.strip().split())[:24]
    task = enqueue_task(
        "tts_generate",
        f"离线合成 · {label}",
        payload={
            "text": req.text.strip(),
            "voice_id": voice_id,
            "language": language,
            "speed": speed,
            "folder_id": req.folder_id or None,
            "parent_id": req.parent_id or None,
            "segment_index": req.segment_index,
        },
        priority=req.priority,
    )
    return {"task_id": task["id"], "status": "pending", "total": total_chunks}


def _run_generate_job(
    state: dict,
    text: str,
    voice_id: str,
    language: str,
    speed: float,
    folder_id: Optional[str],
    parent_id: Optional[str],
    segment_index: Optional[int] = None,
) -> None:
    """完成单句合成并落库；由离线任务 worker 调用。"""
    db = get_db()
    try:
        if hasattr(state, "check_cancelled"):
            state.check_cancelled()
        voice = db.get_tts_voice(voice_id)
        if not voice:
            raise HTTPException(status_code=404, detail=f"音色不存在: {voice_id}")

        _wait_for_gpu(state)
        state["status"] = "processing"
        total_chunks = len(split_text_for_tts(text)) or 1
        state["total"] = total_chunks
        state["message"] = f"正在合成语音…（共 {total_chunks} 段）" if total_chunks > 1 else "正在合成语音…"

        def _on_chunk(done: int, total: int) -> None:
            if hasattr(state, "check_cancelled"):
                state.check_cancelled()
            state["done"] = done
            state["total"] = total
            state["progress"] = round(done / total * 100, 1)
            state["message"] = f"正在合成第 {done}/{total} 段…"

        wav_bytes, _ = _generate_one_segment(db, voice, text, language, speed, on_progress=_on_chunk)

        if hasattr(state, "check_cancelled"):
            state.check_cancelled()
        state["message"] = "正在保存文件…"
        if segment_index is None:
            filename = f"tts_{uuid.uuid4().hex[:12]}.wav"
            file_category = "child" if parent_id else "raw"
            metadata = {"tts_voice_id": voice_id, "tts_speed": speed}
        else:
            # 分段合成流程里单独重做的一段：单独落库，供页面逐段试听与后续拼接
            filename = f"tts_seg{segment_index + 1:02d}_{uuid.uuid4().hex[:8]}.wav"
            file_category = "tts_segment"
            metadata = {"tts_voice_id": voice_id, "tts_speed": speed, "tts_segment_index": segment_index}
        state["result"] = _save_tts_audio(
            db,
            wav_bytes,
            filename,
            file_category=file_category,
            folder_id=folder_id,
            ref_id=parent_id if segment_index is None else None,
            metadata=metadata,
        )
        state["done"] = state["total"]
        state["progress"] = 100.0
        state["status"] = "completed"
        state["message"] = "合成完成"
    except TaskCancelled:
        raise
    except HTTPException as e:
        logger.warning(f"Generate task failed: {e.detail}")
        state["status"] = "failed"
        state["error"] = e.detail
    except Exception as e:
        logger.exception(f"Generate task failed: {e}")
        state["status"] = "failed"
        state["error"] = f"语音合成失败: {e}"


@router.post("/split")
async def tts_split_text(req: TTSSplitRequest):
    """
    按合成时的同一套规则把文本切成片段，返回每段文本。

    供前端在页面下方列出「拆分成的文本」，逐段合成/重做，保证页面展示的分段与实际合成一致。
    """
    text = (req.text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="文本不能为空")
    max_chars = req.max_chars or TTS_CHUNK_MAX_CHARS
    if max_chars < 1:
        raise HTTPException(status_code=400, detail="分段长度上限需大于 0")

    chunks = split_text_for_tts(text, max_chars)
    return {
        "max_chars": max_chars,
        "total": len(chunks),
        "chunks": [{"index": i, "text": c, "chars": len(c)} for i, c in enumerate(chunks)],
    }


@router.post("/compose")
async def tts_compose(req: TTSComposeRequest):
    """
    把若干段音频按顺序拼成整段（手工触发的「合成整段音频」）。

    纯 CPU 拼接（同一模型各段采样率一致），不占用 GPU，所以直接同步返回结果文件。
    """
    if not req.file_ids:
        raise HTTPException(status_code=400, detail="请提供要拼接的音频文件")

    db = get_db()
    paths = []
    for file_id in req.file_ids:
        record = db.get_file(file_id)
        if not record:
            raise HTTPException(status_code=404, detail=f"音频文件不存在: {file_id}")
        if record.file_type != "audio":
            raise HTTPException(status_code=400, detail=f"只能拼接音频文件: {record.original_filename}")
        full_path = db.get_full_file_path(record.file_path)
        if not full_path.exists():
            raise HTTPException(status_code=404, detail=f"音频文件已丢失: {record.original_filename}")
        paths.append(full_path)

    try:
        # 拼接是 numpy 全量运算，长音频可能跑几秒，放线程里避免阻塞事件循环
        wav_bytes, _ = await asyncio.to_thread(concat_wav_files, paths)
    except Exception as e:
        logger.exception(f"Compose failed: {e}")
        raise HTTPException(status_code=500, detail=f"拼接音频失败: {e}")

    filename = (req.filename or "").strip() or f"tts_{uuid.uuid4().hex[:12]}.wav"
    if not filename.lower().endswith(".wav"):
        filename += ".wav"
    composed = _save_tts_audio(
        db,
        wav_bytes,
        filename,
        file_category="child" if req.parent_id else "raw",
        folder_id=req.folder_id or None,
        ref_id=req.parent_id or None,
        metadata={"tts_composed_from": list(req.file_ids), "tts_segment_count": len(paths)},
    )

    # 片段音频登记成整段音频的子文件：整段音频的「子文件列表」就是各段，
    # 也不会再作为独立文件散落在文件管理里；重新合成时片段会转到新的整段音频下面
    for file_id in req.file_ids:
        record = db.get_file(file_id)
        if not record or record.id == composed["id"]:
            continue
        if _is_synth_segment(record):
            db.set_file_parent(record.id, composed["id"], "child")

    return composed


@router.get("/tasks/{task_id}")
async def tts_task_progress(task_id: str):
    """查询单句合成 / 配音任务进度；完成后 result 即生成的文件信息。"""
    task = get_db().get_offline_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    return {
        "task_id": task["id"],
        "status": task["status"],
        "progress": task["progress"],
        "message": task["message"],
        "total": task["total"],
        "done": task["done"],
        "elapsed": round(_task_elapsed(task), 1),
        "result": task.get("result"),
        "error": task.get("error"),
    }
