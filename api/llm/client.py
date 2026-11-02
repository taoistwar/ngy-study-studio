"""
OpenAI-compatible chat completion client.
Uses provider base_url + /chat/completions and Bearer api_key.

限流口径：RPM 配在提供方上（provider + base_url），同一提供方下的所有模型共享配额；
模型对象里的 rpm 字段已废弃，不再读取。

重试口径：限流(429)、网关/服务端故障(5xx)、超时与连接失败会自动重试（指数退避，
优先采用服务端 Retry-After）；参数/鉴权类 4xx 直接失败，重试没有意义。
每次重试仍先过一次 RPM 限流，不会绕过提供方配额。
"""

import logging
import random
import time
from typing import Any, Callable, Dict, List, Optional

import httpx

from api.llm.rate_limit import acquire as acquire_rate_limit
from api.telemetry import get_tracer

logger = logging.getLogger(__name__)

# 临时的服务端问题，重试有意义；400/401/403/404 等重试只会白等
RETRYABLE_STATUS = frozenset({408, 425, 429, 500, 502, 503, 504})
DEFAULT_MAX_ATTEMPTS = 4
BASE_BACKOFF_SECONDS = 1.5
MAX_BACKOFF_SECONDS = 30.0
# 服务端给的 Retry-After 可能比本地退避上限更长，单独放宽
MAX_RETRY_AFTER_SECONDS = 60.0
CANCEL_POLL_SECONDS = 1.0


class _RetryableCallError(Exception):
    """本次调用可以重试：限流、网关错误、超时或连接失败。"""

    def __init__(
        self,
        message: str,
        retry_after: Optional[float] = None,
        status: Optional[int] = None,
    ):
        super().__init__(message)
        self.retry_after = retry_after
        self.status = status


class RateLimitedError(RuntimeError):
    """重试用尽仍是 429：调用方可以歇久一点再整批重试，不必当成致命错误。"""


def provider_rpm(provider: Any) -> int:
    """读取提供方上配置的 RPM；未配置或非法时返回 0（表示不限）。"""
    try:
        return max(int(getattr(provider, "rpm", 0) or 0), 0)
    except (TypeError, ValueError):
        return 0


def rate_limit_key(provider: Any) -> str:
    """限流口径：同一提供方的同一个 base_url 共享每分钟请求配额。

    base_url 参与 key，是为了让「改过地址的提供方」和旧配额隔离开，避免新旧端点
    共享窗口；同一 provider 下的模型则共用一份配额（模型多不代表配额多）。
    """
    provider_id = getattr(provider, "id", "") or ""
    base_url = (getattr(provider, "base_url", "") or "").strip().rstrip("/")
    return f"{provider_id}:{base_url}"


def _parse_retry_after(response: Optional[httpx.Response]) -> Optional[float]:
    """解析 Retry-After（秒）；HTTP-date 形式忽略，回落本地退避。"""
    if response is None:
        return None
    raw = (response.headers.get("retry-after") or "").strip()
    if not raw:
        return None
    try:
        return min(max(float(raw), 0.0), MAX_RETRY_AFTER_SECONDS)
    except ValueError:
        return None


def _retry_delay(attempt: int, retry_after: Optional[float] = None) -> float:
    """第 attempt 次失败后的等待秒数：服务端指定优先，否则指数退避加抖动。"""
    if retry_after is not None:
        return retry_after
    base = min(BASE_BACKOFF_SECONDS * (2 ** max(attempt - 1, 0)), MAX_BACKOFF_SECONDS)
    return base + random.uniform(0.0, 0.5)


def _sleep_with_cancel(seconds: float, cancel_check: Optional[Callable[[], None]]) -> None:
    """重试等待期间轮询取消信号，让离线任务能及时停下。"""
    deadline = time.monotonic() + max(seconds, 0.0)
    while True:
        if callable(cancel_check):
            cancel_check()
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return
        time.sleep(min(remaining, CANCEL_POLL_SECONDS))


def _post_once(
    url: str,
    body: Dict[str, Any],
    headers: Dict[str, str],
    timeout: float,
) -> str:
    """发一次请求并解析文本；可重试的失败统一抛 _RetryableCallError。"""
    try:
        with httpx.Client(timeout=timeout) as client:
            resp = client.post(url, json=body, headers=headers)
    except (httpx.TimeoutException, httpx.TransportError) as exc:
        raise _RetryableCallError(f"{exc.__class__.__name__}: {exc}") from exc

    if resp.status_code in RETRYABLE_STATUS:
        snippet = (resp.text or "").strip().replace("\n", " ")[:200]
        message = f"{resp.status_code} {resp.reason_phrase}".strip()
        if snippet:
            message = f"{message}: {snippet}"
        raise _RetryableCallError(
            message, retry_after=_parse_retry_after(resp), status=resp.status_code
        )

    resp.raise_for_status()
    try:
        data = resp.json()
    except ValueError as exc:
        # 200 但不是 JSON，多半是网关返回了错误页，重试通常能过
        raise _RetryableCallError(f"响应不是合法 JSON：{exc}") from exc
    if not isinstance(data, dict):
        raise _RetryableCallError("响应结构异常：缺少 choices")
    choices = data.get("choices") or []
    if not choices:
        raise _RetryableCallError("响应里没有 choices")
    message = choices[0].get("message") or {}
    content = message.get("content")
    if content is None:
        raise _RetryableCallError("响应里没有 message content")
    return content.strip()


def chat_with_provider(
    provider: Any,
    model_id: str,
    messages: List[Dict[str, str]],
    *,
    max_tokens: int = 4096,
    temperature: float = 0.7,
    timeout: float = 60.0,
    max_attempts: int = DEFAULT_MAX_ATTEMPTS,
    cancel_check: Optional[Callable[[], None]] = None,
) -> str:
    """按 provider 记录调用模型，并自动套用该提供方的 RPM 限制与重试。"""
    return chat_completion(
        base_url=provider.base_url,
        api_key=provider.api_key,
        model=model_id,
        messages=messages,
        max_tokens=max_tokens,
        temperature=temperature,
        timeout=timeout,
        rpm=provider_rpm(provider),
        rpm_key=rate_limit_key(provider),
        max_attempts=max_attempts,
        cancel_check=cancel_check,
    )


def chat_completion(
    base_url: str,
    api_key: str,
    model: str,
    messages: List[Dict[str, str]],
    *,
    max_tokens: int = 4096,
    temperature: float = 0.7,
    timeout: float = 60.0,
    rpm: int = 0,
    rpm_key: str = "",
    max_attempts: int = DEFAULT_MAX_ATTEMPTS,
    cancel_check: Optional[Callable[[], None]] = None,
) -> str:
    """
    Call OpenAI-compatible chat completions API.
    Returns the assistant message content, or raises on error.

    ``rpm`` > 0 时每次尝试前都先按 ``rpm_key`` 限流，超限阻塞等待；
    可重试的错误最多尝试 ``max_attempts`` 次，等待期间会调用 ``cancel_check``。
    """
    base_url = (base_url or "").strip()
    api_key = (api_key or "").strip()
    model = (model or "").strip()
    url = f"{base_url.rstrip('/')}/chat/completions"
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    body: Dict[str, Any] = {
        "model": model,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": temperature,
    }
    attempts = max(1, int(max_attempts or 1))
    with get_tracer(__name__).start_as_current_span(
        "llm.chat",
        attributes={
            "llm.model": model,
            "llm.timeout_s": timeout,
            "llm.message_count": len(messages),
            "llm.prompt_chars": sum(len(str(m.get("content") or "")) for m in messages),
            "llm.max_attempts": attempts,
        },
    ) as span:
        last_error: Optional[_RetryableCallError] = None
        for attempt in range(1, attempts + 1):
            try:
                # 限流等待算在 span 时长内，便于从 traces.jsonl 看出排队耗时
                if rpm > 0 and rpm_key:
                    waited = acquire_rate_limit(rpm_key, rpm)
                    span.set_attribute("llm.rpm", rpm)
                    span.set_attribute("llm.rpm_wait_s", round(waited, 3))
                content = _post_once(url, body, headers, timeout)
            except _RetryableCallError as exc:
                last_error = exc
                span.set_attribute("llm.attempts", attempt)
                span.set_attribute("llm.retry_count", attempt - 1)
                if attempt >= attempts:
                    break
                delay = _retry_delay(attempt, exc.retry_after)
                logger.warning(
                    "大模型调用失败，%.1fs 后重试（第 %d/%d 次）：%s",
                    delay,
                    attempt + 1,
                    attempts,
                    exc,
                )
                span.add_event(
                    "llm.retry",
                    {
                        "attempt": attempt,
                        "delay_s": round(delay, 2),
                        "error": str(exc)[:200],
                    },
                )
                _sleep_with_cancel(delay, cancel_check)
                continue

            span.set_attribute("llm.attempts", attempt)
            span.set_attribute("llm.retry_count", attempt - 1)
            span.set_attribute("llm.response_chars", len(content))
            return content

        span.set_attribute("llm.attempts", attempts)
        span.set_attribute("llm.retry_count", max(attempts - 1, 0))
        message = f"大模型调用失败（共尝试 {attempts} 次）：{last_error}"
        if last_error is not None and last_error.status == 429:
            # 单独特化：任务层可以据此歇一会儿再整批重试
            raise RateLimitedError(message)
        raise RuntimeError(message)
