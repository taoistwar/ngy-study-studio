"""课节字幕翻译：逐批调大模型，撞限流先歇再试，并从上次的进度接着翻。

任务失败重试时，已经译好的整批句子直接跳过，不再重复消耗大模型配额。
"""

import logging
import time
from typing import Callable, List, Optional

from api.llm import translate
from api.llm.client import RateLimitedError

logger = logging.getLogger(__name__)

# 译文缺失容忍度：超过这个比例就认为模型没按格式返回，宁可不产出也不写「原文副本」
MAX_EMPTY_TRANSLATION_RATIO = 0.3

# 撞限流后整条任务最多休眠重试几次、每次睡多久
LIMIT_MAX_SLEEPS = 3
LIMIT_SLEEP_SECONDS = 60.0


def is_rate_limited(exc: Exception) -> bool:
    """判断异常是不是限流（429）；网关回普通 RuntimeError 时也能认出来。"""
    if isinstance(exc, RateLimitedError):
        return True
    text = str(exc).lower()
    return "429" in text or "too many requests" in text


class RateLimitBackoff:
    """任务级限流退避：整条任务最多休眠 N 次，次数用完就把异常抛出去。

    次数按任务统计（多个媒体共用一份额度），人工重试产生的新任务会重新拿到
    N 次机会；休眠期间每秒响应一次取消。
    """

    def __init__(
        self,
        max_sleeps: int = LIMIT_MAX_SLEEPS,
        sleep_seconds: float = LIMIT_SLEEP_SECONDS,
        on_wait: Optional[Callable[[int, int, float], None]] = None,
        check_cancelled: Optional[Callable[[], None]] = None,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
    ):
        self.max_sleeps = max(max_sleeps, 0)
        self.sleep_seconds = max(sleep_seconds, 0.0)
        self.on_wait = on_wait
        self.check_cancelled = check_cancelled
        self._sleep = sleep
        self._clock = clock
        self.used = 0

    def sleep_or_raise(self, exc: Exception) -> None:
        """歇一会儿等配额恢复；可歇次数用完了就把这次异常抛出去。"""
        if self.used >= self.max_sleeps:
            raise exc
        self.used += 1
        logger.warning(
            "大模型限流，休眠 %.0fs 后重试（第 %d/%d 次）",
            self.sleep_seconds,
            self.used,
            self.max_sleeps,
        )
        if callable(self.on_wait):
            self.on_wait(self.used, self.max_sleeps, self.sleep_seconds)
        self._wait()

    def _wait(self) -> None:
        deadline = self._clock() + self.sleep_seconds
        while True:
            if callable(self.check_cancelled):
                self.check_cancelled()
            remaining = deadline - self._clock()
            if remaining <= 0:
                return
            self._sleep(min(remaining, 1.0))


def translation_usable(translated: List[str]) -> bool:
    """空译文占比不超过阈值才算有效翻译。"""
    if not translated:
        return False
    empty = sum(1 for t in translated if not (t or "").strip())
    return empty <= len(translated) * MAX_EMPTY_TRANSLATION_RATIO


def translate_cues(
    provider,
    model_id: str,
    lang_code: str,
    cues: List[dict],
    on_batch=None,
    check_cancelled=None,
    initial: Optional[List[str]] = None,
    limit_backoff: Optional[RateLimitBackoff] = None,
) -> List[str]:
    """逐批翻译 cue 文本，返回与 cues 等长的译文列表。

    ``initial`` 是上次已经翻好的句子（续跑），整批都有译文就跳过不请求大模型；
    每批翻译完调用 ``on_batch(start, texts, total)``，调用方据此把进度落盘。
    ``limit_backoff`` 负责撞限流后的休眠重试，额度用完才让任务失败。
    """
    batch_size = translate.TRANSLATE_BATCH_SIZE
    translated = [""] * len(cues)
    for index, text in enumerate(initial or []):
        if index < len(translated) and (text or "").strip():
            translated[index] = text.strip()
    total = len(cues)
    for i in range(0, total, batch_size):
        # 翻译是逐批的 HTTP 调用，长视频会拖很久；每批前响应一次取消
        if callable(check_cancelled):
            check_cancelled()
        batch = cues[i : i + batch_size]
        if all(translated[i + j].strip() for j in range(len(batch))):
            # 这批上次已经译完，不必再花一次大模型调用
            if callable(on_batch):
                on_batch(i, translated[i : i + len(batch)], total)
            continue
        # 大模型调用自带 RPM 限流 + 失败重试，重试等待期间也响应取消
        out = _translate_batch(
            provider,
            model_id,
            lang_code,
            [c["text"] for c in batch],
            check_cancelled,
            limit_backoff,
        )
        for j in range(len(batch)):
            translated[i + j] = (out[j] if j < len(out) else "").strip()
        if callable(on_batch):
            on_batch(i, translated[i : i + len(batch)], total)
    return translated


def _translate_batch(
    provider,
    model_id: str,
    lang_code: str,
    texts: List[str],
    check_cancelled,
    limit_backoff: Optional[RateLimitBackoff],
) -> List[str]:
    """翻一批；撞 429 就按任务额度休眠重试，额度用完抛出原异常。"""
    while True:
        try:
            return translate.translate_lines(
                provider,
                model_id,
                lang_code,
                texts,
                cancel_check=check_cancelled,
            )
        except Exception as exc:
            if limit_backoff is None or not is_rate_limited(exc):
                raise
            # 次数用完时 sleep_or_raise 会把这次异常原样抛出，任务失败；
            # 之后人工重试会按已落盘的译文续跑，不重复消耗配额
            limit_backoff.sleep_or_raise(exc)
