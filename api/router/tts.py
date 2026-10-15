"""TTS (Text-to-Speech) API routes."""

import tempfile
import uuid
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, BackgroundTasks, HTTPException
from fastapi.concurrency import run_in_threadpool
from nb_log import get_logger
from pydantic import BaseModel

from api.db.file_manager import get_db
from api.tts.dub import mix_timeline
from api.tts.model import generate_speech, generate_speech_clone, generate_speech_design
from api.utils.subtitle_parser import parse_lrc, parse_srt

router = APIRouter(prefix="/api/tts", tags=["tts"])
logger = get_logger(__name__, log_level_int=20)


class TTSGenerateRequest(BaseModel):
    text: str
    voice_id: Optional[str] = None  # id from tts_voices
    speaker: Optional[str] = None  # backward compat: treated as voice_id if voice_id not set
    language: Optional[str] = "Chinese"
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
    language: Optional[str] = "Chinese"
    folder_id: Optional[str] = None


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


# 预览生成任务进度表（与 merge 的 _merge_tasks 同一模式）。
# 批量合成一条就要数分钟（9 音色 ≈ 半小时），必须放到后台线程执行并提供进度查询，
# 否则请求会把事件循环占满，期间所有接口都无响应。
_preview_tasks: dict[str, dict] = {}
_MAX_PREVIEW_TASKS = 20


def _prune_preview_tasks() -> None:
    """只保留最近若干条已结束的任务，避免进度表无限增长。"""
    if len(_preview_tasks) <= _MAX_PREVIEW_TASKS:
        return
    for tid in list(_preview_tasks):
        if len(_preview_tasks) <= _MAX_PREVIEW_TASKS:
            break
        if _preview_tasks[tid]["status"] in ("completed", "failed"):
            _preview_tasks.pop(tid, None)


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
    Generate speech from text and save to file system.
    Uses voice_id to look up voice (builtin -> CustomVoice, cloned -> Base model).
    Optionally attach to a folder (folder_id) or as child of a parent file (parent_id).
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

    language = req.language or "Chinese"
    if language == "Auto":
        language = "Auto"

    try:
        if voice.type == "builtin":
            # 推理是同步阻塞的，必须放线程池，否则会卡住事件循环导致整个服务无响应
            wav_bytes, sample_rate = await run_in_threadpool(
                generate_speech,
                text=req.text.strip(),
                speaker=voice.id,
                language=language,
            )
        elif voice.type == "designed":
            instruct = getattr(voice, "instruct", None) or ""
            if not instruct:
                raise HTTPException(status_code=400, detail="该设计音色缺少语音描述")
            wav_bytes, sample_rate = await run_in_threadpool(
                generate_speech_design,
                text=req.text.strip(),
                language=language,
                instruct=instruct,
            )
        else:
            ref_file = db.get_file(voice.ref_audio_file_id)
            if not ref_file:
                raise HTTPException(status_code=500, detail="参考音频文件不存在")
            ref_path = db.get_full_file_path(ref_file.file_path)
            if not ref_path.exists():
                raise HTTPException(status_code=500, detail="参考音频文件丢失")
            wav_bytes, sample_rate = await run_in_threadpool(
                generate_speech_clone,
                text=req.text.strip(),
                language=language,
                ref_audio_path=str(ref_path),
                ref_text=voice.ref_text or "",
            )
    except HTTPException:
        raise
    except Exception as e:
        logger.exception(f"TTS generation failed: {e}")
        raise HTTPException(status_code=500, detail=f"语音合成失败: {str(e)}")

    suffix = ".wav"
    unique_name = f"tts_{uuid.uuid4().hex[:12]}{suffix}"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as f:
        f.write(wav_bytes)
        temp_path = f.name

    try:
        file_category = "child" if req.parent_id else "raw"
        ref_id = req.parent_id if req.parent_id else None
        folder_id = req.folder_id if req.folder_id else None

        new_file = db.add_file(
            source_path=temp_path,
            original_filename=unique_name,
            file_type="audio",
            file_category=file_category,
            ref_id=ref_id,
            folder_id=folder_id,
            metadata={"tts_voice_id": voice_id},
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


def _generate_one_segment(db, voice, text: str, language: str):
    """Generate TTS for one segment; same voice dispatch as tts_generate. Returns (wav_bytes, sample_rate)."""
    if voice.type == "builtin":
        return generate_speech(text=text, speaker=voice.id, language=language)
    if voice.type == "designed":
        instruct = getattr(voice, "instruct", None) or ""
        return generate_speech_design(text=text, language=language, instruct=instruct)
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
    )


@router.post("/dub")
async def tts_dub(req: TTSDubRequest):
    """
    Generate dubbing from a subtitle (.srt) or lyrics (.lrc) file.
    Each line is synthesized with the selected voice and placed at its start time.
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

    language = req.language or "Chinese"
    if language == "Auto":
        language = "Auto"

    segments = []
    try:
        for i, item in enumerate(lines):
            start_sec = float(item["time"])
            text = (item.get("text") or "").strip()
            if not text:
                continue
            # 每行一个同步推理任务，放线程池后事件循环在行与行之间仍可服务其他请求
            wav_bytes, sr = await run_in_threadpool(_generate_one_segment, db, voice, text, language)
            segments.append((start_sec, wav_bytes, sr))
    except HTTPException:
        raise
    except Exception as e:
        logger.exception(f"Dub TTS segment failed: {e}")
        raise HTTPException(status_code=500, detail=f"配音合成失败: {str(e)}")

    if not segments:
        raise HTTPException(status_code=400, detail="没有可合成的有效行")

    wav_bytes, sample_rate = mix_timeline(segments)

    suffix_out = ".wav"
    base_name = Path(file_record.original_filename or path.name).stem
    original_filename = f"{base_name}_dub{suffix_out}"

    with tempfile.NamedTemporaryFile(suffix=suffix_out, delete=False) as f:
        f.write(wav_bytes)
        temp_path = f.name

    try:
        folder_id = req.folder_id if req.folder_id else None
        new_file = db.add_file(
            source_path=temp_path,
            original_filename=original_filename,
            file_type="audio",
            file_category="raw",
            folder_id=folder_id,
            metadata={
                "dubbing_source_file_id": file_id,
                "tts_voice_id": req.voice_id,
            },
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
async def preview_generate(req: PreviewGenerateRequest, background_tasks: BackgroundTasks):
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
    task_id = uuid.uuid4().hex[:12]
    _preview_tasks[task_id] = {
        "task_id": task_id,
        "status": "pending",
        "progress": 0.0,
        "message": f"等待开始…（共 {total} 条）",
        "total": total,
        "generated": 0,
        "skipped": 0,
        "errors": [],
        "error": None,
    }
    _prune_preview_tasks()

    # 同步函数会被 BackgroundTasks 放到线程池执行，不会占用事件循环
    background_tasks.add_task(
        _run_preview_generate,
        task_id,
        req.mode,
        [v.id for v in voices],
        [p.id for p in preview_texts],
    )
    return {"task_id": task_id, "status": "pending", "total": total}


def _run_preview_generate(task_id: str, mode: str, voice_ids: List[str], preview_text_ids: List[str]) -> None:
    """后台逐条合成预览音频并记录进度；单条失败只记录错误，不中断整个任务。"""
    state = _preview_tasks[task_id]
    state["status"] = "processing"
    db = get_db()
    total = len(voice_ids) * len(preview_text_ids)
    done = 0

    try:
        for voice_id in voice_ids:
            voice = db.get_tts_voice(voice_id)
            if not voice:
                done += len(preview_text_ids)
                continue
            for preview_text_id in preview_text_ids:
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
                        wav_bytes, _ = _generate_one_segment(db, voice, pt.text, "Chinese")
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
                                metadata={"voice_id": voice_id, "preview_text_id": preview_text_id},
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
    except Exception as e:
        logger.exception(f"Preview generate task {task_id} failed: {e}")
        state["status"] = "failed"
        state["error"] = str(e)
        return

    state["progress"] = 100.0
    state["status"] = "completed"
    state["message"] = f"生成完成：新增 {state['generated']} 条，跳过 {state['skipped']} 条"


@router.get("/preview/generate/progress/{task_id}")
async def preview_generate_progress(task_id: str):
    """查询预览生成任务进度（前端轮询）。"""
    task = _preview_tasks.get(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    return task


@router.get("/preview/status")
async def preview_status():
    """Return all (voice_id, preview_text_id, file_id) for frontend to show which previews exist."""
    db = get_db()
    rows = db.list_all_preview_status()
    return {
        "items": [{"voice_id": v, "preview_text_id": p, "file_id": f} for v, p, f in rows]
    }
