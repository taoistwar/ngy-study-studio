"""LLM provider / model management API (OpenAI-compatible).

限流口径：RPM 配在「提供方」上，key 为 provider + base_url，该提供方下的所有模型共享
同一份每分钟请求配额；模型对象不再带 rpm 字段（见 api/llm/client.py）。

模型仍存放在提供方的 models_json 里，但对外按「提供方 + 模型」两级资源管理：
提供方负责 base_url/api_key/rpm，模型负责 id/名称/模态/上下文等能力描述。
模型 id 可能含 "/"（如 openai/gpt-4o），所以更新/删除放在 body 里而不是路径参数。
"""

import json
import logging
from typing import List, Optional

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from api.db.file_manager import LlmProviderRecord, get_db

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/llm", tags=["llm"])


class ValidateRequest(BaseModel):
    base_url: str
    api_key: str


class ListModelsRequest(BaseModel):
    base_url: str
    api_key: str


class LlmProviderCreate(BaseModel):
    name: str
    base_url: str
    api_key: str
    api_type: str = "openai-completions"
    rpm: int = Field(default=0, ge=0)
    # 兼容旧调用方一次性带上模型列表；新界面走 /llm/models 逐个维护
    models: List[dict] = Field(default_factory=list)


class LlmProviderUpdate(BaseModel):
    name: Optional[str] = None
    base_url: Optional[str] = None
    api_key: Optional[str] = None
    api_type: Optional[str] = None
    rpm: Optional[int] = Field(default=None, ge=0)
    models: Optional[List[dict]] = None


class LlmModelBody(BaseModel):
    """新增/更新模型时的请求体。"""

    provider_id: str
    id: str
    name: Optional[str] = None
    input: Optional[List[str]] = None
    reasoning: Optional[bool] = None
    contextWindow: Optional[int] = None
    maxTokens: Optional[int] = None
    cost: Optional[dict] = None


class LlmModelDeleteBody(BaseModel):
    provider_id: str
    id: str


def _models_url(base_url: str) -> str:
    return f"{base_url.rstrip('/')}/models"


def _clean_model(raw: dict) -> dict:
    """归一化模型对象：丢掉 rpm（已改为提供方级），补全 name。"""
    model = {k: v for k, v in raw.items() if k != "rpm"}
    model_id = str(model.get("id") or "").strip()
    if model_id:
        model["id"] = model_id
    name = str(model.get("name") or "").strip()
    model["name"] = name or model.get("id", "")
    return model


def _load_models(provider: LlmProviderRecord) -> List[dict]:
    try:
        models = json.loads(provider.models_json or "[]")
    except (TypeError, ValueError):
        return []
    if not isinstance(models, list):
        return []
    return [_clean_model(m) for m in models if isinstance(m, dict)]


def _model_to_json(model: dict, provider: LlmProviderRecord) -> dict:
    return {
        "provider_id": provider.id,
        "provider_name": provider.name,
        "base_url": provider.base_url,
        **model,
    }


def _get_provider_or_404(provider_id: str) -> LlmProviderRecord:
    provider = get_db().get_llm_provider(provider_id)
    if not provider:
        raise HTTPException(status_code=404, detail="大模型提供方不存在")
    return provider


def _provider_to_json(provider: LlmProviderRecord) -> dict:
    return {
        "id": provider.id,
        "name": provider.name,
        "base_url": provider.base_url,
        "api_key": provider.api_key,
        "api_type": provider.api_type,
        "rpm": provider.rpm,
        "models": _load_models(provider),
        "created_at": provider.created_at,
    }


@router.post("/providers/validate")
async def validate_provider(req: ValidateRequest):
    """Test if Base URL and API Key are valid by calling the provider's /models endpoint."""
    if not req.base_url or not req.base_url.strip():
        raise HTTPException(status_code=400, detail="Base URL 不能为空")
    url = _models_url(req.base_url.strip())
    headers = {"Authorization": f"Bearer {req.api_key or ''}"}
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.get(url, headers=headers)
            resp.raise_for_status()
    except httpx.HTTPStatusError as e:
        raise HTTPException(
            status_code=400,
            detail=f"校验失败: HTTP {e.response.status_code}",
        )
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"校验失败: {str(e)}")
    return {"success": True, "message": "配置正确"}


@router.post("/providers/list-models")
async def list_provider_models(req: ListModelsRequest):
    """Fetch available models from the provider (OpenAI-compatible GET /models)."""
    if not req.base_url or not req.base_url.strip():
        raise HTTPException(status_code=400, detail="Base URL 不能为空")
    url = _models_url(req.base_url.strip())
    headers = {"Authorization": f"Bearer {req.api_key or ''}"}
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.get(url, headers=headers)
            resp.raise_for_status()
            data = resp.json()
    except httpx.HTTPStatusError as e:
        raise HTTPException(
            status_code=400,
            detail=f"获取模型列表失败: HTTP {e.response.status_code}",
        )
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"获取模型列表失败: {str(e)}")

    raw_list = data.get("data") if isinstance(data, dict) else []
    if not isinstance(raw_list, list):
        raw_list = []
    models = []
    for m in raw_list:
        if isinstance(m, dict) and m.get("id"):
            models.append({
                "id": m["id"],
                "name": m.get("name") or m.get("id") or "",
            })
        elif isinstance(m, str):
            models.append({"id": m, "name": m})
    return {"models": models}


# ---------- 提供方管理 ----------


@router.get("/providers")
async def list_providers():
    """List all LLM providers."""
    providers = get_db().list_llm_providers()
    return {"providers": [_provider_to_json(p) for p in providers]}


@router.get("/providers/{provider_id}")
async def get_provider(provider_id: str):
    """Get one LLM provider."""
    return _provider_to_json(_get_provider_or_404(provider_id))


@router.post("/providers")
async def create_provider(req: LlmProviderCreate):
    """Create an LLM provider (rpm 为该提供方 + base_url 的每分钟请求上限)."""
    if not req.name or not req.name.strip():
        raise HTTPException(status_code=400, detail="名称不能为空")
    if not req.base_url or not req.base_url.strip():
        raise HTTPException(status_code=400, detail="base_url 不能为空")
    models_json = json.dumps([_clean_model(m) for m in req.models if isinstance(m, dict)])
    record = get_db().add_llm_provider(
        name=req.name.strip(),
        base_url=req.base_url.strip(),
        api_key=req.api_key or "",
        api_type=req.api_type or "openai-completions",
        models_json=models_json,
        rpm=req.rpm or 0,
    )
    return _provider_to_json(record)


@router.put("/providers/{provider_id}")
async def update_provider(provider_id: str, req: LlmProviderUpdate):
    """Update an LLM provider."""
    db = get_db()
    if not db.get_llm_provider(provider_id):
        raise HTTPException(status_code=404, detail="大模型提供方不存在")
    models_json = None
    if req.models is not None:
        models_json = json.dumps([_clean_model(m) for m in req.models if isinstance(m, dict)])
    ok = db.update_llm_provider(
        provider_id,
        name=req.name,
        base_url=req.base_url,
        api_key=req.api_key,
        api_type=req.api_type,
        models_json=models_json,
        rpm=req.rpm,
    )
    if not ok:
        raise HTTPException(status_code=500, detail="Update failed")
    return _provider_to_json(db.get_llm_provider(provider_id))


@router.delete("/providers/{provider_id}")
async def delete_provider(provider_id: str):
    """Delete an LLM provider (连同其模型配置)."""
    db = get_db()
    if not db.get_llm_provider(provider_id):
        raise HTTPException(status_code=404, detail="大模型提供方不存在")
    if not db.delete_llm_provider(provider_id):
        raise HTTPException(status_code=500, detail="Delete failed")
    return {"success": True}


# ---------- 模型管理 ----------


def _write_models(provider: LlmProviderRecord, models: List[dict]) -> None:
    ok = get_db().update_llm_provider(
        provider.id, models_json=json.dumps(models, ensure_ascii=False)
    )
    if not ok:
        raise HTTPException(status_code=500, detail="模型保存失败")


@router.get("/models")
async def list_models(provider_id: Optional[str] = None):
    """List models across providers, optionally filtered by provider."""
    providers = get_db().list_llm_providers()
    if provider_id:
        providers = [p for p in providers if p.id == provider_id]
    models = []
    for provider in providers:
        models.extend(_model_to_json(m, provider) for m in _load_models(provider))
    return {"models": models}


@router.post("/models")
async def create_model(req: LlmModelBody):
    """Add one model to a provider."""
    provider = _get_provider_or_404(req.provider_id)
    model_id = (req.id or "").strip()
    if not model_id:
        raise HTTPException(status_code=400, detail="模型 ID 不能为空")
    models = _load_models(provider)
    if any(m.get("id") == model_id for m in models):
        raise HTTPException(status_code=400, detail=f"该提供方下已有模型 {model_id}")
    payload = {
        k: v for k, v in req.model_dump().items() if k != "provider_id" and v is not None
    }
    models.append(_clean_model(payload))
    _write_models(provider, models)
    return _model_to_json(_clean_model(payload), provider)


@router.put("/models")
async def update_model(req: LlmModelBody):
    """Update one model in place (id 为模型标识，不可改名；改 id 请删旧建新)."""
    provider = _get_provider_or_404(req.provider_id)
    model_id = (req.id or "").strip()
    models = _load_models(provider)
    index = next((i for i, m in enumerate(models) if m.get("id") == model_id), None)
    if index is None:
        raise HTTPException(status_code=404, detail=f"未找到模型 {model_id}")
    payload = {k: v for k, v in req.model_dump().items() if k != "provider_id"}
    # 保留旧对象里未被本次表单覆盖的额外字段（如 cost 明细）
    merged = {**models[index], **{k: v for k, v in payload.items() if v is not None}}
    models[index] = _clean_model(merged)
    _write_models(provider, models)
    return _model_to_json(models[index], provider)


@router.delete("/models")
async def delete_model(req: LlmModelDeleteBody):
    """Delete one model from a provider (body 传 id，避免模型 id 里的 "/" 破坏路径)."""
    provider = _get_provider_or_404(req.provider_id)
    models = _load_models(provider)
    remaining = [m for m in models if m.get("id") != (req.id or "").strip()]
    if len(remaining) == len(models):
        raise HTTPException(status_code=404, detail=f"未找到模型 {req.id}")
    _write_models(provider, remaining)
    return {"success": True}
