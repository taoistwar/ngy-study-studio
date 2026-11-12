"""音色预览：预览文本 CRUD 与批量预览音频生成任务。"""

import json
import logging
import tempfile
import uuid
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import get_db
from api.languages import to_tts_name
from api.offline_task_manager import TaskCancelled, enqueue_task

from .common import _generate_one_segment, _resolve_speed
from api.tts.model import generate_speech_design_variant

router = APIRouter(prefix="/api/tts", tags=["tts"])
logger = logging.getLogger(__name__)


class PreviewTextCreate(BaseModel):
    text: str
    sort_order: Optional[int] = 0


class PreviewTextUpdate(BaseModel):
    text: Optional[str] = None
    sort_order: Optional[int] = None


# 批量预览一个任务要跑几十条合成，单 worker 队列里得让正式合成/配音插队
BATCH_PREVIEW_PRIORITY = -10


class PreviewGenerateRequest(BaseModel):
    mode: str  # "all" | "voice" | "one" | "texts"
    voice_id: Optional[str] = None
    preview_text_id: Optional[str] = None
    preview_text_ids: Optional[List[str]] = None  # "texts"：一次生成勾选的多条文本
    language: Optional[str] = "zh"  # 语言代码，进模型前转成语言名
    speed: Optional[float] = 1.0  # 语速倍率，1.0 为原始速度
    priority: int = 0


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


@router.post("/preview/generate")
async def preview_generate(req: PreviewGenerateRequest):
    """
    启动预览音频生成任务：all（所有音色×所有文本）、voice（单音色）、
    one（单条，覆盖已有）、texts（单音色下勾选的多条文本，一次任务完成）。
    单条合成耗时数分钟（9 音色约半小时），因此立即返回 task_id 并交给后台线程执行，
    前端用 GET /preview/generate/progress/{task_id} 轮询进度。
    """
    db = get_db()

    if req.mode not in ("all", "voice", "one", "texts"):
        raise HTTPException(status_code=400, detail="mode 必须为 all、voice、one 或 texts")
    if req.mode in ("voice", "one", "texts") and not req.voice_id:
        raise HTTPException(status_code=400, detail="voice_id 必填")
    if req.mode == "one" and not req.preview_text_id:
        raise HTTPException(status_code=400, detail="preview_text_id 必填")
    if req.mode == "texts" and not (req.preview_text_ids or []):
        raise HTTPException(status_code=400, detail="preview_text_ids 不能为空")

    voices = db.list_tts_voices()
    preview_texts = db.list_preview_texts()

    if req.mode in ("voice", "one", "texts"):
        voices = [v for v in voices if v.id == req.voice_id]
        if not voices:
            raise HTTPException(status_code=404, detail="音色不存在")
    if req.mode == "one":
        pt = db.get_preview_text(req.preview_text_id)
        if not pt:
            raise HTTPException(status_code=404, detail="预览文本不存在")
        preview_texts = [pt]
    if req.mode == "texts":
        by_id = {p.id: p for p in preview_texts}
        missing = [pid for pid in (req.preview_text_ids or []) if pid not in by_id]
        if missing:
            raise HTTPException(status_code=404, detail=f"预览文本不存在: {missing[0]}")
        preview_texts = [by_id[pid] for pid in (req.preview_text_ids or [])]
    if not preview_texts:
        raise HTTPException(status_code=400, detail="没有预览文本，请先添加")

    total = len(voices) * len(preview_texts)
    speed = _resolve_speed(req.speed)
    language = to_tts_name(req.language)
    # 批量预览默认让位给正式合成/配音，避免单 worker 被一个半小时任务独占
    priority = min(req.priority, BATCH_PREVIEW_PRIORITY) if req.mode == "all" else req.priority
    task = enqueue_task(
        "tts_preview",
        f"音色预览生成（{total} 条）",
        payload={
            "mode": req.mode,
            "voice_ids": [v.id for v in voices],
            "preview_text_ids": [p.id for p in preview_texts],
            "language": language,
            "speed": speed,
        },
        priority=priority,
    )
    return {"task_id": task["id"], "status": "pending", "total": total}


class AuditionRequest(BaseModel):
    preview_text_id: Optional[str] = None  # 不传则用第一条预览文本
    language: Optional[str] = "zh"
    n: Optional[int] = 3  # 候选数量 1~10
    base_seed: Optional[int] = 0


@router.post("/voices/{voice_id}/audition")
async def voice_audition(voice_id: str, req: AuditionRequest):
    """
    设计音色「候选试听」：针对选定预览文本，用不同随机种子生成 n 版不同实现供挑选。
    任务在后台跑（每版要数分钟），前端拿 task_id 轮询 /preview/generate/progress/{task_id}。
    """
    db = get_db()
    voice = db.get_tts_voice(voice_id)
    if not voice:
        raise HTTPException(status_code=404, detail="音色不存在")
    if voice.type != "designed":
        raise HTTPException(status_code=400, detail="只有设计音色可以试听多种候选")
    n = req.n or 3
    if not (1 <= n <= 10):
        raise HTTPException(status_code=400, detail="候选数量需在 1~10 之间")
    preview_texts = db.list_preview_texts()
    if not preview_texts:
        raise HTTPException(status_code=400, detail="没有预览文本，请先在音色预览页添加")
    pt = db.get_preview_text(req.preview_text_id) if req.preview_text_id else preview_texts[0]
    if not pt:
        raise HTTPException(status_code=404, detail="预览文本不存在")
    language = to_tts_name(req.language or "zh")
    task = enqueue_task(
        "tts_audition",
        f"设计音色候选试听（{n} 版）",
        payload={
            "voice_id": voice_id,
            "preview_text_id": pt.id,
            "language": language,
            "n": n,
            "base_seed": req.base_seed or 0,
        },
    )
    return {"task_id": task["id"], "status": "pending", "total": n}


@router.get("/voices/{voice_id}/auditions")
async def list_voice_auditions(voice_id: str, preview_text_id: Optional[str] = None):
    """返回设计音色的候选试听列表（不传 preview_text_id 则返回全部预览文本的候选）。"""
    db = get_db()
    if not db.get_tts_voice(voice_id):
        raise HTTPException(status_code=404, detail="音色不存在")
    items = []
    if preview_text_id:
        for take_index, file_id, seed in db.list_auditions(voice_id, preview_text_id):
            items.append(
                {"preview_text_id": preview_text_id, "take_index": take_index, "file_id": file_id, "seed": seed}
            )
    else:
        for pt in db.list_preview_texts():
            for take_index, file_id, seed in db.list_auditions(voice_id, pt.id):
                items.append(
                    {"preview_text_id": pt.id, "take_index": take_index, "file_id": file_id, "seed": seed}
                )
    return {"items": items}


def _run_preview_job(
    state: dict,
    mode: str,
    voice_ids: List[str],
    preview_text_ids: List[str],
    speed: float = 1.0,
    language: str = "Chinese",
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
                    if mode not in ("one", "texts") and db.get_preview_file_id(voice_id, preview_text_id):
                        state["skipped"] += 1
                    else:
                        wav_bytes, _ = _generate_one_segment(db, voice, pt.text, language, speed)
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
                                    "tts_language": language,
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


def _run_audition_job(
    state: dict,
    voice_id: str,
    preview_text_id: str,
    language: str = "Chinese",
    n: int = 3,
    base_seed: int = 0,
) -> None:
    """逐版生成设计音色候选试听音频并记录；单版失败只记错误，不中断整个任务。"""
    state["status"] = "processing"
    if "generated" not in state:
        state["generated"] = 0
    if "errors" not in state:
        state["errors"] = []
    db = get_db()
    voice = db.get_tts_voice(voice_id)
    pt = db.get_preview_text(preview_text_id)
    if not voice or not pt:
        state["status"] = "failed"
        state["error"] = "音色或预览文本不存在"
        return
    instruct = getattr(voice, "instruct", None) or ""
    total = n
    done = 0
    try:
        for i in range(n):
            if hasattr(state, "check_cancelled"):
                state.check_cancelled()
            state["message"] = f"正在试听第 {i + 1}/{n} 版…"
            try:
                wav_bytes, _ = generate_speech_design_variant(
                    text=pt.text,
                    language=language,
                    instruct=instruct,
                    seed=base_seed + i,
                )
                unique_name = f"audition_{uuid.uuid4().hex[:12]}.wav"
                with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
                    f.write(wav_bytes)
                    temp_path = f.name
                try:
                    new_file = db.add_file(
                        source_path=temp_path,
                        original_filename=unique_name,
                        file_type="audio",
                        file_category="tts_audition",
                        folder_id=None,
                        metadata={
                            "voice_id": voice_id,
                            "preview_text_id": preview_text_id,
                            "tts_seed": base_seed + i,
                            "tts_language": language,
                        },
                    )
                    db.set_audition(voice_id, preview_text_id, i, new_file.id, base_seed + i)
                    state["generated"] += 1
                finally:
                    Path(temp_path).unlink(missing_ok=True)
            except Exception as e:
                logger.exception(f"Audition take failed voice={voice_id} take={i}: {e}")
                state["errors"].append({"take": i, "error": str(e)})
            done += 1
            state["progress"] = round(done / total * 100, 1) if total else 100.0
    except TaskCancelled:
        raise
    except Exception as e:
        logger.exception(f"Audition task failed: {e}")
        state["status"] = "failed"
        state["error"] = str(e)
        return
    state["progress"] = 100.0
    state["status"] = "completed"
    state["message"] = f"试听生成完成：新增 {state['generated']} 版"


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
    """返回预览音频映射，并带上生成时的语速/语言，供列表显示听到的到底是哪种配置。"""
    db = get_db()
    items = []
    for voice_id, preview_text_id, file_id in db.list_all_preview_status():
        metadata = {}
        file = db.get_file(file_id)
        if file and file.metadata:
            try:
                metadata = (
                    json.loads(file.metadata)
                    if isinstance(file.metadata, str)
                    else dict(file.metadata)
                )
            except (ValueError, TypeError):
                metadata = {}
        items.append({
            "voice_id": voice_id,
            "preview_text_id": preview_text_id,
            "file_id": file_id,
            "speed": metadata.get("tts_speed"),
            "language": metadata.get("tts_language"),
        })
    return {"items": items}
