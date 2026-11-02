"""
按静音切分与长音频拆分、结果合并、试听片段裁剪。
"""

from __future__ import annotations

import logging
import subprocess
from pathlib import Path
from typing import List, Optional, TYPE_CHECKING, Tuple

import numpy as np

from .records import (
    FILES_DIR,
    FileRecord,
)

if TYPE_CHECKING:
    from .manager import DatabaseManager


logger = logging.getLogger(__name__)


MAX_AUDIO_SEGMENT_DURATION = 60.0


def _quietest_sample_in_range(
    energy: np.ndarray,
    hop_length: int,
    frame_length: int,
    sample_lo: int,
    sample_hi: int,
) -> int:
    """Pick sample index in [sample_lo, sample_hi] where RMS energy is lowest (best effort pause)."""
    if sample_hi <= sample_lo:
        return int(sample_lo)
    f0 = max(0, sample_lo // hop_length)
    f1 = min(len(energy) - 1, sample_hi // hop_length)
    if f1 < f0:
        return int((sample_lo + sample_hi) // 2)
    rel = int(np.argmin(energy[f0 : f1 + 1]))
    fi = f0 + rel
    cand = fi * hop_length + frame_length // 2
    return int(np.clip(cand, sample_lo, sample_hi))


def _refine_split_points_for_max_duration(
    split_points: List[int],
    total_samples: int,
    sr: int,
    max_segment_duration: float,
    *,
    energy: np.ndarray | None = None,
    hop_length: int | None = None,
    frame_length: int | None = None,
    snap_search_sec: float = 2.5,
) -> List[int]:
    """Insert boundaries so no segment exceeds max_segment_duration.

    When ``energy``/hop/frame are given, forced cuts (needed after long speech without silence)
    snap backward by up to ``snap_search_sec`` to the quietest RMS window instead of a hard
    mid-utterance cut.
    """
    if max_segment_duration <= 0 or total_samples <= 0:
        return split_points
    max_samples = int(max_segment_duration * float(sr))
    if max_samples < 1:
        return split_points
    snap_samples = int(max(0.0, snap_search_sec) * float(sr))
    use_snap = (
        energy is not None
        and hop_length is not None
        and frame_length is not None
        and len(energy) > 0
        and snap_samples > 0
    )
    pts = sorted({int(p) for p in split_points if 0 <= p <= total_samples})
    if len(pts) < 2:
        return [0, total_samples]
    if pts[0] != 0:
        pts.insert(0, 0)
    if pts[-1] != total_samples:
        pts.append(total_samples)
    refined: List[int] = [0]
    for j in range(len(pts) - 1):
        seg_end = pts[j + 1]
        pos = pts[j]
        while seg_end - pos > max_samples:
            nominal = pos + max_samples
            if use_snap:
                sample_lo = max(pos + 1, nominal - snap_samples)
                sample_hi = nominal
                split_at = _quietest_sample_in_range(
                    energy, hop_length, frame_length, sample_lo, sample_hi
                )
            else:
                split_at = nominal
            refined.append(split_at)
            pos = split_at
        refined.append(seg_end)
    out: List[int] = []
    for p in refined:
        if not out or p > out[-1]:
            out.append(p)
    return out


def split_audio_by_silence(
    file_path: str,
    min_segment_duration: float = 30.0,
    max_segment_duration: float = 300.0,
    silence_threshold_db: float = -35.0,
    min_silence_duration: float = 0.5,
    output_dir: str | None = None,
    output_format: str | None = None,
    snap_search_sec: float = 2.5,
) -> List[str]:
    """
    Split audio file at silence points to avoid cutting speech.

    Args:
        file_path: Path to audio file
        min_segment_duration: Minimum duration for each segment (seconds)
        max_segment_duration: Maximum duration for each segment (seconds)
        silence_threshold_db: Threshold for silence detection (dB)
        min_silence_duration: Minimum silence duration to consider as split point
        output_dir: Directory for output files (default: same as input)
        output_format: Output format (e.g., "wav", "mp3", "flac", "m4a"). If None, keeps original format.
        snap_search_sec: When forcing a cut at max duration, search this many seconds backward
            for the lowest-energy point (reduces cutting through the middle of a phrase).

    Returns:
        List of paths to split audio files
    """
    import librosa
    import soundfile as sf

    # Determine output format
    source_ext = Path(file_path).suffix.lower()
    if output_format is None:
        # Keep original format
        output_ext = source_ext
    else:
        output_ext = f".{output_format.lower()}"

    # Format mapping for soundfile (some formats need special handling)
    sf_supported = {".wav", ".flac", ".ogg", ".aiff"}
    needs_ffmpeg = output_ext not in sf_supported

    # Load audio
    y, sr = librosa.load(file_path, sr=None, mono=True)
    total_duration = len(y) / sr

    # If file is short enough, don't split
    if total_duration <= max_segment_duration:
        return [file_path]

    out_dir = Path(output_dir or FILES_DIR)
    out_dir.mkdir(parents=True, exist_ok=True)

    # Convert dB threshold to amplitude
    silence_threshold = 10 ** (silence_threshold_db / 20)

    # Find silence regions
    # Use energy-based detection
    frame_length = int(sr * 0.025)  # 25ms frames
    hop_length = int(sr * 0.010)  # 10ms hop

    # Calculate RMS energy for each frame
    energy = librosa.feature.rms(y=y, frame_length=frame_length, hop_length=hop_length)[0]

    # Find silent frames
    silent_frames = energy < silence_threshold * np.max(energy)

    # Find silence boundaries
    silence_starts = []
    silence_ends = []

    in_silence = False
    silence_start_frame = 0

    for i, is_silent in enumerate(silent_frames):
        if is_silent and not in_silence:
            in_silence = True
            silence_start_frame = i
        elif not is_silent and in_silence:
            in_silence = False
            silence_duration = (i - silence_start_frame) * hop_length / sr
            if silence_duration >= min_silence_duration:
                silence_starts.append(silence_start_frame * hop_length)
                silence_ends.append(i * hop_length)

    # Determine split points
    split_points = [0]
    current_position = 0

    for silence_start, silence_end in zip(silence_starts, silence_ends):
        silence_center = (silence_start + silence_end) // 2
        segment_duration = (silence_center - current_position) / sr

        # Check if we need to split
        if segment_duration >= max_segment_duration:
            # Force split at silence center
            split_points.append(silence_center)
            current_position = silence_center
        elif segment_duration >= min_segment_duration:
            # Good point to split
            split_points.append(silence_center)
            current_position = silence_center

    # Add end point
    split_points.append(len(y))

    # If no good split points found, split evenly (last resort)
    if len(split_points) <= 2:
        num_segments = int(np.ceil(total_duration / max_segment_duration))
        segment_length = len(y) // num_segments
        split_points = [i * segment_length for i in range(num_segments + 1)]
        split_points[-1] = len(y)

    # Silence-based points can leave spans >> max when speech runs long without gaps
    split_points = _refine_split_points_for_max_duration(
        split_points,
        len(y),
        sr,
        max_segment_duration,
        energy=energy,
        hop_length=hop_length,
        frame_length=frame_length,
        snap_search_sec=snap_search_sec,
    )

    # 计算实际写出的区间：碎片并到上一段，但绝不丢音频。
    # 以前这里把“短于 min_segment_duration/2”的片段直接跳过，尾部不足 15 秒的收尾段
    # （往往就是最后几句话）会被整段丢掉，字幕里就永远少那几句。
    ranges: list[tuple[int, int]] = []
    for i in range(len(split_points) - 1):
        start, end = split_points[i], split_points[i + 1]
        if end <= start:
            continue
        # 不到 1 秒的碎片并进上一段（音频仍在上一段里，不会丢）
        if (end - start) / sr < 1.0 and ranges:
            ranges[-1] = (ranges[-1][0], end)
            continue
        ranges.append((start, end))

    # Create output files
    output_files = []
    base_name = Path(file_path).stem

    for i, (start, end) in enumerate(ranges):
        segment = y[start:end]

        # First write as WAV (intermediate format)
        temp_wav = out_dir / f"{base_name}_part{i + 1}_temp.wav"
        sf.write(str(temp_wav), segment, sr)

        segment_out = out_dir / f"{base_name}_part{i + 1}{output_ext}"

        # If output format is supported by soundfile, use it directly
        if output_ext in sf_supported:
            sf.write(str(segment_out), segment, sr)
            temp_wav.unlink(missing_ok=True)
        else:
            # Use ffmpeg for other formats
            import subprocess

            try:
                result = subprocess.run(
                    [
                        "ffmpeg",
                        "-y",
                        "-i",
                        str(temp_wav),
                        "-c:a",
                        "copy" if output_ext == ".m4a" else "default",
                        str(segment_out),
                    ],
                    capture_output=True,
                    text=True,
                    timeout=60,
                )
                if result.returncode != 0:
                    # Fallback: just keep as WAV
                    segment_out = temp_wav
                else:
                    temp_wav.unlink(missing_ok=True)
            except Exception:
                # Fallback: keep as WAV
                segment_out = temp_wav

        output_files.append(str(segment_out))

    return output_files


def _split_children_stale(children: List[FileRecord], expected_duration: float | None) -> bool:
    """拆分子文件合计时长与母文件差太多时，说明这批子文件是旧的/拆分时丢过音频。"""
    if not expected_duration or float(expected_duration) <= 0:
        return False
    total = sum(float(c.duration or 0.0) for c in children)
    return abs(total - float(expected_duration)) > max(2.0, float(expected_duration) * 0.02)


def split_long_audio(
    db: DatabaseManager, file_id: str, file_record: FileRecord, max_duration: float | None, file_path_to_split: str
) -> List[FileRecord]:
    """返回待识别的音频单元：超长才拆子文件，否则就是原文件本身。

    Args:
        db: Database manager instance
        file_id: ID of the audio file to check
        file_record: 记录（取其时长与扩展名；视频传视频记录，文件时长与拆分判断都以它为准）
        max_duration: Maximum duration in seconds (default: 60)
        file_path_to_split: 实际要拆分的音频路径（视频场景传提取出来的音频）

    Returns:
        List[FileRecord]: 需要识别的单元列表
        - 超过 max_duration：拆出的子文件（file_category='child'）
        - 未超过：只返回 [file_record]，不产生任何音频子文件
    """
    if max_duration is None:
        max_duration = MAX_AUDIO_SEGMENT_DURATION

    # 已有的拆分子文件可复用；只认音频/视频，识别生成的 srt/lrc 等文本文件不算
    existing_children = [
        child for child in db.get_child_files(file_id) if child.file_type in ("audio", "video")
    ]
    if existing_children:
        if not _split_children_stale(existing_children, file_record.duration):
            return existing_children
        # 子文件合计时长与母文件对不上（音频重新提取过、或旧版本拆分丢过音频）：
        # 复用只会让时间轴继续错位、尾句继续缺失，清掉重拆
        logger.info(
            f"拆分子文件与音频时长不符（子文件合计 "
            f"{sum(float(c.duration or 0.0) for c in existing_children):.1f}s vs "
            f"{file_record.duration or 0.0:.1f}s），重新拆分: {file_id}"
        )
        for child in existing_children:
            db.delete_file(child.id)

    # 时长在限制内 → 无需拆分，直接用原文件识别（避免平白多出一个和原文件等长的音频子文件）
    duration = file_record.duration
    if duration and max_duration and duration <= max_duration:
        return [file_record]

    try:
        original_ext = Path(file_record.original_filename).suffix.lower()
        min_seg = min(30.0, max(max_duration * 0.5, 1.0))
        output_files = split_audio_by_silence(
            file_path_to_split,
            min_segment_duration=min_seg,
            max_segment_duration=max_duration,
            output_dir=str(FILES_DIR),
            output_format=original_ext.lstrip(".") if original_ext else None,
        )

        # 只拆出一段说明根本没拆开（时长信息不准或没找到切点），同样按不拆分处理
        if len(output_files) <= 1:
            for output_path in output_files:
                # 拆不开时 output_files 可能就是这个音频文件本身，别把原件删了
                if Path(output_path) == Path(file_path_to_split):
                    continue
                try:
                    Path(output_path).unlink(missing_ok=True)
                except OSError as e:
                    logger.warning(f"Failed to clean up unsplit segment {output_path}: {e}")
            logger.info(f"音频未能拆分（输出 {len(output_files)} 段），按不拆分识别: {file_id}")
            return [file_record]

        # Add child files to database
        child_files = []
        for output_path in output_files:
            new_file = db.add_file(
                source_path=output_path,
                file_type="audio",
                file_category="child",
                ref_id=file_id,
            )
            child_files.append(new_file)
            # add_file 已把分片复制进文件库，拆分产物不必留在 files 目录里
            if Path(output_path) != Path(file_path_to_split):
                try:
                    Path(output_path).unlink(missing_ok=True)
                except OSError as e:
                    logger.warning(f"Failed to clean up split segment {output_path}: {e}")

        return child_files

    except Exception as e:
        raise e


def merge_asr_results(
    db: DatabaseManager,
    child_files: List[FileRecord],
) -> Tuple[str, List[dict]]:
    """Merge ASR results from child files in order.

    Args:
        db: Database manager instance
        child_files: List of child file records (should be in order)

    Returns:
        Tuple of (merged_text, results_list)
        - merged_text: Combined text from all child files
        - results_list: List of individual results with metadata
    """
    results = []
    text_parts = []

    for child in child_files:
        # Get the latest valid ASR history for this child
        history = db.get_latest_valid_asr_history(child.id)

        if history:
            text = history.get("text", "")
            if text:
                text_parts.append(text)
                results.append(
                    {
                        "file_id": child.id,
                        "original_filename": child.original_filename,
                        "duration": child.duration,
                        "text": text,
                        "history_id": history.get("id"),
                        "created_at": history.get("created_at"),
                    }
                )
            else:
                results.append(
                    {
                        "file_id": child.id,
                        "original_filename": child.original_filename,
                        "duration": child.duration,
                        "text": "",
                        "history_id": history.get("id"),
                        "error": "识别结果为空",
                    }
                )
        else:
            results.append(
                {
                    "file_id": child.id,
                    "original_filename": child.original_filename,
                    "duration": child.duration,
                    "text": "",
                    "error": "无识别记录",
                }
            )

    merged_text = "\n".join(text_parts)
    return merged_text, results


def trim_audio(
    file_path: str,
    start_time: float,
    end_time: float,
    output_dir: str = None,
    output_format: str = None,
) -> Tuple[Optional[str], Optional[str]]:
    """Trim audio file to specified time range.

    Args:
        file_path: Path to source audio file
        start_time: Start time in seconds
        end_time: End time in seconds
        output_dir: Directory for output file (default: same as input)
        output_format: Output format (e.g., "wav", "mp3", "flac"). If None, keeps original format.

    Returns:
        Tuple of (output_path, error_message)
        - If successful: (output_path, None)
        - If failed: (None, error_message)
    """
    import subprocess

    source_path = Path(file_path)
    if not source_path.exists():
        return None, f"源文件不存在：{file_path}"

    # Determine output format
    source_ext = source_path.suffix.lower()
    if output_format is None:
        output_ext = source_ext
    else:
        output_ext = f".{output_format.lower()}"

    output_dir = Path(output_dir or FILES_DIR)
    output_dir.mkdir(parents=True, exist_ok=True)

    # Generate output filename
    base_name = source_path.stem
    output_filename = f"{base_name}_trimmed_{start_time:.0f}-{end_time:.0f}{output_ext}"
    output_path = output_dir / output_filename

    try:
        # Check if ffmpeg is available
        result = subprocess.run(
            ["ffmpeg", "-version"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if result.returncode != 0:
            return None, "ffmpeg 未安装或不可用"
    except (subprocess.TimeoutExpired, FileNotFoundError):
        return None, "ffmpeg 未安装或不可用"

    # Build ffmpeg command for trimming
    duration = end_time - start_time
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(source_path),
        "-ss",
        str(start_time),
        "-t",
        str(duration),
        "-c",
        "copy",  # Use stream copy for fast trimming (no re-encoding)
        str(output_path),
    ]

    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=60,
        )

        # If stream copy fails (e.g., for formats that don't support it), try re-encoding
        if result.returncode != 0:
            # Determine codec based on output format
            codec_map = {
                ".mp3": ["-c:a", "libmp3lame", "-b:a", "192k"],
                ".wav": ["-c:a", "pcm_s16le"],
                ".flac": ["-c:a", "flac"],
                ".m4a": ["-c:a", "aac", "-b:a", "192k"],
                ".ogg": ["-c:a", "libvorbis", "-b:a", "192k"],
            }

            codec_args = codec_map.get(output_ext, [])

            cmd = [
                "ffmpeg",
                "-y",
                "-i",
                str(source_path),
                "-ss",
                str(start_time),
                "-t",
                str(duration),
                *codec_args,
                str(output_path),
            ]

            result = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=300,  # 5 minute timeout for re-encoding
            )

            if result.returncode != 0:
                return None, f"剪切失败：{result.stderr}"

        if not output_path.exists():
            return None, "剪切完成但文件未生成"

        return str(output_path), None

    except subprocess.TimeoutExpired:
        return None, "剪切超时"
    except Exception as e:
        return None, f"剪切失败：{str(e)}"
