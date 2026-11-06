"""课节字幕翻译：逐批调大模型，撞限流先歇再试，并从上次的进度接着翻。

任务失败重试时，已经译好的整批句子直接跳过，不再重复消耗大模型配额。
"""

import logging
import time
from typing import Callable, List, Optional

from api.llm import translate
from api.llm.client import RateLimitedError
from api.llm.translate import plan_batches

logger = logging.getLogger(__name__)

# 译文缺失容忍度：超过这个比例就认为模型没按格式返回，宁可不产出也不写「原文副本」
MAX_EMPTY_TRANSLATION_RATIO = 0.3

# 撞限流后整条任务最多休眠重试几次、每次睡多久
LIMIT_MAX_SLEEPS = 3
LIMIT_SLEEP_SECONDS = 60.0

# 一批里空译文超过这个比例就把这批对半拆开再翻一次，兜住长批次的漏行
BATCH_EMPTY_SPLIT_RATIO = 0.2
BATCH_SPLIT_MIN_LINES = 10

# 一批最多补几次漏行；纯标点/音效行不参与补翻
FILL_MISSING_ATTEMPTS = 2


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


def translation_usable(
    translated: List[str], sources: Optional[List[str]] = None
) -> bool:
    """需要翻译的行里空译文占比不超过阈值才算有效翻译。

    ``sources`` 给原文时，纯标点/音效行的空译文是合法的，不计入空率。
    """
    if not translated:
        return False
    if sources and not any(translate.is_translatable(s) for s in sources):
        return True
    return _empty_ratio(translated, sources) <= MAX_EMPTY_TRANSLATION_RATIO


def _empty_ratio(texts: List[str], sources: Optional[List[str]] = None) -> float:
    if not texts:
        return 0.0
    if sources is None:
        return sum(1 for t in texts if not (t or "").strip()) / len(texts)
    pairs = [(s, t) for s, t in zip(sources, texts) if translate.is_translatable(s)]
    if not pairs:
        return 0.0
    return sum(1 for _, t in pairs if not (t or "").strip()) / len(pairs)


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

    一批 cue 只发一次大模型请求（见 ``plan_batches``），不是一句一次。
    ``initial`` 是上次已经翻好的句子（续跑），整批都有译文就跳过不请求大模型；
    每批翻译完调用 ``on_batch(batch_no, start, texts, total, total_batches)``，
    调用方据此报进度并把译文落盘。
    ``limit_backoff`` 负责撞限流后的休眠重试，额度用完才让任务失败。
    """
    translated = [""] * len(cues)
    for index, text in enumerate(initial or []):
        if index < len(translated) and (text or "").strip():
            translated[index] = text.strip()
    total = len(cues)
    batches = plan_batches(cues)
    total_batches = len(batches)
    for batch_no, (start, batch) in enumerate(batches, 1):
        # 翻译是逐批的 HTTP 调用，长视频会拖很久；每批前响应一次取消
        if callable(check_cancelled):
            check_cancelled()
        # 纯标点/音效行的空译文是合法的，只按需要翻译的行判断是否已译完；
        # 否则含「[Music]」的批次在每次重试时都会重新请求大模型，白白消耗配额
        if all(
            not translate.is_translatable(c.get("text") or "")
            or (translated[start + j] or "").strip()
            for j, c in enumerate(batch)
        ):
            # 这批上次已经译完，不必再花一次大模型调用
            if callable(on_batch):
                on_batch(
                    batch_no, start, translated[start : start + len(batch)], total, total_batches
                )
            continue
        # 大模型调用自带 RPM 限流 + 失败重试，重试等待期间也响应取消
        out = _translate_batch(
            provider,
            model_id,
            lang_code,
            [c["text"] for c in batch],
            check_cancelled,
            limit_backoff,
            indexes=[start + j + 1 for j in range(len(batch))],
        )
        for j in range(len(batch)):
            candidate = (out[j] if j < len(out) else "").strip()
            # 本次模型没翻出来的句子保留上次已译好的结果，不让一次格式异常抹掉旧译文
            if candidate:
                translated[start + j] = candidate
        _fill_missing_lines(
            provider,
            model_id,
            lang_code,
            batch,
            translated,
            start,
            check_cancelled,
            limit_backoff,
        )
        if callable(on_batch):
            on_batch(
                batch_no, start, translated[start : start + len(batch)], total, total_batches
            )
    return translated


def _fill_missing_lines(
    provider,
    model_id: str,
    lang_code: str,
    batch: List[dict],
    translated: List[str],
    start: int,
    check_cancelled,
    limit_backoff: Optional[RateLimitBackoff],
) -> None:
    """把没翻出来的句子按原批编号单独补请求，最多两次。

    整批全空也补（不再把它留给拆批逻辑）；纯标点/音效行不算漏译。沿用原批
    全局编号，模型按原编号回答时不会被判越界。
    """
    sources = [c.get("text") or "" for c in batch]
    for _attempt in range(FILL_MISSING_ATTEMPTS):
        missing = [
            j
            for j, src in enumerate(sources)
            if translate.is_translatable(src) and not (translated[start + j] or "").strip()
        ]
        if not missing:
            return
        out = _translate_batch(
            provider,
            model_id,
            lang_code,
            [sources[j] for j in missing],
            check_cancelled,
            limit_backoff,
            allow_split=False,
            indexes=[start + j + 1 for j in missing],
        )
        improved = False
        for j, text in zip(missing, out):
            if (text or "").strip():
                translated[start + j] = text.strip()
                improved = True
        if not improved:
            return


def _translate_batch(
    provider,
    model_id: str,
    lang_code: str,
    texts: List[str],
    check_cancelled,
    limit_backoff: Optional[RateLimitBackoff],
    allow_split: bool = True,
    indexes: Optional[List[int]] = None,
) -> List[str]:
    """翻一批；撞 429 就按任务额度休眠重试，额度用完抛出原异常。"""
    out = _request_batch(
        provider, model_id, lang_code, texts, check_cancelled, limit_backoff, indexes
    )
    if (
        allow_split
        and len(texts) >= BATCH_SPLIT_MIN_LINES
        and _empty_ratio(out, texts) > BATCH_EMPTY_SPLIT_RATIO
    ):
        # 长批次里模型漏了几行：对半拆开各翻一次，逐行取更优结果
        middle = len(texts) // 2
        half_indexes = indexes or [i + 1 for i in range(len(texts))]
        left = _translate_batch(
            provider, model_id, lang_code, texts[:middle], check_cancelled, limit_backoff,
            False, half_indexes[:middle],
        )
        right = _translate_batch(
            provider, model_id, lang_code, texts[middle:], check_cancelled, limit_backoff,
            False, half_indexes[middle:],
        )
        merged = list(out) + [""] * (len(texts) - len(out))
        merged = merged[: len(texts)]
        for offset, half in ((0, left), (middle, right)):
            for i, value in enumerate(half):
                if (value or "").strip() and offset + i < len(merged):
                    merged[offset + i] = value
        # 逐行合并不会比原批更差；不再因为「整体空率没下降」丢掉已补回的行
        if _empty_ratio(merged, texts) <= _empty_ratio(out, texts):
            return merged
    return out


def _request_batch(
    provider,
    model_id: str,
    lang_code: str,
    texts: List[str],
    check_cancelled,
    limit_backoff: Optional[RateLimitBackoff],
    indexes: Optional[List[int]] = None,
) -> List[str]:
    """真正发一次请求；限流时按任务额度休眠后重试同一批。"""
    while True:
        try:
            return translate.translate_lines(
                provider,
                model_id,
                lang_code,
                texts,
                cancel_check=check_cancelled,
                indexes=indexes,
            )
        except Exception as exc:
            if limit_backoff is None or not is_rate_limited(exc):
                raise
            # 次数用完时 sleep_or_raise 会把这次异常原样抛出，任务失败；
            # 之后人工重试会按已落盘的译文续跑，不重复消耗配额
            limit_backoff.sleep_or_raise(exc)
