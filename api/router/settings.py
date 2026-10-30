"""全局配置 API：GPU 模型驻留策略与当前显存状态。"""

from typing import Any, Dict, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from api.app_settings import (
    MAX_IDLE_UNLOAD_MINUTES,
    MIN_IDLE_UNLOAD_MINUTES,
    get_settings,
    update_settings,
)
from api.gpu import gpu_busy
from api.gpu_idle import gpu_status, release_all_models

router = APIRouter(prefix="/api/settings", tags=["settings"])


class UpdateSettingsRequest(BaseModel):
    """字段皆可选：只提交需要改的项，未提交的保持原值。"""

    gpu_idle_unload_enabled: Optional[bool] = None
    gpu_idle_unload_minutes: Optional[int] = Field(
        None,
        ge=MIN_IDLE_UNLOAD_MINUTES,
        le=MAX_IDLE_UNLOAD_MINUTES,
        description="连续多少分钟没有任务就卸载模型",
    )
    gpu_startup_load_models: Optional[bool] = None


def _payload() -> Dict[str, Any]:
    return {"settings": get_settings(), "gpu": gpu_status()}


@router.get("")
async def read_settings() -> Dict[str, Any]:
    """读取全局配置与当前显存占用状态。"""
    return _payload()


@router.put("")
async def write_settings(req: UpdateSettingsRequest) -> Dict[str, Any]:
    """局部更新全局配置，改完立即生效（不需要重启后端）。"""
    update_settings(**req.model_dump(exclude_none=True))
    return _payload()


@router.post("/gpu/unload")
async def unload_gpu_models() -> Dict[str, Any]:
    """立即卸载本地模型，把显存让出来（下次推理会按需重新加载）。"""
    if gpu_busy():
        raise HTTPException(status_code=409, detail="有模型加载或推理正在执行，请稍后重试")
    released = release_all_models()
    return {"released": released, **_payload()}
