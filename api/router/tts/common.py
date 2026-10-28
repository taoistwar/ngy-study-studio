"""TTS 路由共享逻辑：语速校验、GPU 排队、保存音频、单段合成。"""

import logging
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Optional

from fastapi import HTTPException

from api.telemetry import get_tracer
from api.tts.model import (
    SPEED_MAX,
    SPEED_MIN,
    generate_speech,
    generate_speech_clone,
    generate_speech_design,
    inference_busy,
)

logger = logging.getLogger(__name__)


def _resolve_speed(speed: Optional[float]) -> float:
    """校验并归一化语速倍率（模型无原生语速参数，由 ffmpeg 后处理实现）。"""
    value = 1.0 if speed is None else speed
    if not SPEED_MIN <= value <= SPEED_MAX:
        raise HTTPException(
            status_code=400,
            detail=f"语速需在 {SPEED_MIN}~{SPEED_MAX} 之间（1.0 为原始速度）",
        )
    return value


# 单句合成 / 配音同样可能耗时十几分钟以上（长文本或整篇字幕），
# 因此统一交给离线任务队列，前端轮询进度，避免单个请求被 10 分钟超时误判为失败。
def _wait_for_gpu(state: dict, interval: float = 2.0) -> None:
    """GPU 被其他合成任务占用时，先把「排队中」透出给前端，避免看起来像卡死。"""
    if not inference_busy():
        return
    waited = 0
    with get_tracer(__name__).start_as_current_span(
        "gpu.wait", attributes={"gpu.lock": "tts.synthesize"}
    ) as span:
        while inference_busy():
            if hasattr(state, "check_cancelled"):
                state.check_cancelled()
            state["message"] = f"排队等待其他合成任务…（已等待 {waited} 秒）"
            time.sleep(interval)
            waited += int(interval)
        span.set_attribute("gpu.wait_s", waited)


def _save_tts_audio(
    db,
    wav_bytes: bytes,
    original_filename: str,
    *,
    file_category: str,
    folder_id: Optional[str] = None,
    ref_id: Optional[str] = None,
    metadata: Optional[dict] = None,
) -> dict:
    """把合成结果落盘并登记到文件库，返回给前端的文件信息。"""
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        f.write(wav_bytes)
        temp_path = f.name
    try:
        new_file = db.add_file(
            source_path=temp_path,
            original_filename=original_filename,
            file_type="audio",
            file_category=file_category,
            ref_id=ref_id,
            folder_id=folder_id,
            metadata=metadata or {},
        )
        return {
            "id": new_file.id,
            "original_filename": new_file.original_filename,
            "file_size": new_file.file_size,
            "duration": new_file.duration,
            "file_type": new_file.file_type,
            "file_path": new_file.file_path,
            "created_at": new_file.created_at,
            "file_category": new_file.file_category,
            "ref_id": new_file.ref_id,
        }
    finally:
        Path(temp_path).unlink(missing_ok=True)


def _generate_one_segment(
    db,
    voice,
    text: str,
    language: str,
    speed: float = 1.0,
    on_progress: Optional[Callable[[int, int], None]] = None,
):
    """
    Generate TTS for one segment; same voice dispatch as tts_generate. Returns (wav_bytes, sample_rate).

    文本超过 TTS_CHUNK_MAX_CHARS（~100 字）时由模型层自动分段合成再拼接，
    on_progress(已合成段数, 总段数) 用于把段进度报给任务轮询。
    """
    if voice.type == "builtin":
        return generate_speech(
            text=text, speaker=voice.id, language=language, speed=speed, on_progress=on_progress
        )
    if voice.type == "designed":
        instruct = getattr(voice, "instruct", None) or ""
        return generate_speech_design(
            text=text, language=language, instruct=instruct, speed=speed, on_progress=on_progress
        )
    ref_file = db.get_file(voice.ref_audio_file_id)
    if not ref_file:
        raise HTTPException(status_code=500, detail="参考音频文件不存在")
    ref_path = db.get_full_file_path(ref_file.file_path)
    if not ref_path.exists():
        raise HTTPException(status_code=500, detail="参考音频文件丢失")
    return generate_speech_clone(
        text=text,
        language=language,
        ref_audio_path=str(ref_path),
        ref_text=voice.ref_text or "",
        speed=speed,
        on_progress=on_progress,
    )


def _is_synth_segment(record) -> bool:
    """是否为分段合成流程落库的片段音频（可以挂到整段音频下面）。

    片段被挂过一次后 file_category 会变成 'child'，但 metadata 里的 tts_segment_index
    会保留，所以重复合成时仍能认出它还是片段。
    """
    if record.file_category == "tts_segment":
        return True
    metadata = record.metadata or {}
    return metadata.get("tts_segment_index") is not None


def _task_elapsed(task: dict) -> float:
    started = task.get("started_at") or task.get("created_at")
    finished = task.get("finished_at") or datetime.now(timezone.utc).isoformat()
    try:
        return max(
            (
                datetime.fromisoformat(finished.replace("Z", "+00:00"))
                - datetime.fromisoformat(started.replace("Z", "+00:00"))
            ).total_seconds(),
            0.0,
        )
    except (TypeError, ValueError):
        return 0.0
