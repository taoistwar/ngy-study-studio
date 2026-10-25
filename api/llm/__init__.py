"""LLM module: OpenAI-compatible chat client."""

from .client import chat_completion, chat_with_provider

__all__ = ["chat_completion", "chat_with_provider"]
