"""
OpenAI-compatible chat completion client.
Uses provider base_url + /chat/completions and Bearer api_key.
"""

from typing import Any, Dict, List, Optional

import httpx


def chat_completion(
    base_url: str,
    api_key: str,
    model: str,
    messages: List[Dict[str, str]],
    *,
    max_tokens: int = 4096,
    temperature: float = 0.7,
    timeout: float = 60.0,
) -> str:
    """
    Call OpenAI-compatible chat completions API.
    Returns the assistant message content, or raises on error.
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
    return content.strip()
