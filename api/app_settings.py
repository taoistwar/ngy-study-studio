"""全局运行时配置：GPU 模型驻留策略等应用级开关。

配置存在 SQLite 的 `app_settings` 单行表里，进程内缓存一份；改完立即生效，不需要重启。
读取入口统一走 `get_settings()`，它总会返回带默认值的完整字典，调用方不必自己兜底。

约定：键名 `gpu_idle_unload_*` 属于「空闲卸载」策略，`gpu_startup_*` 属于「启动预热」策略。
"""

import logging
import threading
from typing import Any, Dict

from api.db.file_manager import get_db

logger = logging.getLogger(__name__)

# 空闲多久（分钟）没有任务就卸载模型
DEFAULT_IDLE_UNLOAD_MINUTES = 5
MIN_IDLE_UNLOAD_MINUTES = 1
MAX_IDLE_UNLOAD_MINUTES = 24 * 60

# 全局配置默认值：空闲 5 分钟卸载；启动时不预热模型
DEFAULTS: Dict[str, Any] = {
    "gpu_idle_unload_enabled": True,
    "gpu_idle_unload_minutes": DEFAULT_IDLE_UNLOAD_MINUTES,
    "gpu_startup_load_models": False,
}

_lock = threading.RLock()
_cache: Dict[str, Any] | None = None


def _as_bool(value: Any, fallback: bool) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes", "on")
    return fallback


def _normalize(raw: Any) -> Dict[str, Any]:
    """把库里的原始值收敛成合法配置：缺字段补默认、类型不对回退、分钟数夹在区间内。"""
    data: Dict[str, Any] = dict(DEFAULTS)
    if not isinstance(raw, dict):
        return data

    data["gpu_idle_unload_enabled"] = _as_bool(
        raw.get("gpu_idle_unload_enabled"), DEFAULTS["gpu_idle_unload_enabled"]
    )
    data["gpu_startup_load_models"] = _as_bool(
        raw.get("gpu_startup_load_models"), DEFAULTS["gpu_startup_load_models"]
    )

    minutes = raw.get("gpu_idle_unload_minutes", DEFAULT_IDLE_UNLOAD_MINUTES)
    try:
        minutes = int(minutes)
    except (TypeError, ValueError):
        minutes = DEFAULT_IDLE_UNLOAD_MINUTES
    data["gpu_idle_unload_minutes"] = min(
        max(minutes, MIN_IDLE_UNLOAD_MINUTES), MAX_IDLE_UNLOAD_MINUTES
    )
    return data


def get_settings() -> Dict[str, Any]:
    """读取全局配置（带进程内缓存）；首次调用从数据库加载。"""
    global _cache
    with _lock:
        if _cache is None:
            try:
                raw = get_db().get_app_settings()
            except Exception:
                logger.exception("读取全局配置失败，使用默认值")
                raw = {}
            _cache = _normalize(raw)
        return dict(_cache)


def update_settings(**changes: Any) -> Dict[str, Any]:
    """局部更新全局配置（None 表示不改），落库并刷新缓存，返回更新后的完整配置。"""
    global _cache
    with _lock:
        merged = {**get_settings(), **{k: v for k, v in changes.items() if v is not None}}
        normalized = _normalize(merged)
        get_db().save_app_settings(normalized)
        _cache = normalized
        logger.info(
            "全局配置已更新：空闲卸载=%s（%s 分钟），启动预热=%s",
            normalized["gpu_idle_unload_enabled"],
            normalized["gpu_idle_unload_minutes"],
            normalized["gpu_startup_load_models"],
        )
        return dict(normalized)
