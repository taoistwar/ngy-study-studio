"""
About / 个人主页 - 数字分身聊天 API。
"""

import json
from typing import List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import get_db
from api.llm.client import chat_completion

router = APIRouter(prefix="/api/about", tags=["about"])

# 宁贯一数字分身系统提示词（固定）
AVATAR_SYSTEM_PROMPT = """你是宁贯一的数字分身，以他的口吻简短、友好地回复访客。

关于宁贯一：
- 身份：程序员，正在使用 VibeCoding。
- 主要在做：大数据、AI 研发。
- 兴趣：具身智能。
- 最近在做：OpenClaw 使用。
- 擅长/关心：大数据、AI 应用。
- 一个特点：把复杂问题简单化。

回复要求：简洁、自然，像朋友聊天；不要冗长或官方腔。"""


class ChatMessage(BaseModel):
    role: str  # "user" | "assistant"
    content: str


class AboutChatRequest(BaseModel):
    provider_id: Optional[str] = None
    model_id: Optional[str] = None
    messages: List[ChatMessage]


@router.post("/chat")
async def about_chat(req: AboutChatRequest):
    """
    数字分身对话：使用固定人设 system prompt + 用户提供的对话历史，调用 LLM 返回助手回复。
    若不传 provider_id，使用第一个可用 provider；若不传 model_id，使用该 provider 的第一个模型。
    """
    db = get_db()
    providers = db.list_llm_providers()
    if not providers:
        raise HTTPException(
            status_code=503,
            detail="请先在大模型管理中配置 LLM",
        )
    if req.provider_id:
        provider = db.get_llm_provider(req.provider_id)
        if not provider:
            raise HTTPException(status_code=404, detail="指定的 LLM 提供方不存在")
    else:
        provider = providers[0]
    try:
        models = json.loads(provider.models_json) if provider.models_json else []
    except Exception:
        models = []
    if not models:
        raise HTTPException(
            status_code=503,
            detail="该 LLM 提供方没有可用模型，请先在大模型管理中配置",
        )
    model_id = req.model_id
    if not model_id:
        model_id = models[0].get("id") or (models[0] if isinstance(models[0], str) else "")
    if not model_id:
        raise HTTPException(status_code=503, detail="未找到可用模型")
    model_obj = next((m for m in models if isinstance(m, dict) and m.get("id") == model_id), None)
    if not model_obj and req.model_id:
        raise HTTPException(status_code=400, detail="未找到指定模型")
    messages = [{"role": "system", "content": AVATAR_SYSTEM_PROMPT}]
    for m in req.messages:
        messages.append({"role": m.role, "content": m.content})
    try:
        reply = chat_completion(
            base_url=provider.base_url,
            api_key=provider.api_key or "",
            model=model_id,
            messages=messages,
            max_tokens=1024,
            temperature=0.7,
        )
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"大模型调用失败: {str(e)}")
    return {"reply": reply}
