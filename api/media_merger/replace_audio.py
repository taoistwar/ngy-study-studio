"""Replace the audio track of a video file with another audio file.

Uses FFmpeg: the video stream is copied as-is (no re-encode), the given audio
becomes the only audio track, and the result keeps the video's duration.
"""

import subprocess
from pathlib import Path
from typing import Optional

# 输出容器 -> 音频编码参数；视频流始终直接复制
_AUDIO_CODEC_BY_EXT = {
    ".mp4": ["-c:a", "aac", "-b:a", "192k"],
    ".m4v": ["-c:a", "aac", "-b:a", "192k"],
    ".mov": ["-c:a", "aac", "-b:a", "192k"],
    ".mkv": ["-c:a", "aac", "-b:a", "192k"],
    ".flv": ["-c:a", "aac", "-b:a", "192k"],
    ".webm": ["-c:a", "libopus", "-b:a", "192k"],
    ".avi": ["-c:a", "libmp3lame", "-b:a", "192k"],
    ".wmv": ["-c:a", "wmav2", "-b:a", "192k"],
    ".mpg": ["-c:a", "mp2", "-b:a", "192k"],
    ".mpeg": ["-c:a", "mp2", "-b:a", "192k"],
}

# 这些容器的 moov 默认在文件尾部，浏览器边下边播需要前置
_FASTSTART_EXTENSIONS = {".mp4", ".m4v", ".mov"}

_TIMEOUT_SECONDS = 600


def replace_audio_track(video_path: str, audio_path: str, output_path: str) -> Optional[str]:
    """替换视频文件里的音轨，写出一份新的视频文件。

    Args:
        video_path: 原视频路径（提供画面）。
        audio_path: 新音轨的音频路径。
        output_path: 输出路径，扩展名决定容器与音频编码。

    Returns:
        None 表示成功；否则返回可展示给用户的错误信息。
    """
    video = Path(video_path)
    audio = Path(audio_path)
    if not video.exists():
        return f"视频文件不存在：{video_path}"
    if not audio.exists():
        return f"音频文件不存在：{audio_path}"

    output = Path(output_path)
    output.parent.mkdir(parents=True, exist_ok=True)
    ext = output.suffix.lower() or video.suffix.lower()

    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(video),
        "-i",
        str(audio),
        "-map",
        "0:v:0",  # 画面来自原视频
        "-map",
        "1:a:0",  # 只保留新音频这一条音轨
        "-c:v",
        "copy",  # 画面不重新编码
        *_AUDIO_CODEC_BY_EXT.get(ext, ["-c:a", "aac", "-b:a", "192k"]),
        "-af",
        "apad",  # 音频短于视频时补静音，避免画面被截断
        "-shortest",  # 音频长于视频时在视频末尾截断
        "-map_metadata",
        "0",
    ]
    if ext in _FASTSTART_EXTENSIONS:
        cmd.extend(["-movflags", "+faststart"])
    cmd.append(str(output))

    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=_TIMEOUT_SECONDS,
        )
    except FileNotFoundError:
        return "ffmpeg 未安装或不可用"
    except subprocess.TimeoutExpired:
        return "替换音频超时"

    if result.returncode != 0:
        lines = [line for line in (result.stderr or "").strip().splitlines() if line.strip()]
        return lines[-1] if lines else "ffmpeg 执行失败"
    return None
