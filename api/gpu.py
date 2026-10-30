"""GPU 互斥锁与显存回收。

本机只有一张 10G 显卡（RTX 3080），而 ASR(1.7B) + 强制对齐(0.6B) 与 TTS(1.7B) 都是 GB 级模型，
两者同时驻留必然 `CUDA error: out of memory`；更麻烦的是 OOM 会污染 CUDA 上下文，
之后该进程内所有推理都会立刻失败，只能重启后端进程。

因此约定：
1. 所有「加载模型 / 跑推理」的入口都先持有 `GPU_LOCK`（可重入，同线程嵌套没问题）；
2. 加载某一侧模型前，先释放另一侧模型（见 `release_tts_models` / `release_asr_model`）。

`GPU_LOCK` 顺带记录最近一次加锁时间，`api/gpu_idle.py` 据此判断「多久没有 GPU 任务」，
到期把模型全部卸载，把显存让出来（下次推理按需重新加载）。
"""

import gc
import threading
import time
from contextlib import contextmanager
from typing import Iterator

from api.telemetry import get_tracer


class GpuLock:
    """GPU 互斥锁 + 最近使用时间（空闲回收的判断依据）。

    对外接口与 `threading.RLock` 一致（`with` / `acquire` / `release`），额外提供
    `idle_seconds()` 与 `is_busy()`。加锁与释放都会刷新使用时间：一次推理的起止
    都算「刚用过」，空闲时长从最后一次 GPU 操作结束算起。
    """

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._meta_lock = threading.Lock()
        self._last_activity = time.monotonic()

    def acquire(self, blocking: bool = True, timeout: float = -1) -> bool:
        got = self._lock.acquire(True, timeout) if blocking else self._lock.acquire(False)
        if got:
            self._touch()
        return got

    def release(self) -> None:
        self._touch()
        self._lock.release()

    def _touch(self) -> None:
        with self._meta_lock:
            self._last_activity = time.monotonic()

    def __enter__(self) -> "GpuLock":
        self.acquire()
        return self

    def __exit__(self, *_exc_info) -> None:
        self.release()

    def idle_seconds(self) -> float:
        """距最近一次加锁/释放过去了多少秒。"""
        with self._meta_lock:
            return time.monotonic() - self._last_activity

    def is_busy(self) -> bool:
        """是否有线程正持有锁；探测本身不刷新空闲计时。

        RLock 没有 locked()，用一次非阻塞 acquire 试探；同线程持锁会重入，
        那正是「本线程在干活」的情况，对排队与空闲回收判断来说等同于不忙。
        """
        if self._lock.acquire(False):
            self._lock.release()
            return False
        return True


# ASR 与 TTS 共用的显存互斥锁：同一时刻只有一方能加载模型或推理
GPU_LOCK = GpuLock()


@contextmanager
def gpu_guard(name: str, **attributes) -> Iterator[None]:
    """持有 GPU_LOCK；仅在真正等待时补一个 ``gpu.wait`` span。

    未发生竞争时（RLock 立即拿到）不产生任何 span，避免逐帧解码时刷屏。
    """
    if GPU_LOCK.acquire(blocking=False):
        try:
            yield
        finally:
            GPU_LOCK.release()
        return

    started = time.monotonic()
    span = get_tracer(__name__).start_span(
        "gpu.wait", attributes={"gpu.lock": name, **attributes}
    )
    try:
        GPU_LOCK.acquire()
    finally:
        span.set_attribute("gpu.wait_s", round(time.monotonic() - started, 3))
        span.end()
    try:
        yield
    finally:
        GPU_LOCK.release()


def gpu_busy() -> bool:
    """当前是否有模型加载或推理在执行（供排队任务提示用，避免看起来像卡死）。"""
    return GPU_LOCK.is_busy()


def gpu_idle_seconds() -> float:
    """距最近一次 GPU 操作过去了多少秒（空闲回收判断用）。"""
    return GPU_LOCK.idle_seconds()


def free_cuda_cache() -> None:
    """回收 Python 侧引用后清空 CUDA 缓存（torch 不可用或上下文已坏时静默跳过）。"""
    gc.collect()
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.synchronize()
            torch.cuda.empty_cache()
    except Exception:
        pass
