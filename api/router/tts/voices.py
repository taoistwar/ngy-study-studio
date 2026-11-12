"""音色接口：内置/克隆/设计音色的查询、新增、编辑与删除。"""

import logging
import uuid
from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import get_db

router = APIRouter(prefix="/api/tts", tags=["tts"])
logger = logging.getLogger(__name__)


class TTSCloneVoiceRequest(BaseModel):
    name: str
    ref_audio_file_id: str
    ref_text: Optional[str] = ""


class TTSDesignVoiceRequest(BaseModel):
    name: str
    instruct: str  # natural language voice description for VoiceDesign


class TTSUpdateVoiceRequest(BaseModel):
    name: Optional[str] = None
    ref_audio_file_id: Optional[str] = None
    ref_text: Optional[str] = None
    instruct: Optional[str] = None


class TTSLockVoiceRequest(BaseModel):
    preview_file_id: str  # 挑中的候选试听音频（将作为克隆参考音频）
    preview_text_id: Optional[str] = None


def _voice_payload(voice, db=None) -> dict:
    """Serialize a voice record for the HTTP layer.

    ``ref_audio_missing`` 标出参考音频被删掉（外键置 NULL）的克隆音色：
    列表里要能看出来，否则要到合成时才报「参考音频文件不存在」。
    """
    ref_audio_missing = False
    if db is not None and voice.type == "cloned":
        ref_id = voice.ref_audio_file_id
        ref_audio_missing = not ref_id or db.get_file(ref_id) is None
    return {
        "id": voice.id,
        "name": voice.name,
        "type": voice.type,
        "ref_audio_file_id": voice.ref_audio_file_id,
        "ref_text": voice.ref_text,
        "instruct": getattr(voice, "instruct", None),
        "created_at": voice.created_at,
        "ref_audio_missing": ref_audio_missing,
    }


@router.get("/voices")
async def list_voices():
    """List all TTS voices (builtin + cloned) for dropdown."""
    db = get_db()
    voices = db.list_tts_voices()
    return {"voices": [_voice_payload(v, db) for v in voices]}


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


@router.put("/voices/{voice_id}")
async def update_voice(voice_id: str, req: TTSUpdateVoiceRequest):
    """Edit a cloned/designed voice: rename, or change its reference audio / description."""
    db = get_db()
    voice = db.get_tts_voice(voice_id)
    if not voice:
        raise HTTPException(status_code=404, detail="音色不存在")
    if voice.type not in ("cloned", "designed"):
        raise HTTPException(status_code=400, detail="内置音色不可编辑")

    name = req.name.strip() if req.name is not None else None
    if name is not None and not name:
        raise HTTPException(status_code=400, detail="音色名称不能为空")

    if voice.type == "cloned":
        if req.instruct is not None:
            raise HTTPException(status_code=400, detail="克隆音色没有语音描述，请修改参考音频或参考文本")
        ref_audio_file_id = req.ref_audio_file_id
        if ref_audio_file_id is not None:
            ref_file = db.get_file(ref_audio_file_id)
            if not ref_file:
                raise HTTPException(status_code=404, detail="参考音频文件不存在")
            if ref_file.file_type != "audio":
                raise HTTPException(status_code=400, detail="请选择音频文件")
        ref_text = req.ref_text.strip() if req.ref_text is not None else None
        updated = db.update_tts_voice(
            voice_id,
            name=name,
            ref_audio_file_id=ref_audio_file_id,
            ref_text=ref_text,
        )
    else:
        if req.ref_audio_file_id is not None or req.ref_text is not None:
            raise HTTPException(status_code=400, detail="设计音色没有参考音频，请修改语音描述")
        instruct = req.instruct.strip() if req.instruct is not None else None
        if instruct is not None and not instruct:
            raise HTTPException(status_code=400, detail="请填写语音描述（instruct）")
        updated = db.update_tts_voice(voice_id, name=name, instruct=instruct)

    if not updated:
        raise HTTPException(status_code=400, detail="更新失败")
    return _voice_payload(db.get_tts_voice(voice_id))


@router.post("/voices/{voice_id}/lock")
async def lock_voice(voice_id: str, req: TTSLockVoiceRequest):
    """把设计音色锁定为克隆音色：用挑中的候选试听音频作为参考音频，后续合成走克隆路径，音色长期稳定。"""
    db = get_db()
    voice = db.get_tts_voice(voice_id)
    if not voice:
        raise HTTPException(status_code=404, detail="音色不存在")
    if voice.type != "designed":
        raise HTTPException(status_code=400, detail="只有设计音色可以锁定为克隆")
    ref_file = db.get_file(req.preview_file_id)
    if not ref_file:
        raise HTTPException(status_code=404, detail="预览音频不存在")
    ref_text = ""
    if req.preview_text_id:
        pt = db.get_preview_text(req.preview_text_id)
        ref_text = pt.text if pt else ""
    try:
        updated = db.lock_design_voice_to_clone(voice_id, req.preview_file_id, ref_text)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return _voice_payload(updated, db)


def _voice_usage_reasons(db, voice_id: str) -> list:
    """列出该音色所有仍在使用的地方，避免删掉后让排队任务/合成记录悬空。"""
    reasons = []
    files = db.count_files_by_tts_voice_id(voice_id)
    if files:
        reasons.append(f"{files} 个已生成音频")
    records = db.count_synthesis_records_by_voice_id(voice_id)
    if records:
        reasons.append(f"{records} 条合成/配音记录")
    for task in db.list_offline_tasks(statuses=["pending", "processing"]):
        payload = task.get("payload") or {}
        if isinstance(payload, str):
            try:
                import json
                payload = json.loads(payload)
            except ValueError:
                payload = {}
        if payload.get("voice_id") == voice_id or voice_id in (payload.get("voice_ids") or []):
            reasons.append(f"排队中的任务「{task.get('title') or task.get('id')}」")
            break
    return reasons


@router.delete("/voices/{voice_id}")
async def delete_voice(voice_id: str):
    """删除克隆/设计音色：有已生成音频、合成记录或排队任务时一律拒绝。

    删除成功后顺带清理该音色独有的预览音频，否则它们会在文件表里变成
    UI 看不到、也删不掉的孤儿（预览文件不在文件列表里展示）。
    """
    db = get_db()
    voice = db.get_tts_voice(voice_id)
    if not voice:
        raise HTTPException(status_code=404, detail="音色不存在")
    if voice.type not in ("cloned", "designed"):
        raise HTTPException(status_code=400, detail="只能删除克隆音色或设计音色，内置音色不可删除")

    reasons = _voice_usage_reasons(db, voice_id)
    if reasons:
        raise HTTPException(
            status_code=400,
            detail="该音色仍被使用（" + "、".join(reasons) + "），请先处理后再删除",
        )

    # 先清理候选试听音频（锁定的参考音频由 keep_file_id 保留，避免删除后克隆悬空）；
    # 行级 FK 会随音色删除级联，但音频文件需显式删，否则变成孤儿。
    db.delete_auditions_by_voice(voice_id, keep_file_id=voice.ref_audio_file_id)
    preview_file_ids = {f for _text_id, f in db.list_preview_files_by_voice(voice_id)}
    if not db.delete_tts_voice(voice_id):
        raise HTTPException(status_code=400, detail="删除失败")

    still_used = {f for _voice, _text, f in db.list_all_preview_status()}
    removed = 0
    for file_id in preview_file_ids - still_used:
        try:
            db.delete_file(file_id, delete_children=False)
            removed += 1
        except Exception as exc:
            logger.warning("清理音色预览音频失败 %s: %s", file_id, exc)
    return {"ok": True, "removed_previews": removed}
