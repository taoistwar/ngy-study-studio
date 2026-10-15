"""LLM provider management API (OpenAI-compatible)."""

import json
from typing import Any, List, Optional

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import get_db

router = APIRouter(prefix="/api/llm", tags=["llm"])


class ValidateRequest(BaseModel):
    base_url: str
    api_key: str


class ListModelsRequest(BaseModel):
    base_url: str
    api_key: str


def _models_url(base_url: str) -> str:
    return f"{base_url.rstrip('/')}/models"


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


class LlmProviderCreate(BaseModel):
    name: str
    base_url: str
    api_key: str
    api_type: str = "openai-completions"
    models: List[dict]  # list of {id, name, ...}


class LlmProviderUpdate(BaseModel):
    name: Optional[str] = None
    base_url: Optional[str] = None
    api_key: Optional[str] = None
    api_type: Optional[str] = None
    models: Optional[List[dict]] = None


def _provider_to_json(provider) -> dict:
    import json
    models = []
    if provider.models_json:
        try:
            models = json.loads(provider.models_json)
        except Exception:
            models = []
    return {
        "id": provider.id,
        "name": provider.name,
        "base_url": provider.base_url,
        "api_key": provider.api_key,
        "api_type": provider.api_type,
        "models": models,
        "created_at": provider.created_at,
    }


@router.get("/providers")
async def list_providers():
    """List all LLM providers."""
    db = get_db()
    providers = db.list_llm_providers()
    return {"providers": [_provider_to_json(p) for p in providers]}


@router.get("/providers/{provider_id}")
async def get_provider(provider_id: str):
    """Get one LLM provider."""
    db = get_db()
    provider = db.get_llm_provider(provider_id)
    if not provider:
        raise HTTPException(status_code=404, detail="Provider not found")
    return _provider_to_json(provider)


@router.post("/providers")
async def create_provider(req: LlmProviderCreate):
    """Create an LLM provider."""
    import json
    if not req.name or not req.name.strip():
        raise HTTPException(status_code=400, detail="名称不能为空")
    if not req.base_url or not req.base_url.strip():
        raise HTTPException(status_code=400, detail="base_url 不能为空")
    models_json = json.dumps(req.models if req.models is not None else [])
    db = get_db()
    record = db.add_llm_provider(
        name=req.name.strip(),
        base_url=req.base_url.strip(),
        api_key=req.api_key or "",
        api_type=req.api_type or "openai-completions",
        models_json=models_json,
    )
    return _provider_to_json(record)


@router.put("/providers/{provider_id}")
async def update_provider(provider_id: str, req: LlmProviderUpdate):
    """Update an LLM provider."""
    import json
    db = get_db()
    provider = db.get_llm_provider(provider_id)
    if not provider:
        raise HTTPException(status_code=404, detail="Provider not found")
    models_json = req.models
    if models_json is not None:
        models_json = json.dumps(models_json)
    ok = db.update_llm_provider(
        provider_id,
        name=req.name,
        base_url=req.base_url,
        api_key=req.api_key,
        api_type=req.api_type,
        models_json=models_json,
    )
    if not ok:
        raise HTTPException(status_code=500, detail="Update failed")
    updated = db.get_llm_provider(provider_id)
    return _provider_to_json(updated)


@router.delete("/providers/{provider_id}")
async def delete_provider(provider_id: str):
    """Delete an LLM provider."""
    db = get_db()
    if not db.get_llm_provider(provider_id):
        raise HTTPException(status_code=404, detail="Provider not found")
    ok = db.delete_llm_provider(provider_id)
    if not ok:
        raise HTTPException(status_code=500, detail="Delete failed")
    return {"success": True}
