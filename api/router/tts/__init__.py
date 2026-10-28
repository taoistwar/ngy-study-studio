"""TTS 路由：音色、单句合成、合成记录、字幕/歌词配音与音色预览。

按职责拆成子模块，本文件只负责组装 router 并重新导出任务回调，
离线任务处理器仍可用 ``from api.router.tts import _run_generate_job``。
"""

from fastapi import APIRouter

from . import dubbing, generate, preview, records, voices
from .common import _generate_one_segment, _resolve_speed, _save_tts_audio
from .dubbing import _run_dub_job
from .generate import _run_generate_job
from .preview import _run_preview_job
from .records import _run_synthesis_segment_job

router = APIRouter()
for _module in (voices, generate, records, dubbing, preview):
    router.include_router(_module.router)

__all__ = [
    "router",
    "_generate_one_segment",
    "_resolve_speed",
    "_save_tts_audio",
    "_run_dub_job",
    "_run_generate_job",
    "_run_preview_job",
    "_run_synthesis_segment_job",
]
