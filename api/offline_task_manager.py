"""
DB-backed offline task queue and the single background worker that drains it.

All long-running recognition / synthesis jobs go through this module so they can
be prioritized, paused, inspected and resumed after a restart.
"""

import logging
import threading
import time
from datetime import datetime, time as dtime, timedelta, timezone
from typing import Callable, Optional

from opentelemetry import trace

from api.db.file_manager import get_db
from api.telemetry import get_tracer, inject_trace_context, link_from_payload, record_exception

logger = logging.getLogger(__name__)

TERMINAL_STATUSES = ("completed", "failed", "canceled")

_stop_event = threading.Event()
_wake_event = threading.Event()
_worker_thread: Optional[threading.Thread] = None
_running_task_id: Optional[str] = None
_worker_lock = threading.Lock()


class TaskCancelled(Exception):
    """Raised by handlers when a running task has been asked to stop."""


# 保留最近多少条状态文案：任务结束后 message 会被最终文案覆盖，
# 留下执行记录才能回看卡在哪一步。课节转换按分片记录，字幕+配音合计约 150 条，
# 这里留足够余量；列表接口会剔除这段数据，只有详情接口返回。
MESSAGE_LOG_LIMIT = 200


class TaskState(dict):
    """Mutable task progress dict that is persisted to SQLite as it changes."""

    def __init__(self, task_id: str, initial: dict):
        super().__init__()
        self._task_id = task_id
        self._last_save = 0.0
        # 当前处理阶段（如「字幕翻译」），只用于给执行记录分组，不落库
        self._stage = {"key": "", "label": ""}
        for key, value in initial.items():
            dict.__setitem__(self, key, value)

    def __setitem__(self, key, value):
        dict.__setitem__(self, key, value)
        if key == "message" and isinstance(value, str) and value.strip():
            self._record_message(value)
        self.save(force=key in ("status", "result", "error"))

    def set_stage(self, key: str, label: str) -> None:
        """切换处理阶段，之后的状态文案都会归到这个阶段下。"""
        self._stage = {"key": key, "label": label}
        self.save()

    def _record_message(self, message: str) -> None:
        """把状态文案追加到执行记录，随 state 一起落库。"""
        log = dict.get(self, "message_log")
        if not isinstance(log, list):
            log = []
        if log and isinstance(log[-1], dict) and log[-1].get("message") == message:
            return
        entry = {
            "at": datetime.now(timezone.utc).isoformat(),
            "message": message,
            "stage": self._stage.get("key", ""),
            "stage_label": self._stage.get("label", ""),
        }
        dict.__setitem__(self, "message_log", [*log, entry][-MESSAGE_LOG_LIMIT:])

    def save(self, force: bool = False) -> None:
        now = time.monotonic()
        if not force and now - self._last_save < 0.5:
            return
        self._last_save = now
        try:
            get_db().save_offline_task_state(self._task_id, dict(self))
        except Exception:
            logger.exception("Failed to persist offline task state: %s", self._task_id)

    def check_cancelled(self) -> None:
        if get_db().is_offline_task_cancel_requested(self._task_id):
            raise TaskCancelled("任务已取消")

    # Alias so handlers can use either name.
    raise_if_cancelled = check_cancelled


class ChildState(dict):
    """子任务的进度字典：进度写在自己身上，取消信号与提示文案转发给父任务。

    子任务（如课节任务里嵌套的一次识别）不应该覆盖父任务的总量与进度，
    但必须能被同一个取消请求打断，并且让用户看到子任务的细粒度进度。
    """

    def __init__(self, parent: dict, message_prefix: str = ""):
        super().__init__()
        self._parent = parent
        self._prefix = message_prefix

    def __setitem__(self, key, value):
        dict.__setitem__(self, key, value)
        if key == "message" and isinstance(value, str) and value:
            self._parent["message"] = f"{self._prefix}{value}"

    def check_cancelled(self) -> None:
        checker = getattr(self._parent, "check_cancelled", None)
        if callable(checker):
            checker()

    raise_if_cancelled = check_cancelled

    def set_stage(self, key: str, label: str) -> None:
        """子任务的阶段归到父任务，保证执行记录的分组是连续的。"""
        setter = getattr(self._parent, "set_stage", None)
        if callable(setter):
            setter(key, label)


def _parse_dt(raw: Optional[str]) -> Optional[datetime]:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    if dt.tzinfo is None:
        dt = dt.astimezone()
    return dt


def _period_start(value: str) -> Optional[dtime]:
    try:
        hour, minute = str(value).split(":", 1)
        return dtime(int(hour), int(minute))
    except (TypeError, ValueError):
        return None


def _normalized_periods(raw) -> list[dict]:
    periods: list[dict] = []
    if not isinstance(raw, list):
        return periods
    for item in raw:
        if not isinstance(item, dict):
            continue
        start = _period_start(item.get("start"))
        end = _period_start(item.get("end"))
        if start is None or end is None:
            continue
        periods.append({"start": start.strftime("%H:%M"), "end": end.strftime("%H:%M")})
    return periods


def _in_period(now: dtime, period: dict) -> bool:
    start = _period_start(period.get("start"))
    end = _period_start(period.get("end"))
    if start is None or end is None:
        return False
    if start == end:
        return True  # 00:00-00:00 treated as all day
    if start < end:
        return start <= now < end
    # Crosses midnight, e.g. 22:00-06:00
    return now >= start or now < end


def _next_period_start(now: datetime, periods: list[dict]) -> Optional[datetime]:
    candidates = []
    for period in periods:
        start = _period_start(period.get("start"))
        if start is None:
            continue
        candidate = datetime.combine(now.date(), start, tzinfo=now.tzinfo)
        if candidate <= now:
            candidate += timedelta(days=1)
        candidates.append(candidate)
    return min(candidates) if candidates else None


def get_settings() -> dict:
    raw = get_db().get_offline_task_settings()
    periods = _normalized_periods(raw.get("work_periods"))
    paused_until = raw.get("paused_until")
    return {
        "work_periods": periods,
        "paused_until": paused_until if _parse_dt(paused_until) else None,
        "pause_reason": raw.get("pause_reason") or None,
    }


def update_settings(
    work_periods: Optional[list[dict]] = None,
    paused_until: Optional[str] = None,
    pause_reason: Optional[str] = None,
) -> dict:
    current = get_settings()
    next_settings = {
        "work_periods": _normalized_periods(work_periods)
        if work_periods is not None
        else current["work_periods"],
        "paused_until": paused_until if paused_until is not None else current["paused_until"],
        "pause_reason": pause_reason if pause_reason is not None else current["pause_reason"],
    }
    get_db().save_offline_task_settings(next_settings)
    _wake_event.set()
    return get_settings()


def pause_for(seconds: float, reason: Optional[str] = None) -> dict:
    seconds = max(float(seconds), 0.0)
    until = datetime.now().astimezone() + timedelta(seconds=seconds)
    return update_settings(
        paused_until=until.isoformat(),
        pause_reason=reason or f"手动暂停 {int(seconds)} 秒",
    )


def resume() -> dict:
    return update_settings(paused_until=None, pause_reason=None)


def get_pause_status(now: Optional[datetime] = None) -> dict:
    """Return whether the worker should currently hold off, and until when."""
    now = now or datetime.now().astimezone()
    settings = get_settings()

    paused_until = _parse_dt(settings.get("paused_until"))
    if paused_until and now < paused_until:
        return {
            "paused": True,
            "reason": "manual",
            "until": paused_until.isoformat(),
            "seconds_left": max(int((paused_until - now).total_seconds()), 0),
            "message": settings.get("pause_reason") or "手动暂停中",
        }

    periods = settings.get("work_periods") or []
    if periods and not any(_in_period(now.time(), p) for p in periods):
        next_start = _next_period_start(now, periods)
        return {
            "paused": True,
            "reason": "schedule",
            "until": next_start.isoformat() if next_start else None,
            "seconds_left": max(int((next_start - now).total_seconds()), 0) if next_start else None,
            "message": "当前不在离线任务工作时间段",
        }

    return {"paused": False, "reason": None, "until": None, "seconds_left": None, "message": "运行中"}


def get_worker_status() -> dict:
    pause = get_pause_status()
    if pause["paused"]:
        state = "paused"
    elif _running_task_id:
        state = "running"
    else:
        state = "idle"
    return {
        "state": state,
        "running_task_id": _running_task_id,
        "pause": pause,
    }


def enqueue_task(
    task_type: str,
    title: str,
    payload: Optional[dict] = None,
    priority: int = 0,
) -> dict:
    # 把发起请求的 trace 上下文写进 payload，worker 侧用 Link 关联回本次请求
    payload = inject_trace_context(dict(payload or {}))
    task = get_db().add_offline_task(task_type, title, payload=payload, priority=priority)
    _wake_event.set()
    return task


def _friendly_error(exc: Exception) -> str:
    text = str(exc)
    if "out of memory" in text.lower():
        return "显存不足（CUDA out of memory）：请等待其他任务结束或调整工作时间段后重试"
    return text or exc.__class__.__name__


def _get_handler(task_type: str) -> Callable:
    from api.offline_task_handlers import HANDLERS

    handler = HANDLERS.get(task_type)
    if not handler:
        raise RuntimeError(f"未知的离线任务类型: {task_type}")
    return handler


def _queue_wait_seconds(task: dict) -> float:
    """任务从入队到开始执行的等待时长（秒）。"""
    created = task.get("created_at")
    started = task.get("started_at")
    if not created:
        return 0.0
    try:
        created_at = datetime.fromisoformat(str(created).replace("Z", "+00:00"))
        started_at = (
            datetime.fromisoformat(str(started).replace("Z", "+00:00"))
            if started
            else datetime.now(timezone.utc)
        )
    except (TypeError, ValueError):
        return 0.0
    if created_at.tzinfo is None:
        created_at = created_at.replace(tzinfo=timezone.utc)
    if started_at.tzinfo is None:
        started_at = started_at.replace(tzinfo=timezone.utc)
    return round(max((started_at - created_at).total_seconds(), 0.0), 3)


def _execute_task(task: dict) -> None:
    """为一次离线任务建立 span，任务结束后补状态与进度属性。"""
    payload = task.get("payload") or {}
    with get_tracer(__name__).start_as_current_span(
        f"offline_task.{task['type']}",
        kind=trace.SpanKind.CONSUMER,
        links=link_from_payload(payload),
        attributes={
            "task.id": task["id"],
            "task.type": task["type"],
            "task.title": task.get("title") or "",
            "task.priority": int(task.get("priority") or 0),
            "task.queue_wait_s": _queue_wait_seconds(task),
        },
    ) as span:
        state = _run_task_body(task)
        status = state.get("status") or "unknown"
        span.set_attribute("task.status", status)
        span.set_attribute("task.total", int(state.get("total") or 0))
        span.set_attribute("task.done", int(state.get("done") or 0))
        if status == "failed":
            span.set_status(
                trace.Status(trace.StatusCode.ERROR, state.get("error") or "任务失败")
            )
        elif status == "canceled":
            span.set_attribute("task.canceled", True)


def _run_task_body(task: dict) -> TaskState:
    global _running_task_id
    state = TaskState(task["id"], task)

    def _finish(status: str, message: str, error: Optional[str] = None) -> None:
        state["status"] = status
        state["message"] = message
        if error is not None:
            state["error"] = error
        if status == "completed":
            state["progress"] = 100.0
        state.save(force=True)

    try:
        state["status"] = "processing"
        if not state.get("message") or state.get("message") == "开始执行…":
            state["message"] = "开始执行…"
        state.save(force=True)
        handler = _get_handler(task["type"])
        handler(state, task.get("payload") or {})
        if state.get("status") not in TERMINAL_STATUSES:
            _finish("completed", state.get("message") or "任务完成")
    except TaskCancelled:
        logger.info("离线任务已取消: %s", task["id"])
        _finish("canceled", "已取消")
    except Exception as exc:
        record_exception(exc)
        logger.exception("离线任务失败: %s", task["id"])
        _finish("failed", "任务失败", _friendly_error(exc))
    finally:
        state.save(force=True)
        _running_task_id = None
    return state


def _worker_loop() -> None:
    global _running_task_id
    db = get_db()
    logger.info("Offline task worker started")
    while not _stop_event.is_set():
        try:
            pause = get_pause_status()
            if pause["paused"]:
                _wake_event.wait(1.0)
                _wake_event.clear()
                continue

            task = db.claim_next_offline_task()
            if not task:
                _wake_event.wait(2.0)
                _wake_event.clear()
                continue

            _running_task_id = task["id"]
            logger.info("Offline task started: %s (%s)", task["id"], task["type"])
            _execute_task(task)
            logger.info("Offline task finished: %s", task["id"])
        except Exception:
            logger.exception("Offline task worker loop error")
            _wake_event.wait(2.0)
            _wake_event.clear()
    logger.info("Offline task worker stopped")


def start_worker() -> None:
    global _worker_thread
    with _worker_lock:
        if _worker_thread and _worker_thread.is_alive():
            return
        try:
            requeued = get_db().reset_running_offline_tasks()
            if requeued:
                logger.warning("Requeued %s interrupted offline task(s)", requeued)
        except Exception:
            logger.exception("Failed to reset interrupted offline tasks")
        _stop_event.clear()
        _wake_event.clear()
        _worker_thread = threading.Thread(
            target=_worker_loop, name="offline-task-worker", daemon=True
        )
        _worker_thread.start()


def stop_worker(timeout: float = 3.0) -> None:
    _stop_event.set()
    _wake_event.set()
    thread = _worker_thread
    if thread and thread.is_alive():
        thread.join(timeout=timeout)


def wake_worker() -> None:
    """Nudge the worker after settings or queue changes."""
    _wake_event.set()
