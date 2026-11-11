"""GPU 模型驻留策略：空闲自动卸载 + 启动按需预热。

本机 10G 卡上 ASR / 流式识别引擎 / TTS 都是 GB 级模型，长期驻留会一直占着显存。
这里的策略是「尽量不占用显存」：

1. 启动默认不加载任何模型（把显存留给真正的工作），全局配置里可以改成启动预热；
2. 连续 N 分钟没有 GPU 任务（默认 5 分钟，可在全局配置里改）就卸载全部模型；
3. 下一次推理按需重新加载（各模型原本就是懒加载）。

判断「没有任务」的口径：GPU 锁空闲、没有排队/执行中的识别与合成任务、没有进行中的流式会话。
解读类任务跑在远端大模型上，不算本地 GPU 任务。

启动参数 ``--client`` 用于「个人电脑 / 客户端」场景：开启后**强制**空闲卸载（覆盖全局配置里
可能关闭的开关），并且启动不预热模型，保证不用模型时把显存 / 内存让出来。
未带 ``--client`` 时按全局配置走（默认开启空闲卸载，但可被配置关闭）。
"""

import logging
import os
import threading
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from api.app_settings import get_settings
from api.db.file_manager import get_db
from api.gpu import gpu_busy, gpu_idle_seconds

logger = logging.getLogger(__name__)

# 空闲检查间隔：比最短可配置的空闲时长（1 分钟）更密，保证到期后很快卸载
CHECK_INTERVAL_SEC = 20.0

# 会用到本地 GPU 模型的离线任务类型（识别、合成、字幕生成）
ASR_TASK_TYPES = ("asr_offline", "asr_realtime", "lesson_subtitle")
TTS_TASK_TYPES = ("tts_generate", "tts_synthesis_segment", "tts_preview")
# lesson_convert 内部按需切换识别/合成模型，预热哪个都不确定，交给任务自己加载
PENDING_SCAN_LIMIT = 50

_stop_event = threading.Event()
_watcher_lock = threading.Lock()
_watcher_thread: Optional[threading.Thread] = None
_last_release_at: Optional[str] = None

# 客户端模式（启动参数 --client）：强制空闲卸载 + 启动不预热。
# 优先取程序显式设置的开关；未设置时回退到环境变量（reload 子进程靠它继承）。
_client_mode = os.environ.get("STUDY_CLIENT_MODE") == "1"


def set_client_mode(value: bool) -> None:
    """设置客户端模式（由 main.py 解析 --client 后调用）。"""
    global _client_mode
    _client_mode = bool(value)


def is_client_mode() -> bool:
    """是否以客户端模式运行：开启时空闲卸载被强制启用。"""
    return _client_mode


# ==================== 模型现状 ====================


def loaded_models() -> List[str]:
    """当前驻留显存的本地模型（中文名，供空闲回收与界面展示）。"""
    names: List[str] = []
    try:
        from api.asr import ASRModel

        if ASRModel.is_loaded():
            names.append("语音识别（ASR）")
    except Exception:
        logger.debug("检查 ASR 模型状态失败", exc_info=True)
    try:
        from api.asr.streaming import engine

        if engine.is_loaded:
            names.append("流式识别引擎")
    except Exception:
        logger.debug("检查流式识别引擎状态失败", exc_info=True)
    try:
        from api.tts.model import loaded_tts_models

        names.extend(loaded_tts_models())
    except Exception:
        logger.debug("检查 TTS 模型状态失败", exc_info=True)
    return names


def _release_streaming_engine() -> bool:
    from api.asr.streaming import engine

    # only_if_idle：有进行中的流式会话时不释放（释放会让那条会话断掉）
    return engine.release(only_if_idle=True)


def _release_asr() -> bool:
    from api.asr import ASRModel

    if not ASRModel.is_loaded():
        return False
    ASRModel.release()
    return True


def _release_tts() -> bool:
    from api.tts.model import loaded_tts_models, release_tts_models

    if not loaded_tts_models():
        return False
    release_tts_models()
    return True


def release_all_models() -> List[str]:
    """释放所有本地模型的显存，返回本次实际释放的模型名（未加载的不算）。"""
    global _last_release_at
    released: List[str] = []
    for label, release in (
        ("流式识别引擎", _release_streaming_engine),
        ("语音识别（ASR）", _release_asr),
        ("语音合成（TTS）", _release_tts),
    ):
        try:
            if release():
                released.append(label)
        except Exception:
            logger.exception("释放%s显存失败", label)
    if released:
        _last_release_at = datetime.now(timezone.utc).isoformat()
        logger.info("已释放模型显存：%s（下次推理按需重新加载）", "、".join(released))
    return released


# ==================== 空闲判断 ====================


def _pending_gpu_task_count() -> int:
    """排队或执行中的本地 GPU 任务数：有活干就不算空闲，避免刚卸载又要加载。"""
    db = get_db()
    statuses = ["pending", "processing"]
    total = 0
    for task_type in (*ASR_TASK_TYPES, *TTS_TASK_TYPES, "lesson_convert"):
        total += db.count_offline_tasks(statuses=statuses, task_type=task_type)
    return total


def _active_streaming_sessions() -> int:
    try:
        from api.asr.streaming import sessions

        return sessions.active_count()
    except Exception:
        logger.debug("检查流式会话失败", exc_info=True)
        return 0


def tick() -> List[str]:
    """一次空闲检查；返回本次释放的模型（空列表表示还不到时候或不该释放）。"""
    settings = get_settings()
    # 客户端模式（--client）强制开启空闲卸载，覆盖全局配置里可能关闭的开关，
    # 让个人电脑在不用模型时把显存 / 内存让出来；非客户端模式仍按全局配置走。
    enabled = _client_mode or settings["gpu_idle_unload_enabled"]
    if not enabled:
        return []
    minutes = int(settings["gpu_idle_unload_minutes"])
    if minutes <= 0:
        return []

    if not loaded_models():
        return []
    if gpu_idle_seconds() < minutes * 60:
        return []
    if gpu_busy():
        return []
    if _pending_gpu_task_count() > 0:
        return []
    if _active_streaming_sessions() > 0:
        return []
    return release_all_models()


def gpu_status() -> Dict[str, Any]:
    """GPU 模型驻留现状，供全局配置页展示。"""
    try:
        pending = _pending_gpu_task_count()
    except Exception:
        logger.debug("统计排队任务失败", exc_info=True)
        pending = 0
    return {
        "loaded_models": loaded_models(),
        "gpu_busy": gpu_busy(),
        "idle_seconds": round(gpu_idle_seconds(), 1),
        "pending_gpu_tasks": pending,
        "streaming_sessions": _active_streaming_sessions(),
        "last_release_at": _last_release_at,
        "check_interval_seconds": CHECK_INTERVAL_SEC,
        "client_mode": _client_mode,
    }


# ==================== 后台线程 ====================


def _loop() -> None:
    mode = "客户端模式（强制空闲卸载）" if _client_mode else "按全局配置"
    logger.info(
        "GPU 空闲回收线程已启动（%s，检查间隔 %.0f 秒）",
        mode,
        CHECK_INTERVAL_SEC,
    )
    while not _stop_event.is_set():
        try:
            tick()
        except Exception:
            logger.exception("GPU 空闲回收检查失败")
        _stop_event.wait(CHECK_INTERVAL_SEC)
    logger.info("GPU 空闲回收线程已停止")


def start_idle_watcher() -> None:
    global _watcher_thread
    with _watcher_lock:
        if _watcher_thread is not None and _watcher_thread.is_alive():
            return
        _stop_event.clear()
        _watcher_thread = threading.Thread(
            target=_loop, name="gpu-idle-watcher", daemon=True
        )
        _watcher_thread.start()


def stop_idle_watcher(timeout: float = 2.0) -> None:
    _stop_event.set()
    thread = _watcher_thread
    if thread is not None and thread.is_alive():
        thread.join(timeout=timeout)


# ==================== 启动预热 ====================


def _first_pending_gpu_task() -> Optional[Dict[str, Any]]:
    """按队列顺序取第一个会用本地模型的待执行任务。"""
    try:
        tasks = get_db().list_offline_tasks(statuses=["pending"], limit=PENDING_SCAN_LIMIT)
    except Exception:
        logger.exception("读取待执行任务失败，跳过启动预热")
        return None
    candidates = [t for t in tasks if t.get("type") in (*ASR_TASK_TYPES, *TTS_TASK_TYPES)]
    if not candidates:
        return None
    # 队列实际按「优先级高、创建早」出队；list_offline_tasks 是创建时间倒序，这里重排
    candidates.sort(key=lambda t: (-int(t.get("priority") or 0), str(t.get("created_at") or "")))
    return candidates[0]


def _warmup_asr(task_type: str, payload: Dict[str, Any]) -> None:
    """预热识别模型；要时间轴（字幕/歌词）时连强制对齐一起加载，否则任务里会重载一次。"""
    from api.asr import ASRModel

    need_aligner = task_type == "lesson_subtitle" or bool(
        payload.get("generate_subtitle") or payload.get("generate_lyrics")
    )
    logger.info("启动预热：加载语音识别模型%s", "（含时间戳对齐）" if need_aligner else "")
    ASRModel().load_model(with_forced_aligner=need_aligner)


def _warmup_tts(payload: Dict[str, Any]) -> None:
    voice_id = payload.get("voice_id")
    if not voice_id:
        voice_ids = payload.get("voice_ids") or []
        voice_id = voice_ids[0] if voice_ids else None
    if not voice_id:
        logger.info("启动预热跳过：合成任务未指定音色")
        return
    voice = get_db().get_tts_voice(str(voice_id))
    if voice is None:
        logger.info("启动预热跳过：音色不存在（%s）", voice_id)
        return

    from api.tts.model import get_tts_base_model, get_tts_design_model, get_tts_model

    loader = {
        "builtin": get_tts_model,
        "cloned": get_tts_base_model,
        "designed": get_tts_design_model,
    }.get(voice.type)
    if loader is None:
        logger.info("启动预热跳过：未知音色类型 %s", voice.type)
        return
    logger.info("启动预热：加载语音合成模型（音色 %s，类型 %s）", voice.name, voice.type)
    loader()


def _warmup_worker(task: Dict[str, Any]) -> None:
    task_type = str(task.get("type") or "")
    payload = task.get("payload") or {}
    try:
        if task_type in ASR_TASK_TYPES:
            _warmup_asr(task_type, payload)
        elif task_type in TTS_TASK_TYPES:
            _warmup_tts(payload)
    except Exception:
        logger.exception("启动预热失败，任务执行时会重新加载模型")


def warmup_on_startup() -> None:
    """按全局配置决定启动时是否预热模型。

    默认不预热；即使开启，没有排队任务也不加载 —— 没活干就不占显存。
    预热放在后台线程里做，避免模型加载拖慢服务启动。

    客户端模式（--client）下不预热：模型本就按需加载、空闲后自动卸载，
    启动预热只会加载完再等空闲卸载，白白浪费一次加载时间。
    """
    if _client_mode:
        logger.info("客户端模式：启动不预热模型，模型按需加载、空闲后自动卸载")
        return
    settings = get_settings()
    if not settings["gpu_startup_load_models"]:
        logger.info("启动不加载模型（全局配置已关闭启动预热），有任务时按需加载")
        return
    task = _first_pending_gpu_task()
    if task is None:
        logger.info("当前没有排队中的识别/合成任务，启动时不加载模型")
        return
    threading.Thread(
        target=_warmup_worker, args=(task,), name="gpu-warmup", daemon=True
    ).start()
