"""
音频格式定义与 ffmpeg 转码。
"""

from __future__ import annotations

import logging
import subprocess
from pathlib import Path
from typing import Optional, Tuple


logger = logging.getLogger(__name__)


AUDIO_FORMATS = {
    "WAV": {
        "ext": ".wav",
        "mime": "audio/wav",
        "lossless": True,
        "description": "WAV (无损)",
    },
    "FLAC": {
        "ext": ".flac",
        "mime": "audio/flac",
        "lossless": True,
        "description": "FLAC (无损)",
    },
    "MP3": {
        "ext": ".mp3",
        "mime": "audio/mpeg",
        "lossless": False,
        "description": "MP3 (有损)",
    },
    "M4A": {
        "ext": ".m4a",
        "mime": "audio/mp4",
        "lossless": False,  # Default to AAC (lossy)
        "description": "M4A/AAC (有损)",
    },
    "OGG": {
        "ext": ".ogg",
        "mime": "audio/ogg",
        "lossless": False,
        "description": "OGG Vorbis (有损)",
    },
}


def convert_audio_format(
    file_path: str,
    target_format: str,
    output_dir: str = None,
    bitrate: str = "192k",
    custom_filename: str = None,
) -> Tuple[Optional[str], Optional[str]]:
    """
    Convert audio file to a different format.

    Args:
        file_path: Path to source audio file
        target_format: Target format (WAV, FLAC, MP3, M4A, OGG)
        output_dir: Directory for output file (default: same as input)
        bitrate: Bitrate for lossy formats (default: 192k)
        custom_filename: Custom filename without extension (default: source filename)

    Returns:
        Tuple of (output_path, error_message)
        - If successful: (output_path, None)
        - If failed: (None, error_message)
    """
    import subprocess

    if target_format not in AUDIO_FORMATS:
        return None, f"不支持的目标格式：{target_format}"

    source_path = Path(file_path)
    if not source_path.exists():
        return None, f"源文件不存在：{file_path}"

    output_path = Path(output_dir or source_path.parent)
    output_path.mkdir(parents=True, exist_ok=True)

    # Generate output filename
    format_info = AUDIO_FORMATS[target_format]
    if custom_filename:
        output_filename = f"{custom_filename}{format_info['ext']}"
    else:
        output_filename = f"{source_path.stem}{format_info['ext']}"
    output_path = output_path / output_filename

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

    # Build ffmpeg command
    cmd = ["ffmpeg", "-y", "-i", str(source_path)]

    # Add format-specific options
    if target_format in ["WAV"]:
        cmd.extend(["-c:a", "pcm_s16le"])
    elif target_format in ["FLAC"]:
        cmd.extend(["-c:a", "flac"])
    elif target_format in ["MP3"]:
        cmd.extend(["-c:a", "libmp3lame", "-b:a", bitrate])
    elif target_format in ["M4A"]:
        cmd.extend(["-c:a", "aac", "-b:a", bitrate])
    elif target_format in ["OGG"]:
        cmd.extend(["-c:a", "libvorbis", "-b:a", bitrate])

    cmd.append(str(output_path))

    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=300,  # 5 minute timeout
        )
        if result.returncode != 0:
            return None, f"转换失败：{result.stderr}"

        if not output_path.exists():
            return None, "转换完成但文件未生成"

        return str(output_path), None

    except subprocess.TimeoutExpired:
        return None, "转换超时"
    except Exception as e:
        return None, f"转换失败：{str(e)}"


def get_format_conversion_warning(
    source_is_lossless: Optional[bool],
    target_format: str,
) -> Tuple[bool, str]:
    """
    Get warning message for format conversion.

    Args:
        source_is_lossless: Whether source file is lossless (None if unknown)
        target_format: Target format name

    Returns:
        Tuple of (has_warning, warning_message)
    """
    if target_format not in AUDIO_FORMATS:
        return False, ""

    target_lossless = AUDIO_FORMATS[target_format]["lossless"]

    # Lossy to Lossless conversion
    if source_is_lossless is False and target_lossless:
        return (
            True,
            "⚠️ 警告：从有损格式转换为无损格式不会提升音质，文件体积会增大但音质保持不变。",
        )

    # Lossless to Lossy conversion
    if source_is_lossless is True and not target_lossless:
        return (
            True,
            "⚠️ 警告：从无损格式转换为有损格式会导致音质下降，此操作不可逆。",
        )

    # Unknown source quality
    if source_is_lossless is None:
        return (
            True,
            "⚠️ 注意：无法确定源文件的音质类型，转换可能导致意外的音质变化。",
        )

    # Same quality type (lossy->lossy or lossless->lossless)
    if source_is_lossless == target_lossless:
        if target_lossless:
            return (
                False,
                "✓ 无损格式之间的转换不会损失音质。",
            )
        else:
            return (
                True,
                "⚠️ 注意：有损格式之间的转换可能会累积音质损失。",
            )

    return False, ""
