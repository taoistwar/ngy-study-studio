"""
OpenAI-compatible chat completion client.
Uses provider base_url + /chat/completions and Bearer api_key.

限流口径：RPM 配在提供方上（provider + base_url），同一提供方下的所有模型共享配额；
模型对象里的 rpm 字段已废弃，不再读取。
"""

import logging
from typing import Any, Dict, List

import httpx

from api.llm.rate_limit import acquire as acquire_rate_limit
from api.telemetry import get_tracer

logger = logging.getLogger(__name__)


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


def chat_with_provider(
    provider: Any,
    model_id: str,
    messages: List[Dict[str, str]],
    *,
    max_tokens: int = 4096,
    temperature: float = 0.7,
    timeout: float = 60.0,
) -> str:
    """按 provider 记录调用模型，并自动套用该提供方的 RPM 限制。"""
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
) -> str:
    """
    Call OpenAI-compatible chat completions API.
    Returns the assistant message content, or raises on error.
    ``rpm`` > 0 时先按 ``rpm_key`` 做每分钟请求数限制，超限阻塞等待。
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
    with get_tracer(__name__).start_as_current_span(
        "llm.chat",
        attributes={
            "llm.model": model,
            "llm.timeout_s": timeout,
            "llm.message_count": len(messages),
            "llm.prompt_chars": sum(len(str(m.get("content") or "")) for m in messages),
        },
    ) as span:
        # 限流等待算在 span 时长内，便于从 traces.jsonl 看出排队耗时
        if rpm > 0 and rpm_key:
            waited = acquire_rate_limit(rpm_key, rpm)
            span.set_attribute("llm.rpm", rpm)
            span.set_attribute("llm.rpm_wait_s", round(waited, 3))
        with httpx.Client(timeout=timeout) as client:
            resp = client.post(url, json=body, headers=headers)
            resp.raise_for_status()
            data = resp.json()
        choices = data.get("choices") or []
        if not choices:
            raise ValueError("No choices in chat completion response")
        message = choices[0].get("message") or {}
        content = message.get("content")
        if content is None:
            raise ValueError("No content in chat completion message")
        span.set_attribute("llm.response_chars", len(content))
        return content.strip()
