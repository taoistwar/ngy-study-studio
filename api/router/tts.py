"""TTS (Text-to-Speech) API routes."""

import logging
import tempfile
import time
import uuid
from pathlib import Path
from typing import Callable, List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import get_db
from api.languages import to_tts_name
from api.offline_task_manager import TaskCancelled, enqueue_task
from api.telemetry import get_tracer
from api.tts.dub import concat_wav_files, mix_timeline
from api.tts.model import (
    SPEED_MAX,
    SPEED_MIN,
    TTS_CHUNK_MAX_CHARS,
    generate_speech,
    generate_speech_clone,
    generate_speech_design,
    inference_busy,
    split_text_for_tts,
)
from api.utils.subtitle_parser import parse_lrc, parse_srt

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


class TTSCloneVoiceRequest(BaseModel):
    name: str
    ref_audio_file_id: str
    ref_text: Optional[str] = ""


class TTSDesignVoiceRequest(BaseModel):
    name: str
    instruct: str  # natural language voice description for VoiceDesign


class TTSDubRequest(BaseModel):
    subtitle_file_id: Optional[str] = None
    lyrics_file_id: Optional[str] = None
    voice_id: str
    language: Optional[str] = "zh"  # 语言代码，进模型前转成语言名
    speed: Optional[float] = 1.0  # 语速倍率，1.0 为原始速度
    folder_id: Optional[str] = None
    priority: int = 0


class PreviewTextCreate(BaseModel):
    text: str
    sort_order: Optional[int] = 0


class PreviewTextUpdate(BaseModel):
    text: Optional[str] = None
    sort_order: Optional[int] = None


class PreviewGenerateRequest(BaseModel):
    mode: str  # "all" | "voice" | "one"
    voice_id: Optional[str] = None
    preview_text_id: Optional[str] = None
    speed: Optional[float] = 1.0  # 语速倍率，1.0 为原始速度
    priority: int = 0


def _resolve_speed(speed: Optional[float]) -> float:
    """校验并归一化语速倍率（模型无原生语速参数，由 ffmpeg 后处理实现）。"""
    value = 1.0 if speed is None else speed
    if not SPEED_MIN <= value <= SPEED_MAX:
        raise HTTPException(
            status_code=400,
            detail=f"语速需在 {SPEED_MIN}~{SPEED_MAX} 之间（1.0 为原始速度）",
        )
    return value


# 单句合成 / 配音同样可能耗时十几分钟以上（长文本或整篇字幕），
# 因此统一交给离线任务队列，前端轮询进度，避免单个请求被 10 分钟超时误判为失败。
def _wait_for_gpu(state: dict, interval: float = 2.0) -> None:
    """GPU 被其他合成任务占用时，先把「排队中」透出给前端，避免看起来像卡死。"""
    if not inference_busy():
        return
    waited = 0
    with get_tracer(__name__).start_as_current_span(
        "gpu.wait", attributes={"gpu.lock": "tts.synthesize"}
    ) as span:
        while inference_busy():
            if hasattr(state, "check_cancelled"):
                state.check_cancelled()
            state["message"] = f"排队等待其他合成任务…（已等待 {waited} 秒）"
            time.sleep(interval)
            waited += int(interval)
        span.set_attribute("gpu.wait_s", waited)


def _save_tts_audio(
    db,
    wav_bytes: bytes,
    original_filename: str,
    *,
    file_category: str,
    folder_id: Optional[str] = None,
    ref_id: Optional[str] = None,
    metadata: Optional[dict] = None,
) -> dict:
    """把合成结果落盘并登记到文件库，返回给前端的文件信息。"""
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        f.write(wav_bytes)
        temp_path = f.name
    try:
        new_file = db.add_file(
            source_path=temp_path,
            original_filename=original_filename,
            file_type="audio",
            file_category=file_category,
            ref_id=ref_id,
            folder_id=folder_id,
            metadata=metadata or {},
        )
        return {
            "id": new_file.id,
            "original_filename": new_file.original_filename,
            "file_size": new_file.file_size,
            "duration": new_file.duration,
            "file_type": new_file.file_type,
            "file_path": new_file.file_path,
            "created_at": new_file.created_at,
            "file_category": new_file.file_category,
            "ref_id": new_file.ref_id,
        }
    finally:
        Path(temp_path).unlink(missing_ok=True)


# 批量预览合成一条就要数分钟（9 音色 ≈ 半小时），同样交给离线任务队列执行并提供进度查询。
@router.get("/voices")
async def list_voices():
    """List all TTS voices (builtin + cloned) for dropdown."""
    db = get_db()
    voices = db.list_tts_voices()
    return {
        "voices": [
            {
                "id": v.id,
                "name": v.name,
                "type": v.type,
                "ref_audio_file_id": v.ref_audio_file_id,
                "ref_text": v.ref_text,
                "instruct": getattr(v, "instruct", None),
                "created_at": v.created_at,
            }
            for v in voices
        ]
    }


@router.get("/speakers")
async def list_speakers():
    """Return voice options as id + name (backward compatible with legacy clients)."""
    db = get_db()
    voices = db.list_tts_voices()
    return {"speakers": [{"id": v.id, "name": v.name} for v in voices]}


@router.post("/voices/clone")
async def clone_voice(req: TTSCloneVoiceRequest):
    """Add a cloned voice to the voice list (reference audio + transcript)."""
    if not req.name or not req.name.strip():
        raise HTTPException(status_code=400, detail="音色名称不能为空")
    if not req.ref_audio_file_id:
        raise HTTPException(status_code=400, detail="请选择参考音频文件")

    db = get_db()
    ref_file = db.get_file(req.ref_audio_file_id)
    if not ref_file:
        raise HTTPException(status_code=404, detail="参考音频文件不存在")
    if ref_file.file_type != "audio":
        raise HTTPException(status_code=400, detail="请选择音频文件")

    voice_id = str(uuid.uuid4())[:12]
    voice = db.add_tts_voice(
        voice_id=voice_id,
        name=req.name.strip(),
        ref_audio_file_id=req.ref_audio_file_id,
        ref_text=(req.ref_text or "").strip() or None,
    )
    return {
        "id": voice.id,
        "name": voice.name,
        "type": voice.type,
        "ref_audio_file_id": voice.ref_audio_file_id,
        "ref_text": voice.ref_text,
        "created_at": voice.created_at,
    }


@router.post("/voices/design")
async def design_voice(req: TTSDesignVoiceRequest):
    """Add a designed voice (VoiceDesign model) with natural language description."""
    if not req.name or not req.name.strip():
        raise HTTPException(status_code=400, detail="音色名称不能为空")
    if not req.instruct or not req.instruct.strip():
        raise HTTPException(status_code=400, detail="请填写语音描述（instruct）")

    db = get_db()
    voice_id = str(uuid.uuid4())[:12]
    voice = db.add_tts_voice_design(
        voice_id=voice_id,
        name=req.name.strip(),
        instruct=req.instruct.strip(),
    )
    return {
        "id": voice.id,
        "name": voice.name,
        "type": voice.type,
        "instruct": voice.instruct,
        "created_at": voice.created_at,
    }


@router.delete("/voices/{voice_id}")
async def delete_voice(voice_id: str):
    """Delete a cloned voice. Only allowed when it has no usage (no files generated with this voice)."""
    db = get_db()
    voice = db.get_tts_voice(voice_id)
    if not voice:
        raise HTTPException(status_code=404, detail="音色不存在")
    if voice.type not in ("cloned", "designed"):
        raise HTTPException(status_code=400, detail="只能删除克隆音色或设计音色，内置音色不可删除")

    count = db.count_files_by_tts_voice_id(voice_id)
    if count > 0:
        raise HTTPException(
            status_code=400,
            detail=f"该音色已被使用（{count} 次），无法删除。仅当无使用记录时可删除。",
        )

    if not db.delete_tts_voice(voice_id):
        raise HTTPException(status_code=400, detail="删除失败")
    return {"ok": True}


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


def _generate_one_segment(
    db,
    voice,
    text: str,
    language: str,
    speed: float = 1.0,
    on_progress: Optional[Callable[[int, int], None]] = None,
):
    """
    Generate TTS for one segment; same voice dispatch as tts_generate. Returns (wav_bytes, sample_rate).

    文本超过 TTS_CHUNK_MAX_CHARS（~100 字）时由模型层自动分段合成再拼接，
    on_progress(已合成段数, 总段数) 用于把段进度报给任务轮询。
    """
    if voice.type == "builtin":
        return generate_speech(text=text, speaker=voice.id, language=language, speed=speed, on_progress=on_progress)
    if voice.type == "designed":
        instruct = getattr(voice, "instruct", None) or ""
        return generate_speech_design(
            text=text, language=language, instruct=instruct, speed=speed, on_progress=on_progress
        )
    ref_file = db.get_file(voice.ref_audio_file_id)
    if not ref_file:
        raise HTTPException(status_code=500, detail="参考音频文件不存在")
    ref_path = db.get_full_file_path(ref_file.file_path)
    if not ref_path.exists():
        raise HTTPException(status_code=500, detail="参考音频文件丢失")
    return generate_speech_clone(
        text=text,
        language=language,
        ref_audio_path=str(ref_path),
        ref_text=voice.ref_text or "",
        speed=speed,
        on_progress=on_progress,
    )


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


def _is_synth_segment(record) -> bool:
    """是否为分段合成流程落库的片段音频（可以挂到整段音频下面）。

    片段被挂过一次后 file_category 会变成 'child'，但 metadata 里的 tts_segment_index
    会保留，所以重复合成时仍能认出它还是片段。
    """
    if record.file_category == "tts_segment":
        return True
    metadata = record.metadata or {}
    return metadata.get("tts_segment_index") is not None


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
        wav_bytes, _ = concat_wav_files(paths)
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


def _task_elapsed(task: dict) -> float:
    from datetime import datetime, timezone

    started = task.get("started_at") or task.get("created_at")
    finished = task.get("finished_at") or datetime.now(timezone.utc).isoformat()
    try:
        return max(
            (
                datetime.fromisoformat(finished.replace("Z", "+00:00"))
                - datetime.fromisoformat(started.replace("Z", "+00:00"))
            ).total_seconds(),
            0.0,
        )
    except (TypeError, ValueError):
        return 0.0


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


# ---------- TTS voice preview: preview texts CRUD ----------


@router.get("/preview-texts")
async def list_preview_texts():
    """List all TTS preview texts."""
    db = get_db()
    items = db.list_preview_texts()
    return {
        "items": [
            {"id": p.id, "text": p.text, "sort_order": p.sort_order, "created_at": p.created_at}
            for p in items
        ]
    }


@router.post("/preview-texts")
async def create_preview_text(req: PreviewTextCreate):
    """Create a preview text."""
    if not req.text or not req.text.strip():
        raise HTTPException(status_code=400, detail="预览文本不能为空")
    db = get_db()
    item = db.add_preview_text(text=req.text.strip(), sort_order=req.sort_order or 0)
    return {"id": item.id, "text": item.text, "sort_order": item.sort_order, "created_at": item.created_at}


@router.put("/preview-texts/{preview_text_id}")
async def update_preview_text(preview_text_id: str, req: PreviewTextUpdate):
    """Update a preview text."""
    db = get_db()
    if not db.get_preview_text(preview_text_id):
        raise HTTPException(status_code=404, detail="预览文本不存在")
    db.update_preview_text(
        preview_text_id,
        text=req.text.strip() if req.text is not None else None,
        sort_order=req.sort_order,
    )
    item = db.get_preview_text(preview_text_id)
    return {"id": item.id, "text": item.text, "sort_order": item.sort_order, "created_at": item.created_at}


@router.delete("/preview-texts/{preview_text_id}")
async def delete_preview_text(preview_text_id: str):
    """Delete a preview text (and its voice-preview associations)."""
    db = get_db()
    if not db.get_preview_text(preview_text_id):
        raise HTTPException(status_code=404, detail="预览文本不存在")
    if not db.delete_preview_text(preview_text_id):
        raise HTTPException(status_code=400, detail="删除失败")
    return {"ok": True}


# ---------- TTS voice preview: generate and status ----------


@router.post("/preview/generate")
async def preview_generate(req: PreviewGenerateRequest):
    """
    启动预览音频生成任务：all（所有音色×所有文本）、voice（单音色）、one（单条，覆盖已有）。
    单条合成耗时数分钟（9 音色约半小时），因此立即返回 task_id 并交给后台线程执行，
    前端用 GET /preview/generate/progress/{task_id} 轮询进度。
    """
    db = get_db()

    if req.mode not in ("all", "voice", "one"):
        raise HTTPException(status_code=400, detail="mode 必须为 all、voice 或 one")
    if req.mode in ("voice", "one") and not req.voice_id:
        raise HTTPException(status_code=400, detail="voice_id 必填")
    if req.mode == "one" and not req.preview_text_id:
        raise HTTPException(status_code=400, detail="preview_text_id 必填")

    voices = db.list_tts_voices()
    preview_texts = db.list_preview_texts()

    if req.mode in ("voice", "one"):
        voices = [v for v in voices if v.id == req.voice_id]
        if not voices:
            raise HTTPException(status_code=404, detail="音色不存在")
    if req.mode == "one":
        pt = db.get_preview_text(req.preview_text_id)
        if not pt:
            raise HTTPException(status_code=404, detail="预览文本不存在")
        preview_texts = [pt]
    if not preview_texts:
        raise HTTPException(status_code=400, detail="没有预览文本，请先添加")

    total = len(voices) * len(preview_texts)
    speed = _resolve_speed(req.speed)
    task = enqueue_task(
        "tts_preview",
        f"音色预览生成（{total} 条）",
        payload={
            "mode": req.mode,
            "voice_ids": [v.id for v in voices],
            "preview_text_ids": [p.id for p in preview_texts],
            "speed": speed,
        },
        priority=req.priority,
    )
    return {"task_id": task["id"], "status": "pending", "total": total}


def _run_preview_job(
    state: dict,
    mode: str,
    voice_ids: List[str],
    preview_text_ids: List[str],
    speed: float = 1.0,
) -> None:
    """逐条合成预览音频并记录进度；单条失败只记录错误，不中断整个任务。"""
    state["status"] = "processing"
    if "generated" not in state:
        state["generated"] = 0
    if "skipped" not in state:
        state["skipped"] = 0
    if "errors" not in state:
        state["errors"] = []
    db = get_db()
    total = len(voice_ids) * len(preview_text_ids)
    done = 0

    try:
        for voice_id in voice_ids:
            if hasattr(state, "check_cancelled"):
                state.check_cancelled()
            voice = db.get_tts_voice(voice_id)
            if not voice:
                done += len(preview_text_ids)
                continue
            for preview_text_id in preview_text_ids:
                if hasattr(state, "check_cancelled"):
                    state.check_cancelled()
                pt = db.get_preview_text(preview_text_id)
                if not pt:
                    done += 1
                    continue

                done += 1
                label = " ".join((pt.text or "").split())
                state["message"] = f"正在生成 {voice.name}：{label[:16]}…（{done}/{total}）"

                try:
                    if mode != "one" and db.get_preview_file_id(voice_id, preview_text_id):
                        state["skipped"] += 1
                    else:
                        wav_bytes, _ = _generate_one_segment(db, voice, pt.text, "Chinese", speed)
                        unique_name = f"preview_{uuid.uuid4().hex[:12]}.wav"
                        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
                            f.write(wav_bytes)
                            temp_path = f.name
                        try:
                            new_file = db.add_file(
                                source_path=temp_path,
                                original_filename=unique_name,
                                file_type="audio",
                                file_category="tts_preview",
                                folder_id=None,
                                metadata={
                                    "voice_id": voice_id,
                                    "preview_text_id": preview_text_id,
                                    "tts_speed": speed,
                                },
                            )
                            db.set_preview_file(voice_id, preview_text_id, new_file.id)
                            state["generated"] += 1
                        finally:
                            Path(temp_path).unlink(missing_ok=True)
                except Exception as e:
                    logger.exception(f"Preview TTS failed voice={voice_id} text_id={preview_text_id}: {e}")
                    state["errors"].append(
                        {"voice_id": voice_id, "preview_text_id": preview_text_id, "error": str(e)}
                    )

                state["progress"] = round(done / total * 100, 1) if total else 100.0
    except TaskCancelled:
        raise
    except Exception as e:
        logger.exception(f"Preview generate task failed: {e}")
        state["status"] = "failed"
        state["error"] = str(e)
        return

    state["progress"] = 100.0
    state["status"] = "completed"
    state["message"] = f"生成完成：新增 {state['generated']} 条，跳过 {state['skipped']} 条"


@router.get("/preview/generate/progress/{task_id}")
async def preview_generate_progress(task_id: str):
    """查询预览生成任务进度（前端轮询）。"""
    task = get_db().get_offline_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    extra = task.get("state") or {}
    return {
        "task_id": task["id"],
        "status": task["status"],
        "progress": task["progress"],
        "message": task["message"],
        "total": task["total"],
        "generated": int(extra.get("generated") or 0),
        "skipped": int(extra.get("skipped") or 0),
        "errors": extra.get("errors") or [],
        "error": task.get("error"),
    }


@router.get("/preview/status")
async def preview_status():
    """Return all (voice_id, preview_text_id, file_id) for frontend to show which previews exist."""
    db = get_db()
    rows = db.list_all_preview_status()
    return {
        "items": [{"voice_id": v, "preview_text_id": p, "file_id": f} for v, p, f in rows]
    }
