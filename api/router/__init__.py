"""
API Router modules.
"""

from .asr import router as asr_router
from .about import router as about_router
from .courses import router as courses_router
from .files import router as files_router
from .help import router as help_router
from .history import router as history_router
from .interpretation import router as interpretation_router
from .llm import router as llm_router
from .merge import router as merge_router
from .offline_tasks import router as offline_tasks_router
from .tts import router as tts_router

__all__ = [
    "about_router",
    "asr_router",
    "courses_router",
    "files_router",
    "help_router",
    "history_router",
    "interpretation_router",
    "llm_router",
    "merge_router",
    "offline_tasks_router",
    "tts_router",
]
