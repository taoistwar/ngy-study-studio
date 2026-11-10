"""Replace the audio track of a video file with another audio file.

Uses FFmpeg: the video stream is copied as-is (no re-encode), the given audio
becomes the only audio track, and the result keeps the video's duration.
"""

import subprocess
import tempfile
import time
from pathlib import Path
from typing import Callable, Optional

from .exceptions import CancelledError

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


def _run_ffmpeg(
    cmd: list,
    error_prefix: str,
    should_cancel: Optional[Callable[[], bool]] = None,
) -> Optional[str]:
    """Run ffmpeg; 传了 should_cancel 时边跑边轮询，取消就立即杀掉子进程。"""
    try:
        with tempfile.TemporaryFile(mode="w+", encoding="utf-8", errors="replace") as stderr_file:
            proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=stderr_file)
            deadline = time.monotonic() + _TIMEOUT_SECONDS
            while proc.poll() is None:
                if should_cancel and should_cancel():
                    proc.kill()
                    proc.wait()
                    raise CancelledError(f"{error_prefix}已取消")
                if time.monotonic() > deadline:
                    proc.kill()
                    proc.wait()
                    return f"{error_prefix}超时"
                time.sleep(0.2)
            if proc.returncode != 0:
                stderr_file.seek(0)
                lines = [
                    line
                    for line in (stderr_file.read() or "").strip().splitlines()
                    if line.strip()
                ]
                return lines[-1] if lines else "ffmpeg 执行失败"
    except FileNotFoundError:
        return "ffmpeg 未安装或不可用"
    return None


def replace_audio_with_mix(
    video_path: str,
    background_path: str,
    dub_path: str,
    output_path: str,
    background_gain: float = 1.0,
) -> Optional[str]:
    """画面保持原样，音轨换成「伴奏 + 配音」的混音。

    配音比画面短时补静音、比画面长时在画尾截断；伴奏音量可以单独压低。

    Args:
        video_path: 原视频（提供画面）。
        background_path: 分离出来的伴奏音轨。
        dub_path: 目标语言配音音轨。
        output_path: 输出路径，扩展名决定音频编码。
        background_gain: 伴奏音量系数，1.0 为原样。

    Returns:
        None 表示成功；否则返回错误信息。
    """
    for path, label in ((video_path, "视频"), (background_path, "伴奏"), (dub_path, "配音")):
        if not Path(path).exists():
            return f"{label}文件不存在：{path}"

    output = Path(output_path)
    output.parent.mkdir(parents=True, exist_ok=True)
    ext = output.suffix.lower() or Path(video_path).suffix.lower()
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(video_path),
        "-i",
        str(background_path),
        "-i",
        str(dub_path),
        "-filter_complex",
        (
            f"[1:a]volume={background_gain:.3f}[bg];"
            "[bg][2:a]amix=inputs=2:duration=longest:normalize=0,apad[a]"
        ),
        "-map",
        "0:v:0",
        "-map",
        "[a]",
        "-c:v",
        "copy",
        *_AUDIO_CODEC_BY_EXT.get(ext, ["-c:a", "aac", "-b:a", "192k"]),
        "-shortest",
        "-map_metadata",
        "0",
    ]
    if ext in _FASTSTART_EXTENSIONS:
        cmd.extend(["-movflags", "+faststart"])
    cmd.append(str(output))
    return _run_ffmpeg(cmd, "合成配音视频")


def mix_audio_files(
    background_path: str,
    dub_path: str,
    output_path: str,
    background_gain: float = 1.0,
) -> Optional[str]:
    """纯音频媒体：把伴奏与配音混成一条音轨（没有画面）。"""
    for path, label in ((background_path, "伴奏"), (dub_path, "配音")):
        if not Path(path).exists():
            return f"{label}文件不存在：{path}"

    output = Path(output_path)
    output.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(background_path),
        "-i",
        str(dub_path),
        "-filter_complex",
        (
            f"[0:a]volume={background_gain:.3f}[bg];"
            "[bg][1:a]amix=inputs=2:duration=longest:normalize=0[a]"
        ),
        "-map",
        "[a]",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        str(output),
    ]
    return _run_ffmpeg(cmd, "合成配音音轨")


def replace_audio_track(
    video_path: str,
    audio_path: str,
    output_path: str,
    should_cancel: Optional[Callable[[], bool]] = None,
) -> Optional[str]:
    """替换视频文件里的音轨，写出一份新的视频文件。

    Args:
        video_path: 原视频路径（提供画面）。
        audio_path: 新音轨的音频路径。
        output_path: 输出路径，扩展名决定容器与音频编码。
        should_cancel: 可选取消检查，返回 True 时终止 ffmpeg 并抛 CancelledError。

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
    return _run_ffmpeg(cmd, "替换音频", should_cancel)
