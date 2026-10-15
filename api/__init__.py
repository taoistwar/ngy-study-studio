"""
API routes for the ASR application.
"""

from .router import asr_router, files_router, help_router, history_router, merge_router

__all__ = ["files_router", "asr_router", "history_router", "help_router", "merge_router"]
