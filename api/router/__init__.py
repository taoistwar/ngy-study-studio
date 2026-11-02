"""
API Router modules.
"""

from .asr import router as asr_router
from .auth import router as auth_router
from .convert_projects import router as convert_projects_router
from .courses import router as courses_router
from .files import router as files_router
from .help import router as help_router
from .history import router as history_router
from .interpretation import router as interpretation_router
from .languages import router as languages_router
from .lesson_versions import router as lesson_versions_router
from .llm import router as llm_router
from .merge import router as merge_router
from .offline_tasks import router as offline_tasks_router
from .prompts import router as prompts_router
from .settings import router as settings_router
from .tts import router as tts_router
from .users import router as users_router

__all__ = [
    "asr_router",
    "auth_router",
    "convert_projects_router",
    "courses_router",
    "files_router",
    "help_router",
    "history_router",
    "interpretation_router",
    "languages_router",
    "lesson_versions_router",
    "llm_router",
    "merge_router",
    "offline_tasks_router",
    "prompts_router",
    "settings_router",
    "tts_router",
    "users_router",
]
