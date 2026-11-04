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
