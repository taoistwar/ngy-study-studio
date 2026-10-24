"""
ASR (Automatic Speech Recognition) API routes.
"""

import asyncio
import json
import logging
import re
import shutil
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import List, Optional, Tuple

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.websockets import WebSocket, WebSocketDisconnect
from opentelemetry import context as otel_context
from opentelemetry import trace
from pydantic import BaseModel

from api.asr import ASRModel
from api.db.file_manager import (
    FILES_DIR,
    MAX_AUDIO_SEGMENT_DURATION,
    DatabaseManager,
    FileRecord,
    get_db,
    merge_asr_results,
    split_long_audio,
)
from api.gpu import gpu_guard
from api.languages import normalize_code
from api.offline_task_manager import TaskCancelled, enqueue_task
from api.telemetry import get_tracer, record_exception

router = APIRouter(prefix="/api/asr", tags=["asr"])

logger = logging.getLogger(__name__)


def has_audio_stream(video_path: str) -> bool:
    """Check if video file has audio stream using ffprobe.

    Args:
        video_path: Path to video file

    Returns:
        True if video has audio stream, False otherwise
    """
    try:
        cmd = [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "a",
            "-show_entries",
            "stream=codec_type",
            "-of",
            "json",
            video_path,
        ]
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=10)
        if result.returncode == 0:
            data = json.loads(result.stdout)
            streams = data.get("streams", [])
            return len(streams) > 0
    except Exception:
        logger.exception(f"Failed to check audio stream for {video_path}")
    return False


def extract_audio_from_video(video_path: str, output_audio_path: str) -> Tuple[bool, str]:
    """Extract audio from video file using ffmpeg.

    Args:
        video_path: Path to video file
        output_audio_path: Path for output audio file

    Returns:
        Tuple of (success, error_message)
    """
    try:
        cmd = [
            "ffmpeg",
            "-y",
            "-i",
            video_path,
            "-vn",  # No video
            # 按时间戳补齐空洞（aresample=async 会用静音填 PTS 间隙）。
            # 有些录制/转码出来的视频音轨时间戳中间是断的（画面卡住、音频缺一段，例如中途停 11 秒），
            # ffmpeg 默认会把空洞丢掉、让后面的声音整体前移；这样识别出的时间轴就和播放器里的
            # 进度差了那几秒，点字幕会跳到错误的音频位置。补齐后音频时长 = 视频时间轴。
            "-af",
            "aresample=async=1:min_hard_comp=0.001:first_pts=0",
            "-acodec",
            "pcm_s16le",  # PCM 16-bit little-endian
            "-ar",
            "16000",  # 16kHz sample rate
            "-ac",
            "1",  # Mono
            output_audio_path,
        ]
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
        if result.returncode == 0:
            return True, ""
        else:
            return False, f"ffmpeg error: {result.stderr}"
    except subprocess.TimeoutExpired:
        return False, "音频提取超时"
    except Exception as e:
        return False, f"音频提取失败: {str(e)}"


def format_timestamp(seconds: float) -> str:
    """Convert seconds to SRT timestamp format (HH:MM:SS,mmm)."""
    hours = int(seconds // 3600)
    minutes = int((seconds % 3600) // 60)
    secs = int(seconds % 60)
    millis = int((seconds % 1) * 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{millis:03d}"


def format_lrc_timestamp(seconds: float) -> str:
    """Convert seconds to LRC timestamp format (mm:ss.xx)."""
    minutes = int(seconds // 60)
    secs = seconds % 60
    return f"{minutes:02d}:{secs:05.2f}"


def generate_srt_file(segments: List[dict], output_path: Path) -> None:
    """Generate SRT subtitle file from segments with timestamps."""
    with open(output_path, "w", encoding="utf-8") as f:
        for idx, seg in enumerate(segments, 1):
            start_time = format_timestamp(seg["start"])
            end_time = format_timestamp(seg["end"])
            text = seg["text"].strip()

            f.write(f"{idx}\n")
            f.write(f"{start_time} --> {end_time}\n")
            f.write(f"{text}\n\n")


def generate_lrc_file(segments: List[dict], output_path: Path) -> None:
    """Generate LRC lyrics file from segments with timestamps."""
    with open(output_path, "w", encoding="utf-8") as f:
        for seg in segments:
            start_time = format_lrc_timestamp(seg["start"])
            text = seg["text"].strip()
            f.write(f"[{start_time}]{text}\n")


def generate_text_file(text: str, output_path: Path) -> None:
    """Write recognized text to a plain .txt file."""
    with open(output_path, "w", encoding="utf-8") as f:
        f.write(text.strip() + "\n")


# Minimum ratio of segment text length to full text length to consider segments complete
_SEGMENTS_COVERAGE_RATIO = 0.8


def _normalize_text_for_coverage(text: str) -> str:
    """Normalize text for coverage comparison: single spaces, strip."""
    return " ".join(text.split()).strip().lower()


def _segments_coverage_ok(segments: List[dict], full_text: str) -> bool:
    """Return True if segments cover at least _SEGMENTS_COVERAGE_RATIO of full text."""
    if not full_text or not segments:
        return bool(segments)
    combined = " ".join(s.get("text", "") for s in segments)
    full_n = len(_normalize_text_for_coverage(full_text))
    seg_n = len(_normalize_text_for_coverage(combined))
    if full_n == 0:
        return True
    return seg_n >= _SEGMENTS_COVERAGE_RATIO * full_n


def _segments_from_full_text(full_text: str, total_duration: float) -> List[dict]:
    """Build segments from full text by splitting on sentence boundaries and assigning proportional timestamps."""
    full_text = full_text.strip()
    if not full_text:
        return []
    duration = max(float(total_duration), 0.01)
    # Split on sentence boundaries: . ? ! followed by space or end of string
    raw = re.split(r"(?<=[.!?])\s+", full_text)
    sentences = [s.strip() for s in raw if s.strip()]
    if not sentences:
        return [{"text": full_text, "start": 0.0, "end": duration}]
    total_chars = sum(len(s) for s in sentences)
    if total_chars <= 0:
        return [{"text": full_text, "start": 0.0, "end": duration}]
    segments = []
    offset = 0.0
    for sent in sentences:
        start = (offset / total_chars) * duration
        end = ((offset + len(sent)) / total_chars) * duration
        segments.append({"text": sent, "start": start, "end": end})
        offset += len(sent)
    return segments


def _squash_text_for_compare(s: str) -> str:
    return "".join(s.replace("\n", " ").split()).lower()


def _patch_segments_missing_text_suffix(
    segments: List[dict],
    full_text: str,
    timeline_end: float,
) -> List[dict]:
    """If full_text ends with content not present in segments, merge that tail into the last cue."""
    if not segments or not (full_text or "").strip():
        return segments
    fp = _squash_text_for_compare(full_text)
    cp = _squash_text_for_compare("".join(s.get("text", "") for s in segments))
    if not fp.startswith(cp) or len(fp) <= len(cp):
        return segments
    miss = fp[len(cp) :]
    extra = ""
    for j in range(len(full_text), -1, -1):
        if _squash_text_for_compare(full_text[j:]) == miss:
            extra = full_text[j:].strip()
            break
    if not extra:
        return segments
    last = segments[-1]
    cur = last.get("text", "") or ""
    if _squash_text_for_compare(cur).endswith(_squash_text_for_compare(extra)):
        return segments
    last["text"] = (cur + extra).strip()
    last["end"] = max(float(last.get("end", 0)), float(timeline_end))
    return segments


class RecognizeRequest(BaseModel):
    model_name: str = "Qwen3-ASR-1.7B"
    max_split_duration: int | None = None
    generate_lyrics: bool = False
    generate_subtitle: bool = False
    generate_text: bool = False
    priority: int = 0


class ASRResult(BaseModel):
    id: str
    file_id: str
    text: str
    model_name: str
    language: str | None
    source_type: str
    created_at: str


# ============== 离线识别：后台任务 ==============

# 识别是分钟级的活：模型加载（含强制对齐，实测约 1 分钟）+ 逐段推理，长音频还会更久。
# 挂在单个 HTTP 请求上，前端 10 分钟就超时并误报「识别失败」，而后端其实还在跑。
# 因此 POST 只登记离线任务并立即返回，前端用 GET /asr/tasks/{task_id} 轮询进度。


def _friendly_error(exc: Exception) -> str:
    """把底层异常翻成用户能据此行动的说法。"""
    text = str(exc)
    if "out of memory" in text.lower():
        return "显存不足（CUDA out of memory）：等待其它合成/识别任务结束后重试；仍失败请重启后端服务"
    return text


def _extract_video_audio(db: DatabaseManager, file: FileRecord) -> FileRecord:
    """把视频里的音轨抽成 wav 并登记为「提取」文件，返回该文件记录。"""
    full_file_path = db.get_full_file_path(file.file_path)

    if not has_audio_stream(str(full_file_path)):
        raise HTTPException(status_code=400, detail="视频文件没有音频轨道，无法识别")

    temp_dir = Path(tempfile.gettempdir())
    temp_audio_path = str(temp_dir / f"{file.id}_extracted_audio.wav")

    with get_tracer(__name__).start_as_current_span(
        "asr.extract_audio",
        attributes={
            "asr.file_id": file.id,
            "media.filename": file.original_filename,
            "media.duration_s": float(file.duration or 0),
        },
    ) as span:
        success, error_msg = extract_audio_from_video(str(full_file_path), temp_audio_path)
        span.set_attribute("asr.extract_audio.ok", success)
    if not success:
        logger.error(f"Failed to extract audio from video {file.id}: {error_msg}")
        raise HTTPException(status_code=500, detail=f"音频提取失败: {error_msg}")

    logger.info(f"Successfully extracted audio from video {file.id} to {temp_audio_path}")

    extracted_audio_file = db.add_file(
        source_path=temp_audio_path,
        original_filename=f"{Path(file.original_filename).stem}_extracted_audio.wav",
        file_type="audio",
        file_category="extract",
        ref_id=file.id,
        folder_id=file.folder_id,  # 派生文件跟随源文件所在目录（课程目录）
    )
    logger.info(f"Added extracted audio file to database: {extracted_audio_file.id}")

    try:
        Path(temp_audio_path).unlink(missing_ok=True)
    except Exception as e:
        logger.warning(f"Failed to clean up temp audio file: {e}")

    return extracted_audio_file


async def _start_offline_task(
    file_id: str,
    request: RecognizeRequest,
    expect_video: bool,
):
    """校验文件后把识别登记为离线任务，返回 task_id 供前端轮询。"""
    db = get_db()
    file = db.get_file(file_id)
    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")

    if expect_video and file.file_type != "video":
        raise HTTPException(status_code=400, detail="只能识别视频文件")
    if not expect_video and file.file_type not in ("audio", "video"):
        raise HTTPException(status_code=400, detail="只能识别音频或视频文件")

    task = enqueue_task(
        "asr_offline",
        f"{'视频识别' if expect_video else '离线识别'} · {file.original_filename}",
        payload={
            "file_id": file_id,
            "expect_video": expect_video,
            "model_name": request.model_name,
            "max_split_duration": request.max_split_duration,
            "generate_lyrics": request.generate_lyrics,
            "generate_subtitle": request.generate_subtitle,
            "generate_text": request.generate_text,
        },
        priority=request.priority,
    )
    return {"task_id": task["id"], "status": "pending", "total": 0}


def _run_offline_job(
    state: dict,
    file_id: str,
    request: RecognizeRequest,
    expect_video: bool,
) -> None:
    """执行整条离线识别链路；由离线任务 worker 或课节字幕任务调用。"""
    db = get_db()
    try:
        if hasattr(state, "check_cancelled"):
            state.check_cancelled()
        state["status"] = "processing"
        file = db.get_file(file_id)
        if not file:
            raise HTTPException(status_code=404, detail="文件不存在")

        extracted_audio_file = None
        if expect_video:
            state["message"] = "正在从视频中提取音频…"
            logger.info(f"Processing video file {file_id}: {file.original_filename}")
            extracted_audio_file = _extract_video_audio(db, file)
            audio_file_path = str(db.get_full_file_path(extracted_audio_file.file_path))
        else:
            audio_file_path = str(db.get_full_file_path(file.file_path))

        max_duration = request.max_split_duration or MAX_AUDIO_SEGMENT_DURATION
        state["message"] = "正在检查音频长度…"

        # 只有超长音频才拆分子文件；短音频直接用原文件识别，避免多出一个音频子文件
        units = split_long_audio(
            db,
            file_id,
            file_record=file,
            max_duration=max_duration,
            file_path_to_split=audio_file_path,
        )
        if not units:
            units = [file]
        is_split = units[0].id != file_id and len(units) > 1

        state["total"] = len(units)
        state["message"] = (
            f"音频较长，已拆分为 {len(units)} 段，开始识别…" if is_split else "开始识别…"
        )

        with get_tracer(__name__).start_as_current_span(
            "asr.transcribe",
            attributes={
                "asr.model": request.model_name,
                "asr.file_id": file_id,
                "asr.units": len(units),
                "asr.split": is_split,
                "asr.video": expect_video,
                "audio.duration_s": float(file.duration or 0),
            },
        ) as span:
            result = _process_units(
                db=db,
                parent_file_id=file_id,
                units=units,
                is_split=is_split,
                model_name=request.model_name,
                generate_lyrics=request.generate_lyrics,
                generate_subtitle=request.generate_subtitle,
                generate_text=request.generate_text,
                original_video_file=file if expect_video else None,
                extracted_audio_file=extracted_audio_file,
                state=state,
            )
            span.set_attribute("asr.segments", len(result.get("segments") or []))
            span.set_attribute("asr.warning_count", len(result.get("warnings") or []))
            span.set_attribute(
                "asr.timestamps_fallback", bool(result.get("timestamps_fallback"))
            )

        if expect_video:
            result["is_video"] = True
            result["video_filename"] = file.original_filename
            result["extracted_audio_file_id"] = (
                extracted_audio_file.id if extracted_audio_file else None
            )

        state["result"] = result
        state["done"] = state["total"]
        state["progress"] = 100.0
        state["status"] = "completed"
        state["message"] = result.get("summary") or "识别完成"
    except TaskCancelled:
        raise
    except HTTPException as e:
        logger.warning(f"ASR task for {file_id} failed: {e.detail}")
        state["status"] = "failed"
        state["error"] = e.detail
    except Exception as e:
        logger.exception(f"ASR task for {file_id} failed: {e}")
        state["status"] = "failed"
        state["error"] = _friendly_error(e)


def run_realtime_recognition(state: dict, file_id: str, model_name: str) -> None:
    """录音识别：对已上传的录音文件跑一次 ASR 并写入识别记录。"""
    db = get_db()
    try:
        state["status"] = "processing"
        state["message"] = "正在加载识别模型…"
        asr = ASRModel()
        asr.load_model(model_name)
        if hasattr(state, "check_cancelled"):
            state.check_cancelled()
        file = db.get_file(file_id)
        if not file:
            raise HTTPException(status_code=404, detail="文件不存在")
        state["message"] = "正在识别录音…"
        with get_tracer(__name__).start_as_current_span(
            "asr.transcribe",
            attributes={
                "asr.model": model_name,
                "asr.file_id": file_id,
                "audio.duration_s": float(file.duration or 0),
            },
        ) as span:
            result = asr.transcribe_file(str(db.get_full_file_path(file.file_path)))
            span.set_attribute("asr.text_chars", len(result.text or ""))

        history_id = db.add_asr_history(
            file_id=file_id,
            text=result.text,
            model_name=model_name,
            language=normalize_code(result.language),
            source_type="realtime",
        )

        state["result"] = {
            "id": history_id,
            "file_id": file_id,
            "text": result.text,
            "model_name": model_name,
            "language": result.language,
            "source_type": "realtime",
            "created_at": datetime.now().isoformat(),
        }
        state["progress"] = 100.0
        state["status"] = "completed"
        state["message"] = "识别完成"
    except TaskCancelled:
        raise
    except Exception as e:
        state["status"] = "failed"
        state["error"] = _friendly_error(e)
        raise


@router.get("/tasks/{task_id}")
async def asr_task_progress(task_id: str):
    """查询后台识别任务进度，完成后从 result 取识别结果与生成的歌词/字幕文件。"""
    task = get_db().get_offline_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    started = task.get("started_at") or task["created_at"]
    finished = task.get("finished_at") or datetime.now(timezone.utc).isoformat()
    try:
        elapsed = (
            datetime.fromisoformat(finished.replace("Z", "+00:00"))
            - datetime.fromisoformat(started.replace("Z", "+00:00"))
        ).total_seconds()
    except (TypeError, ValueError):
        elapsed = 0.0
    return {
        "task_id": task["id"],
        "status": task["status"],
        "progress": task["progress"],
        "message": task["message"],
        "total": task["total"],
        "done": task["done"],
        "elapsed": round(max(elapsed, 0.0), 1),
        "result": task.get("result"),
        "error": task.get("error"),
    }


@router.post("/offline/audio/{file_id}")
async def recognize_audio(file_id: str, request: RecognizeRequest):
    """识别已有音频文件：立即返回 task_id，进度用 GET /asr/tasks/{task_id} 轮询。"""
    return await _start_offline_task(file_id, request, expect_video=False)


@router.post("/offline/video/{file_id}")
async def recognize_video(file_id: str, request: RecognizeRequest):
    """识别已有视频文件：立即返回 task_id，进度用 GET /asr/tasks/{task_id} 轮询。"""
    return await _start_offline_task(file_id, request, expect_video=True)


@router.post("/offline/{file_id}")
async def recognize_file(file_id: str, request: RecognizeRequest):
    """Legacy endpoint preserved for compatibility.

    This route inspects the file type in the database and forwards the
    request to the appropriate audio or video handler.  It will eventually be
    deprecated once clients have migrated to the explicit
    ``/offline/audio`` and ``/offline/video`` endpoints.
    """
    db = get_db()
    file = db.get_file(file_id)
    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")

    if file.file_type == "video":
        return await _start_offline_task(file_id, request, expect_video=True)
    if file.file_type == "audio":
        return await _start_offline_task(file_id, request, expect_video=False)
    raise HTTPException(status_code=400, detail="只能识别音频或视频文件")


def _transcribe_unit(asr: ASRModel, audio_path: str, need_timestamps: bool):
    """识别单个单元，返回 (ASRResult, 是否退化为无时间戳)。

    带时间戳识别要额外加载强制对齐模型（0.6B）；它加载失败（最典型是显存不足）
    不该让整条识别白跑——退化为纯文本识别，时间轴按文本长度估算（见 _segments_from_full_text）。
    """
    try:
        return asr.transcribe_file(audio_path, return_timestamps=need_timestamps), False
    except Exception as e:
        if not need_timestamps:
            raise
        logger.warning(f"带时间戳识别失败，退化为无时间戳识别（时间轴按文本长度估算）: {e}")
        return asr.transcribe_file(audio_path, return_timestamps=False), True


def _process_units(
    db: DatabaseManager,
    parent_file_id: str,
    units: List,
    is_split: bool,
    model_name: str,
    generate_lyrics: bool = False,
    generate_subtitle: bool = False,
    generate_text: bool = False,
    original_video_file=None,
    extracted_audio_file=None,
    state: Optional[dict] = None,
):
    """识别各音频单元、合并结果，并按需生成歌词(.lrc)/字幕(.srt)文件。

    ``units`` 是待识别的音频单元：长音频被拆分时是拆分子文件；未拆分时就是文件本身
    ——这样短音频不会再平白多出一个音频子文件。识别结果与生成的文件都挂在父文件上。
    """
    asr = ASRModel()
    need_timestamps = bool(generate_lyrics or generate_subtitle)

    parent_file = db.get_file(parent_file_id)

    processed_results = []
    skipped_count = 0
    all_segments = []
    cumulative_time = 0.0
    errors: List[str] = []
    detected_language = None
    # 强制对齐（时间戳）起不来时就整体降级：整批按文本长度估算时间轴，不再每段重试
    timestamps_unavailable = False
    timestamps_enabled = need_timestamps

    # 整批识别期间持有 GPU 锁：既不与 TTS 抢显存，也避免识别到一半模型被释放、每段都要重新加载
    with gpu_guard("asr.transcribe", model=model_name):
        # 先加载模型，让「加载模型」这段耗时对用户可见
        try:
            asr.load_model(model_name, with_forced_aligner=need_timestamps)
        except Exception as e:
            if not need_timestamps:
                raise
            timestamps_unavailable = True
            timestamps_enabled = False
            logger.warning(f"强制对齐模型加载失败，本次改为无时间戳识别（时间轴按文本长度估算）: {e}")
            if state is not None:
                state["message"] = "时间戳对齐不可用，改按文本长度估算时间轴…"

        for idx, unit in enumerate(units):
            if state is not None and hasattr(state, "check_cancelled"):
                state.check_cancelled()
            logger.info(f"Processing unit {idx + 1}/{len(units)}: {unit.id}")
            if state is not None:
                state["done"] = idx
                state["progress"] = round(idx / len(units) * 100, 1)
                state["message"] = (
                    f"正在识别第 {idx + 1}/{len(units)} 段…（{unit.original_filename}）"
                )

            # 单元就是父文件本身时（未拆分）不写单元历史，最后统一写父文件的历史，避免留下两条
            save_unit_history = unit.id != parent_file_id

            # 派生的音频（拆分子文件、视频提取的音频）已有有效结果时跳过；
            # 未拆分时单元就是原文件，不跳过——用户点识别就是想重跑并生成歌词/字幕
            existing_history = (
                db.get_latest_valid_asr_history(unit.id) if save_unit_history else None
            )

            if existing_history and existing_history.get("text"):
                logger.info(f"Skipping unit {unit.id}: already has valid result")
                skipped_count += 1
                processed_results.append(
                    {
                        "file_id": unit.id,
                        "original_filename": unit.original_filename,
                        "duration": unit.duration,
                        "text": existing_history["text"],
                        "history_id": existing_history["id"],
                        "skipped": True,
                    }
                )

                # Collect segments from existing history with time offset
                if need_timestamps:
                    existing_metadata = existing_history.get("metadata", {})
                    if isinstance(existing_metadata, str):
                        try:
                            existing_metadata = json.loads(existing_metadata)
                        except Exception:
                            existing_metadata = {}
                    existing_segments = existing_metadata.get("segments", [])
                    for seg in existing_segments:
                        all_segments.append(
                            {
                                "text": seg.get("text", ""),
                                "start": seg.get("start", 0) + cumulative_time,
                                "end": seg.get("end", 0) + cumulative_time,
                            }
                        )

                cumulative_time += unit.duration or 0.0
                continue

            # Run ASR on this unit
            try:
                unit_full_path = db.get_full_file_path(unit.file_path)
                with get_tracer(__name__).start_as_current_span(
                    "asr.transcribe.unit",
                    attributes={
                        "asr.model": model_name,
                        "asr.unit_id": unit.id,
                        "asr.unit_index": idx,
                        "asr.unit_total": len(units),
                        "audio.duration_s": float(unit.duration or 0),
                        "asr.need_timestamps": timestamps_enabled,
                    },
                ) as unit_span:
                    result, timestamps_fallback = _transcribe_unit(
                        asr, str(unit_full_path), timestamps_enabled
                    )
                    unit_span.set_attribute("asr.text_chars", len(result.text or ""))
                    unit_span.set_attribute("asr.timestamps_fallback", timestamps_fallback)
                if detected_language is None:
                    detected_language = result.language
                if timestamps_fallback:
                    timestamps_unavailable = True
                    timestamps_enabled = False
                    if state is not None:
                        state["message"] = "时间戳对齐不可用，改按文本长度估算时间轴…"

                # Prepare unit metadata with segments for future retrieval
                unit_metadata = {}
                unit_segments = []

                # Collect segments with time offset
                if need_timestamps and result.segments:
                    for seg in result.segments:
                        unit_segments.append(
                            {
                                "text": seg["text"],
                                "start": seg["start"],
                                "end": seg["end"],
                            }
                        )
                        all_segments.append(
                            {
                                "text": seg["text"],
                                "start": seg["start"] + cumulative_time,
                                "end": seg["end"] + cumulative_time,
                            }
                        )

                    if unit_segments:
                        unit_metadata["segments"] = unit_segments

                history_id = None
                if save_unit_history:
                    history_id = db.add_asr_history(
                        file_id=unit.id,
                        text=result.text,
                        model_name=model_name,
                        language=normalize_code(result.language),
                        source_type="offline",
                        metadata=unit_metadata if unit_metadata else None,
                    )

                processed_results.append(
                    {
                        "file_id": unit.id,
                        "original_filename": unit.original_filename,
                        "duration": unit.duration,
                        "text": result.text,
                        "history_id": history_id,
                        "skipped": False,
                        "timestamps_fallback": timestamps_fallback,
                    }
                )

                cumulative_time += unit.duration or 0.0
                logger.info(f"Completed unit {unit.id}: text length = {len(result.text)}")

            except Exception as e:
                logger.exception(f"Failed to process unit {unit.id}")
                errors.append(f"{unit.original_filename}: {_friendly_error(e)}")
                processed_results.append(
                    {
                        "file_id": unit.id,
                        "original_filename": unit.original_filename,
                        "duration": unit.duration,
                        "text": "",
                        "error": str(e),
                    }
                )
                cumulative_time += unit.duration or 0.0

        if state is not None:
            state["done"] = len(units)
            state["message"] = "正在整理识别结果…"

    # Merge results
    if is_split:
        merged_text, results = merge_asr_results(db, units)
    else:
        merged_text = "\n".join(
            r.get("text", "") for r in processed_results if r.get("text")
        )
        results = processed_results

    if not merged_text and errors:
        # 每段都失败时以前会「假成功」（返回空文本），用户只看到一个空的识别记录
        raise HTTPException(
            status_code=500,
            detail="识别失败：" + "；".join(errors[:3]),
        )

    total_duration = cumulative_time
    segments_to_use = all_segments
    if need_timestamps:
        if not _segments_coverage_ok(all_segments, merged_text):
            logger.warning(
                "ASR segments do not cover full text, using fallback segments from full text"
            )
            segments_to_use = _segments_from_full_text(merged_text, total_duration)
        segments_to_use = _patch_segments_missing_text_suffix(
            segments_to_use, merged_text, total_duration
        )

    # 识别派生的歌词/字幕/文本跟随源文件所在目录，课程下的文件才不会散落到根目录
    derived_folder_id = parent_file.folder_id if parent_file else None

    metadata = {}
    lyrics_file_record = None
    subtitle_file_record = None
    text_file_record = None
    lyrics_filename = None
    subtitle_filename = None
    text_filename = None

    # 歌词/字幕先落在临时目录，入库时由 add_file 拷进 FILES_DIR，避免在文件目录里留下同名副本
    with tempfile.TemporaryDirectory() as temp_dir:
        if generate_lyrics and segments_to_use:
            lyrics_filename = Path(parent_file.original_filename).stem + ".lrc"
            lyrics_path = Path(temp_dir) / lyrics_filename
            generate_lrc_file(segments_to_use, lyrics_path)

            # Add lyrics file to files table
            if lyrics_path.exists():
                lyrics_file_record = db.add_file(
                    source_path=str(lyrics_path),
                    original_filename=lyrics_filename,
                    file_type="lyrics",
                    file_category="convert",
                    ref_id=parent_file_id,
                    folder_id=derived_folder_id,
                )
                metadata["lyrics_file_id"] = lyrics_file_record.id
                metadata["lyrics_file"] = lyrics_filename

        if generate_subtitle and segments_to_use:
            subtitle_filename = Path(parent_file.original_filename).stem + ".srt"
            srt_path = Path(temp_dir) / subtitle_filename
            generate_srt_file(segments_to_use, srt_path)

            # Add subtitle file to files table
            if srt_path.exists():
                subtitle_file_record = db.add_file(
                    source_path=str(srt_path),
                    original_filename=subtitle_filename,
                    file_type="subtitles",
                    file_category="convert",
                    ref_id=parent_file_id,
                    folder_id=derived_folder_id,
                )
                metadata["subtitle_file_id"] = subtitle_file_record.id
                metadata["subtitle_file"] = subtitle_filename

        if generate_text and merged_text:
            text_filename = Path(parent_file.original_filename).stem + ".txt"
            text_path = Path(temp_dir) / text_filename
            generate_text_file(merged_text, text_path)

            # Add plain text file to files table
            if text_path.exists():
                text_file_record = db.add_file(
                    source_path=str(text_path),
                    original_filename=text_filename,
                    file_type="text",
                    file_category="convert",
                    ref_id=parent_file_id,
                    folder_id=derived_folder_id,
                )
                metadata["text_file_id"] = text_file_record.id
                metadata["text_file"] = text_filename

    # Add ASR history for the parent file (extracted audio or original audio)
    source_type = "offline_split" if is_split else "offline"
    parent_history_id = db.add_asr_history(
        file_id=parent_file_id,
        text=merged_text,
        model_name=model_name,
        language=normalize_code(detected_language),
        source_type=source_type,
        metadata=metadata if metadata else None,
    )

    # If this is from a video file, also add ASR history for the original video
    video_history_id = None
    if original_video_file and extracted_audio_file:
        video_metadata = metadata.copy() if metadata else {}
        video_metadata["extracted_audio_file_id"] = extracted_audio_file.id
        video_metadata["processed_as_audio"] = True
        video_metadata["is_split"] = is_split
        video_metadata["child_count"] = len(units) if is_split else 0

        video_history_id = db.add_asr_history(
            file_id=original_video_file.id,
            text=merged_text,
            model_name=model_name,
            language=normalize_code(detected_language),
            source_type=source_type,
            metadata=video_metadata if video_metadata else None,
        )
        logger.info(f"Added ASR history for video file: {video_history_id}")

    generated_files = [f for f in (lyrics_filename, subtitle_filename, text_filename) if f]
    if merged_text:
        summary = "识别完成"
        if generated_files:
            summary += "，已生成 " + "、".join(generated_files)
        if timestamps_unavailable and generated_files:
            summary += "（时间轴按文本长度估算）"
    else:
        summary = "识别完成，但没有识别到文本内容（音频中可能没有语音），未生成歌词/字幕/文本文件"

    response_segments = (
        segments_to_use
        if need_timestamps and segments_to_use
        else all_segments
    )
    response = {
        "id": parent_history_id,
        "file_id": parent_file_id,
        "text": merged_text,
        "is_split": is_split,
        "child_count": len(units) if is_split else 0,
        "skipped_count": skipped_count,
        "unit_count": len(units),
        "segments": response_segments,
        "model_name": model_name,
        "language": detected_language,
        "source_type": source_type,
        "created_at": datetime.now().isoformat(),
        "summary": summary,
        "warnings": errors,
        "timestamps_fallback": len(units) if timestamps_unavailable else 0,
    }

    # Add video-related info if applicable
    if original_video_file:
        response["original_video_file_id"] = original_video_file.id
        response["video_history_id"] = video_history_id

    if lyrics_file_record:
        response["lyrics_file_id"] = lyrics_file_record.id
        response["lyrics_file"] = lyrics_file_record.original_filename
    if subtitle_file_record:
        response["subtitle_file_id"] = subtitle_file_record.id
        response["subtitle_file"] = subtitle_file_record.original_filename
    if text_file_record:
        response["text_file_id"] = text_file_record.id
        response["text_file"] = text_file_record.original_filename

    return response


@router.post("/realtime/upload")
async def realtime_upload(
    file: UploadFile = File(...),
    model_name: str = Form("Qwen3-ASR-1.7B"),
    priority: int = Form(0),
):
    """Upload a recording and enqueue it as an offline recognition task."""
    db = get_db()
    suffix = Path(file.filename or "recording.wav").suffix or ".wav"
    temp_path = ""
    try:
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
            shutil.copyfileobj(file.file, tmp)
            temp_path = tmp.name
        file_record = db.add_file(
            source_path=temp_path,
            original_filename=file.filename or f"recording{suffix}",
            file_type="audio",
        )
    finally:
        if temp_path:
            Path(temp_path).unlink(missing_ok=True)

    task = enqueue_task(
        "asr_realtime",
        f"录音识别 · {file_record.original_filename}",
        payload={"file_id": file_record.id, "model_name": model_name},
        priority=priority,
    )
    return {
        "task_id": task["id"],
        "status": "pending",
        "file_id": file_record.id,
        "source_type": "realtime",
    }


@router.websocket("/realtime")
async def realtime_streaming(websocket: WebSocket):
    """实时流式识别（vLLM backend，16k mono float32 PCM 分块输入）。

    协议：
      客户端 → 服务端（文本帧 JSON）:
        {"type": "start", "language": null, "chunk_size_sec": 2.0}
        {"type": "stop"}
      客户端 → 服务端（二进制帧）: 16k mono float32 PCM（任意长度分块）
      服务端 → 客户端（文本帧 JSON）:
        {"type": "loading", "message": "..."}   # 引擎首次加载中（约 2 分钟）
        {"type": "ready"}                       # 可以开始发送音频
        {"type": "partial", "text": "...", "language": "..."}
        {"type": "final", "text": "...", "duration": 12.3, "file_id": "...", "history_id": "..."}
        {"type": "error", "message": "..."}
    """
    import numpy as np

    from api.asr import streaming as streaming_asr

    await websocket.accept()
    session: Optional[streaming_asr.StreamingSession] = None
    # 一次 start→stop 算一个会话 span；不按音频帧建 span，否则记录量会失控
    session_span: Optional[trace.Span] = None
    session_token = None

    try:
        while True:
            message = await websocket.receive()
            if message.get("type") == "websocket.disconnect":
                break

            # ---------- 二进制帧：PCM 分块 ----------
            if message.get("bytes") is not None:
                if session is None:
                    await websocket.send_json({"type": "error", "message": "请先发送 start 消息"})
                    continue
                pcm = np.frombuffer(message["bytes"], dtype=np.float32)
                if pcm.size == 0:
                    continue
                text_before = session.text
                try:
                    await asyncio.to_thread(streaming_asr.sessions.feed, session, pcm)
                except Exception as e:
                    logger.error(f"流式识别解码失败: {e}")
                    await websocket.send_json({"type": "error", "message": f"识别失败: {e}"})
                    continue
                # 仅当本次解码产出新文本时才推送（每 250ms 一个 PCM 帧，避免刷屏）
                if session.text != text_before:
                    await websocket.send_json(
                        {
                            "type": "partial",
                            "text": session.text,
                            "language": session.detected_language,
                        }
                    )
                continue

            # ---------- 文本帧：控制消息 ----------
            if message.get("text") is None:
                continue
            try:
                payload = json.loads(message["text"] or "{}")
            except json.JSONDecodeError:
                await websocket.send_json({"type": "error", "message": "消息不是合法 JSON"})
                continue

            msg_type = payload.get("type")

            if msg_type == "start":
                if session is not None:
                    await websocket.send_json({"type": "error", "message": "会话已开始"})
                    continue
                if not streaming_asr.engine.is_loaded:
                    await websocket.send_json(
                        {"type": "loading", "message": "正在加载流式识别引擎（首次约 2 分钟）..."}
                    )
                try:
                    chunk_size_sec = float(payload.get("chunk_size_sec") or 2.0)
                except (TypeError, ValueError):
                    chunk_size_sec = 2.0
                chunk_size_sec = max(0.5, min(chunk_size_sec, 10.0))
                session_span = get_tracer(__name__).start_span(
                    "ws.asr.session",
                    attributes={
                        "asr.model": streaming_asr.MODEL_KEY,
                        "asr.chunk_size_sec": chunk_size_sec,
                        "asr.language": payload.get("language") or "",
                    },
                )
                session_token = otel_context.attach(
                    trace.set_span_in_context(session_span)
                )
                try:
                    session = await asyncio.to_thread(
                        streaming_asr.sessions.create,
                        payload.get("language") or None,
                        chunk_size_sec,
                    )
                    session_span.set_attribute("asr.session_id", session.session_id)
                except Exception as e:
                    session = None
                    record_exception(e)
                    session_span.end()
                    otel_context.detach(session_token)
                    session_span = None
                    session_token = None
                    logger.error(f"流式识别引擎启动失败: {e}")
                    await websocket.send_json({"type": "error", "message": f"引擎启动失败: {e}"})
                    continue
                await websocket.send_json({"type": "ready"})

            elif msg_type == "stop":
                if session is None:
                    await websocket.send_json({"type": "error", "message": "没有进行中的识别"})
                    continue
                finished = session
                session = None
                duration = len(finished.audio) / streaming_asr.SAMPLE_RATE
                try:
                    await asyncio.to_thread(streaming_asr.sessions.finish, finished)
                    file_id, history_id = await asyncio.to_thread(
                        streaming_asr.save_session_audio, finished, get_db()
                    )
                except Exception as e:
                    record_exception(e)
                    logger.error(f"流式识别收尾失败: {e}")
                    await websocket.send_json({"type": "error", "message": f"保存结果失败: {e}"})
                    continue
                finally:
                    if session_span is not None:
                        session_span.set_attribute(
                            "asr.audio.duration_s", round(duration, 2)
                        )
                        session_span.set_attribute(
                            "asr.text_chars", len(finished.text or "")
                        )
                        session_span.end()
                        if session_token is not None:
                            otel_context.detach(session_token)
                        session_span = None
                        session_token = None
                await websocket.send_json(
                    {
                        "type": "final",
                        "text": finished.text,
                        "language": finished.detected_language,
                        "duration": round(duration, 2),
                        "file_id": file_id,
                        "history_id": history_id,
                    }
                )

            else:
                await websocket.send_json({"type": "error", "message": f"未知消息类型: {msg_type}"})

    except WebSocketDisconnect:
        pass
    except Exception as e:
        record_exception(e)
        logger.error(f"流式识别连接异常: {e}")
        try:
            await websocket.close(code=1011, reason=str(e)[:120])
        except Exception:
            pass
    finally:
        if session_span is not None:
            session_span.set_attribute("asr.session.aborted", True)
            session_span.end()
            if session_token is not None:
                otel_context.detach(session_token)
        if session is not None:
            streaming_asr.sessions.drop(session)
