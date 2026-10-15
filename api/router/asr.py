"""
ASR (Automatic Speech Recognition) API routes.
"""

import json
import re
import shutil
import subprocess
import tempfile
from datetime import datetime
from pathlib import Path
from typing import List, Tuple

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.websockets import WebSocket, WebSocketDisconnect
from nb_log import get_logger
from pydantic import BaseModel

from api.asr import ASRModel
from api.db.file_manager import (
    FILES_DIR,
    MAX_AUDIO_SEGMENT_DURATION,
    DatabaseManager,
    get_db,
    merge_asr_results,
    split_long_audio,
)

router = APIRouter(prefix="/api/asr", tags=["asr"])

# Configure logging using nb_log
logger = get_logger(__name__, log_level_int=20)  # 20 = INFO level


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


class ASRResult(BaseModel):
    id: str
    file_id: str
    text: str
    model_name: str
    language: str | None
    source_type: str
    created_at: str


async def _recognize_offline_audio(file_id: str, request: RecognizeRequest):
    """Shared helper for offline recognition endpoints.

    The helper performs database lookup, type checking, optional audio
    extraction for videos, and dispatches either the single-file or split-
    file processing logic.  The ``expected_type`` argument is either
    ``"audio"`` or ``"video"`` and controls validation as well as
    video-specific behavior.
    """
    db = get_db()

    file = db.get_file(file_id)
    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")

    extracted_audio_file = None

    try:
        # Determine which file will actually be passed to ASR
        audio_file_path = db.get_full_file_path(file.file_path)

        max_duration = request.max_split_duration or MAX_AUDIO_SEGMENT_DURATION

        child_files = split_long_audio(
            db,
            file_id,
            file_record=file,
            max_duration=max_duration,
            file_path_to_split=audio_file_path,  # type: ignore
        )
        result = await _process_split_files(
            db=db,
            parent_file_id=file_id,
            child_files=child_files,
            model_name=request.model_name,
            generate_lyrics=request.generate_lyrics,
            generate_subtitle=request.generate_subtitle,
            original_video_file=None,
            extracted_audio_file=extracted_audio_file,
        )
        return result

    except Exception as e:
        logger.exception(f"Recognition error for file {file_id}")
        raise HTTPException(status_code=500, detail=str(e))


async def _recognize_offline_video(file_id: str, request: RecognizeRequest):
    """Shared helper for offline recognition endpoints.

    The helper performs database lookup, type checking, optional audio
    extraction for videos, and dispatches either the single-file or split-
    file processing logic.  The ``expected_type`` argument is either
    ``"audio"`` or ``"video"`` and controls validation as well as
    video-specific behavior.
    """
    db = get_db()

    file = db.get_file(file_id)
    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")

    extracted_audio_file = None

    logger.info(f"Processing video file {file_id}: {file.original_filename}")

    # Get full file path for processing
    full_file_path = db.get_full_file_path(file.file_path)

    # Check if video has audio stream
    if not has_audio_stream(str(full_file_path)):
        raise HTTPException(status_code=400, detail="视频文件没有音频轨道，无法识别")

    # Extract audio from video to a temporary file first
    temp_dir = Path(tempfile.gettempdir())
    temp_audio_path = str(temp_dir / f"{file_id}_extracted_audio.wav")

    success, error_msg = extract_audio_from_video(str(full_file_path), temp_audio_path)
    if not success:
        logger.error(f"Failed to extract audio from video {file_id}: {error_msg}")
        raise HTTPException(status_code=500, detail=f"音频提取失败: {error_msg}")

    logger.info(f"Successfully extracted audio from video {file_id} to {temp_audio_path}")

    extracted_audio_file = db.add_file(
        source_path=temp_audio_path,
        original_filename=f"{Path(file.original_filename).stem}_extracted_audio.wav",
        file_type="audio",
        file_category="extract",
        ref_id=file_id,
    )
    logger.info(f"Added extracted audio file to database: {extracted_audio_file.id}")

    # Clean up temp file after adding to database
    try:
        Path(temp_audio_path).unlink(missing_ok=True)
    except Exception as e:
        logger.warning(f"Failed to clean up temp audio file: {e}")

    try:
        # Determine which file will actually be passed to ASR
        audio_file_path = db.get_full_file_path(extracted_audio_file.file_path)

        max_duration = request.max_split_duration or MAX_AUDIO_SEGMENT_DURATION
        child_files = split_long_audio(
            db,
            file_id,
            file_record=file,
            max_duration=max_duration,
            file_path_to_split=str(audio_file_path),  # type: ignore
        )

        result = await _process_split_files(
            db=db,
            parent_file_id=file_id,
            child_files=child_files,
            model_name=request.model_name,
            generate_lyrics=request.generate_lyrics,
            generate_subtitle=request.generate_subtitle,
            original_video_file=file,
            extracted_audio_file=extracted_audio_file,
        )

        result["is_video"] = True
        result["video_filename"] = file.original_filename
        result["extracted_audio_file_id"] = extracted_audio_file.id if extracted_audio_file else None

        return result

    except Exception as e:
        logger.exception(f"Recognition error for file {file_id}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/offline/audio/{file_id}")
async def recognize_audio(file_id: str, request: RecognizeRequest):
    """Recognize speech from an existing audio file."""
    return await _recognize_offline_audio(file_id, request)


@router.post("/offline/video/{file_id}")
async def recognize_video(file_id: str, request: RecognizeRequest):
    """Recognize speech from an existing video file."""
    return await _recognize_offline_video(file_id, request)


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

    if file.file_type == "audio":
        return await _recognize_offline_audio(file_id, request)
    elif file.file_type == "video":
        return await _recognize_offline_video(file_id, request)
    else:
        raise HTTPException(status_code=400, detail="只能识别音频或视频文件")


async def _process_split_files(
    db: DatabaseManager,
    parent_file_id: str,
    child_files: List,
    model_name: str,
    generate_lyrics: bool = False,
    generate_subtitle: bool = False,
    original_video_file=None,
    extracted_audio_file=None,
):
    """Process split child files sequentially and merge results."""
    asr = ASRModel()
    asr.load_model(model_name)

    parent_file = db.get_file(parent_file_id)

    processed_results = []
    skipped_count = 0
    all_segments = []
    cumulative_time = 0.0

    for idx, child in enumerate(child_files):
        logger.info(f"Processing child file {idx + 1}/{len(child_files)}: {child.id}")

        # Check if this child already has a valid ASR history
        existing_history = db.get_latest_valid_asr_history(child.id)

        if existing_history and existing_history.get("text"):
            # Skip recognition, use existing result
            logger.info(f"Skipping child {child.id}: already has valid result")
            skipped_count += 1
            processed_results.append(
                {
                    "file_id": child.id,
                    "original_filename": child.original_filename,
                    "duration": child.duration,
                    "text": existing_history["text"],
                    "history_id": existing_history["id"],
                    "skipped": True,
                }
            )

            # Collect segments from existing history with time offset
            if generate_subtitle:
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

            cumulative_time += child.duration
            continue

        # Run ASR on this child
        try:
            # Get full file path for child file
            child_full_path = db.get_full_file_path(child.file_path)
            result = asr.transcribe_file(
                str(child_full_path),
                return_timestamps=generate_lyrics or generate_subtitle,
            )

            # Prepare child metadata with segments for future retrieval
            child_metadata = {}
            child_segments = []

            # Collect segments with time offset
            if generate_subtitle and result.segments:
                for seg in result.segments:
                    child_segments.append(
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

                if child_segments:
                    child_metadata["segments"] = child_segments

            # Save history for this child
            history_id = db.add_asr_history(
                file_id=child.id,
                text=result.text,
                model_name=model_name,
                language=result.language,
                source_type="offline",
                metadata=child_metadata if child_metadata else None,
            )

            processed_results.append(
                {
                    "file_id": child.id,
                    "original_filename": child.original_filename,
                    "duration": child.duration,
                    "text": result.text,
                    "history_id": history_id,
                    "skipped": False,
                }
            )

            cumulative_time += child.duration
            logger.info(f"Completed child {child.id}: text length = {len(result.text)}")

        except Exception as e:
            logger.exception(f"Failed to process child {child.id}")
            processed_results.append(
                {
                    "file_id": child.id,
                    "original_filename": child.original_filename,
                    "duration": child.duration,
                    "text": "",
                    "error": str(e),
                }
            )
            if child.duration:
                cumulative_time += child.duration

    # Merge results from all children
    merged_text, results = merge_asr_results(db, child_files)

    total_duration = cumulative_time
    segments_to_use = all_segments
    if generate_lyrics or generate_subtitle:
        if not _segments_coverage_ok(all_segments, merged_text):
            logger.warning(
                "ASR segments do not cover full text, using fallback segments from full text"
            )
            segments_to_use = _segments_from_full_text(merged_text, total_duration)
        segments_to_use = _patch_segments_missing_text_suffix(
            segments_to_use, merged_text, total_duration
        )

    metadata = {}
    lyrics_file_record = None
    subtitle_file_record = None

    if generate_lyrics and segments_to_use:
        lyrics_filename = Path(parent_file.original_filename).stem + ".lrc"
        lyrics_path = FILES_DIR / lyrics_filename
        generate_lrc_file(segments_to_use, lyrics_path)

        # Add lyrics file to files table
        if lyrics_path.exists():
            lyrics_file_record = db.add_file(
                source_path=str(lyrics_path),
                original_filename=lyrics_filename,
                file_type="lyrics",
                file_category="convert",
                ref_id=parent_file_id,
            )
            metadata["lyrics_file_id"] = lyrics_file_record.id
            metadata["lyrics_file"] = lyrics_filename

    if generate_subtitle and segments_to_use:
        srt_filename = Path(parent_file.original_filename).stem + ".srt"
        srt_path = FILES_DIR / srt_filename
        generate_srt_file(segments_to_use, srt_path)

        # Add subtitle file to files table
        if srt_path.exists():
            subtitle_file_record = db.add_file(
                source_path=str(srt_path),
                original_filename=srt_filename,
                file_type="subtitles",
                file_category="convert",
                ref_id=parent_file_id,
            )
            metadata["subtitle_file_id"] = subtitle_file_record.id
            metadata["subtitle_file"] = srt_filename

    # Add ASR history for the parent file (extracted audio or original audio)
    parent_history_id = db.add_asr_history(
        file_id=parent_file_id,
        text=merged_text,
        model_name=model_name,
        language=None,
        source_type="offline_split",
        metadata=metadata if metadata else None,
    )

    # If this is from a video file, also add ASR history for the original video
    video_history_id = None
    if original_video_file and extracted_audio_file:
        video_metadata = metadata.copy() if metadata else {}
        video_metadata["extracted_audio_file_id"] = extracted_audio_file.id
        video_metadata["processed_as_audio"] = True
        video_metadata["is_split"] = True
        video_metadata["child_count"] = len(child_files)

        video_history_id = db.add_asr_history(
            file_id=original_video_file.id,
            text=merged_text,
            model_name=model_name,
            language=None,
            source_type="offline_split",
            metadata=video_metadata if video_metadata else None,
        )
        logger.info(f"Added ASR history for video file (split): {video_history_id}")

    response_segments = (
        segments_to_use
        if (generate_lyrics or generate_subtitle) and segments_to_use
        else all_segments
    )
    response = {
        "id": parent_history_id,
        "file_id": parent_file_id,
        "text": merged_text,
        "is_split": True,
        "child_count": len(child_files),
        "segments": response_segments,
        "model_name": model_name,
        "language": None,
        "source_type": "offline_split",
        "created_at": datetime.now().isoformat(),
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

    return response


@router.post("/realtime/upload")
async def realtime_upload(
    file: UploadFile = File(...),
    model_name: str = Form("Qwen3-ASR-1.7B"),
):
    """Recognize speech from realtime recorded audio."""
    db = get_db()
    asr = ASRModel()

    # Save uploaded file temporarily
    temp_dir = Path(tempfile.gettempdir())
    temp_path = temp_dir / file.filename

    with open(temp_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    try:
        # Add file
        file_record = db.add_file(
            source_path=str(temp_path),
            file_type="audio",
        )

        # Run ASR
        asr.load_model(model_name)
        result = asr.transcribe_file(str(temp_path))

        # Save history
        history_id = db.add_asr_history(
            file_id=file_record.id,
            text=result.text,
            model_name=model_name,
            language=result.language,
            source_type="realtime",
        )

        return {
            "id": history_id,
            "file_id": file_record.id,
            "text": result.text,
            "model_name": model_name,
            "language": result.language,
            "source_type": "realtime",
            "created_at": datetime.now().isoformat(),
        }

    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.websocket("/realtime")
async def realtime_recognition(websocket: WebSocket):
    """WebSocket endpoint for realtime speech recognition."""
    await websocket.accept()

    asr = ASRModel()
    asr.load_model("Qwen3-ASR-1.7B")

    try:
        while True:
            # Receive audio data
            data = await websocket.receive_bytes()

            # Process audio (simplified - would need proper audio handling)
            # For now, just acknowledge receipt
            import numpy as np

            # This is a placeholder - actual implementation would need
            # proper audio format handling
            try:
                audio_array = np.frombuffer(data, dtype=np.float32)
                result = asr.transcribe_array(audio_array)

                await websocket.send_json(
                    {
                        "text": result.text,
                        "is_final": True,
                        "language": result.language,
                    }
                )
            except Exception as e:
                await websocket.send_json(
                    {
                        "error": str(e),
                        "is_final": False,
                    }
                )

    except WebSocketDisconnect:
        pass
    except Exception as e:
        await websocket.close(code=1011, reason=str(e))
