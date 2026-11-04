"""ASR (Automatic Speech Recognition) API routes.

对外保持 `api.router.asr` 这个导入路径：main.py 取 router，
其它模块取工具函数与任务入口（见下方 __all__）。
"""

from fastapi import APIRouter

from .jobs import _run_offline_job, run_realtime_recognition
from .media import (
    extract_audio_from_video,
    format_lrc_timestamp,
    format_timestamp,
    generate_lrc_file,
    generate_srt_file,
    generate_text_file,
    has_audio_stream,
)
from .models import ASRResult, RecognizeRequest
from .pipeline import _process_units
from .routes_offline import router as offline_router
from .routes_streaming import router as streaming_router

router = APIRouter(prefix="/api/asr", tags=["asr"])
router.include_router(offline_router)
router.include_router(streaming_router)

__all__ = [
    "ASRResult",
    "RecognizeRequest",
    "_process_units",
    "_run_offline_job",
    "extract_audio_from_video",
    "format_lrc_timestamp",
    "format_timestamp",
    "generate_lrc_file",
    "generate_srt_file",
    "generate_text_file",
    "has_audio_stream",
    "router",
    "run_realtime_recognition",
]
