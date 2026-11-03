"""音色接口：内置/克隆/设计音色的查询、新增、编辑与删除。"""

import uuid
from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import get_db

router = APIRouter(prefix="/api/tts", tags=["tts"])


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


def _voice_payload(voice) -> dict:
    """Serialize a voice record for the HTTP layer."""
    return {
        "id": voice.id,
        "name": voice.name,
        "type": voice.type,
        "ref_audio_file_id": voice.ref_audio_file_id,
        "ref_text": voice.ref_text,
        "instruct": getattr(voice, "instruct", None),
        "created_at": voice.created_at,
    }


@router.get("/voices")
async def list_voices():
    """List all TTS voices (builtin + cloned) for dropdown."""
    db = get_db()
    voices = db.list_tts_voices()
    return {"voices": [_voice_payload(v) for v in voices]}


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
