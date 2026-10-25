"""
按提供方维度的 RPM（每分钟请求数）限流。

大模型请求可能来自离线任务 worker 线程，也可能来自 HTTP 请求线程，
因此这里是进程级、线程安全的滑动窗口：同一个 key 在最近 60 秒内最多
放行 ``rpm`` 次，超出就阻塞到最早的那次请求滑出窗口。

key 由调用方给出（约定为 ``<provider_id>:<base_url>``，见 api/llm/client.py），
同一提供方下的所有模型共享额度；rpm <= 0 表示不限。
"""

import logging
import threading
import time
from collections import deque
from typing import Deque, Dict

logger = logging.getLogger(__name__)

WINDOW_SECONDS = 60.0

_lock = threading.Lock()
_history: Dict[str, Deque[float]] = {}


def _prune(history: Deque[float], now: float) -> None:
    """丢掉已经滑出窗口的请求时间戳。"""
    while history and now - history[0] >= WINDOW_SECONDS:
        history.popleft()


def acquire(key: str, rpm: int) -> float:
    """阻塞直到该 key 的 RPM 配额可用，返回本次累计等待的秒数。"""
    if rpm <= 0 or not key:
        return 0.0

    waited = 0.0
    while True:
        with _lock:
            history = _history.setdefault(key, deque())
            now = time.monotonic()
            _prune(history, now)
            if len(history) < rpm:
                history.append(now)
                if waited > 0:
                    logger.info("RPM 限流：%s 等待 %.1fs 后放行（上限 %d 次/分）", key, waited, rpm)
                return waited
            # 最早那次请求滑出窗口才有名额；加一点余量避免浮点边界抖动
            wait = min(max(WINDOW_SECONDS - (now - history[0]) + 0.01, 0.05), WINDOW_SECONDS)
        time.sleep(wait)
        waited += wait
