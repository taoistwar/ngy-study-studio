"""
音频/视频元信息：时长、采样率、声道、码率、是否无损。
"""

from __future__ import annotations

import logging
import json
import subprocess
import wave
from pathlib import Path
from typing import Optional, Tuple


logger = logging.getLogger(__name__)


def get_audio_info(file_path: str) -> Optional[Tuple[float, int, int]]:
    """Get audio file info (duration, sample_rate, channels)."""
    # Try mutagen first (supports more formats including M4A)
    try:
        from mutagen import File as MutagenFile

        audio = MutagenFile(file_path)
        if audio is not None and hasattr(audio, "info"):
            duration = getattr(audio.info, "length", None)
            sample_rate = getattr(audio.info, "sample_rate", None)
            channels = getattr(audio.info, "channels", None)

            if duration is not None and duration > 0:
                return (duration, sample_rate or 0, channels or 0)
    except ImportError:
        pass
    except Exception:
        pass

    # Try soundfile for WAV, FLAC, etc.
    try:
        import soundfile as sf

        info = sf.info(file_path)
        return (info.duration, info.samplerate, info.channels)
    except Exception:
        pass

    # Try wave module for WAV files
    try:
        with wave.open(file_path, "r") as wav:
            frames = wav.getnframes()
            rate = wav.getframerate()
            channels = wav.getnchannels()
            duration = frames / float(rate)
            return (duration, rate, channels)
    except Exception:
        pass

    # Fallback: Use ffprobe (more reliable for various formats including M4A)
    try:
        import json
        import subprocess

        cmd = ["ffprobe", "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", file_path]

        result = subprocess.run(cmd, capture_output=True, text=True, timeout=10)
        if result.returncode == 0:
            data = json.loads(result.stdout)

            # Get duration from format
            duration = None
            if "format" in data and "duration" in data["format"]:
                duration = float(data["format"]["duration"])

            # Get sample rate and channels from audio stream
            sample_rate = 0
            channels = 0

            if "streams" in data:
                for stream in data["streams"]:
                    if stream.get("codec_type") == "audio":
                        sample_rate = int(stream.get("sample_rate", 0))
                        channels = int(stream.get("channels", 0))
                        break

            if duration is not None and duration > 0:
                return (duration, sample_rate, channels)
    except Exception:
        pass

    return None


def get_media_metadata(file_path: str) -> dict:
    """Get comprehensive media metadata (video and audio) using ffprobe.

    Returns:
        dict with keys:
        - duration: float (seconds)
        - sample_rate: int
        - channels: int
        - video_width: int
        - video_height: int
        - video_codec: str (e.g., 'h264', 'hevc')
        - frame_rate: float
        - video_bitrate: str (e.g., '5000k')
        - audio_codec: str (e.g., 'aac', 'mp3')
        - audio_bitrate: str (e.g., '192k')
    """
    import subprocess

    result = {
        "duration": None,
        "sample_rate": None,
        "channels": None,
        "video_width": None,
        "video_height": None,
        "video_codec": None,
        "frame_rate": None,
        "video_bitrate": None,
        "audio_codec": None,
        "audio_bitrate": None,
    }

    try:
        cmd = ["ffprobe", "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", file_path]
        proc_result = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
        if proc_result.returncode != 0:
            return result

        data = json.loads(proc_result.stdout)

        if "format" in data:
            fmt = data["format"]
            if "duration" in fmt:
                result["duration"] = float(fmt["duration"])

        if "streams" in data:
            for stream in data["streams"]:
                codec_type = stream.get("codec_type", "")

                if codec_type == "video":
                    result["video_codec"] = stream.get("codec_name")
                    result["video_width"] = stream.get("width")
                    result["video_height"] = stream.get("height")

                    if "r_frame_rate" in stream:
                        try:
                            num, den = stream["r_frame_rate"].split("/")
                            if den and int(den) != 0:
                                result["frame_rate"] = round(int(num) / int(den), 2)
                        except (ValueError, ZeroDivisionError):
                            pass

                    if "bit_rate" in stream:
                        try:
                            bitrate_k = int(stream["bit_rate"]) // 1000
                            result["video_bitrate"] = f"{bitrate_k}k"
                        except (ValueError, TypeError):
                            pass

                elif codec_type == "audio":
                    result["audio_codec"] = stream.get("codec_name")
                    result["sample_rate"] = int(stream.get("sample_rate", 0)) if stream.get("sample_rate") else None
                    result["channels"] = stream.get("channels")

                    if "bit_rate" in stream:
                        try:
                            bitrate_k = int(stream["bit_rate"]) // 1000
                            result["audio_bitrate"] = f"{bitrate_k}k"
                        except (ValueError, TypeError):
                            pass

        return result

    except Exception:
        return result


def is_lossless_audio(file_path: str) -> Optional[bool]:
    """
    Check if an audio file is lossless.

    Lossless formats: FLAC, WAV, ALAC (in M4A), AIFF, APE
    Lossy formats: MP3, AAC, OGG, WMA, Opus

    Args:
        file_path: Path to the audio file

    Returns:
        True if lossless, False if lossy, None if unknown
    """
    ext = Path(file_path).suffix.lower()

    # Extensions that are always lossless
    lossless_exts = {".flac", ".wav", ".aiff", ".ape"}
    if ext in lossless_exts:
        return True

    # Extensions that are always lossy
    lossy_exts = {".mp3", ".ogg", ".opus"}
    if ext in lossy_exts:
        return False

    # M4A/AAC can be either ALAC (lossless) or AAC (lossy)
    if ext == ".m4a":
        try:
            # Use mutagen to check the codec
            from mutagen.mp4 import MP4

            audio = MP4(file_path)
            # Check if it's ALAC (Apple Lossless)
            if audio.info.codec_descriptor == "alac" or (hasattr(audio.info, "codec") and audio.info.codec == "alac"):
                return True
            # Check by codec name
            codec = getattr(audio.info, "codec", None)
            if codec and "alac" in codec.lower():
                return True
            # Default to False for AAC
            return False
        except ImportError:
            # mutagen not available, try alternative method
            pass
        except Exception:
            pass

        # Fallback: check file header for ALAC atom
        try:
            with open(file_path, "rb") as f:
                content = f.read(1024 * 1024)  # Read first 1MB
                # ALAC files contain "alac" in their header
                if b"alac" in content.lower():
                    return True
        except Exception:
            pass

        # Default to lossy for M4A if we can't determine
        return False

    # WMA can be lossless or lossy - check codec
    if ext == ".wma":
        try:
            from mutagen.asf import ASF

            audio = ASF(file_path)
            codec = audio.info.codec_description if hasattr(audio.info, "codec_description") else ""
            if "lossless" in codec.lower():
                return True
            return False
        except Exception:
            pass
        return False

    # Unknown format
    return None


def get_audio_bitrate(file_path: str) -> Optional[str]:
    """
    Get the bitrate of an audio file.

    Args:
        file_path: Path to the audio file

    Returns:
        Bitrate string (e.g., "128k", "320k") or None if unknown
    """
    try:
        from mutagen import File as MutagenFile

        audio = MutagenFile(file_path)
        if audio is None:
            return None

        # Get bitrate info
        if hasattr(audio.info, "bitrate"):
            bitrate = audio.info.bitrate
            if bitrate:
                # Convert to kbps
                bitrate_k = bitrate // 1000
                return f"{bitrate_k}k"
    except ImportError:
        # mutagen not available
        pass
    except Exception:
        # Other errors
        pass

    return None
