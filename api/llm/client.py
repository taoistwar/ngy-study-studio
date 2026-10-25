"""
OpenAI-compatible chat completion client.
Uses provider base_url + /chat/completions and Bearer api_key.
"""

import json
import logging
from typing import Any, Dict, List, Optional

import httpx

from api.llm.rate_limit import acquire as acquire_rate_limit
from api.telemetry import get_tracer

logger = logging.getLogger(__name__)


def model_rpm(provider: Any, model_id: str, models: Optional[List[dict]] = None) -> int:
    """读取模型上配置的 RPM；未配置或非法时返回 0（表示不限）。"""
    if models is None:
        try:
            models = json.loads(getattr(provider, "models_json", "") or "[]")
        except (TypeError, ValueError):
            return 0
    if not isinstance(models, list):
        return 0
    for item in models:
        if isinstance(item, dict) and item.get("id") == model_id:
            try:
                return max(int(item.get("rpm") or 0), 0)
            except (TypeError, ValueError):
                return 0
    return 0


def rate_limit_key(provider: Any, model_id: str) -> str:
    """限流口径：同一提供方账户下的同一个模型共享配额。"""
    return f"{getattr(provider, 'id', '') or ''}:{model_id}"


def chat_with_provider(
    provider: Any,
    model_id: str,
    messages: List[Dict[str, str]],
    *,
    max_tokens: int = 4096,
    temperature: float = 0.7,
    timeout: float = 60.0,
) -> str:
    """按 provider 记录调用模型，并自动套用该模型配置的 RPM 限制。"""
    return chat_completion(
        base_url=provider.base_url,
        api_key=provider.api_key,
        model=model_id,
        messages=messages,
        max_tokens=max_tokens,
        temperature=temperature,
        timeout=timeout,
        rpm=model_rpm(provider, model_id),
        rpm_key=rate_limit_key(provider, model_id),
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
