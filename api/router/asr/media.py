"""ASR 的媒体与文本工具：视频音轨抽取、时间戳格式化、字幕/歌词文件生成、分段完整性校验。"""

import json
import logging
import re
import subprocess
from pathlib import Path
from typing import List, Tuple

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
