"""Study Studio MCP server：把本地 TTS 能力以 MCP 工具暴露给 MCP 客户端。

三个工具：
- ``list_voices``：列出所有可用音色（内置/克隆/设计）。
- ``text_to_speech``：把文本合成为语音音频，返回生成的音频文件。
- ``get_file``：根据文件路径（或文件管理里的文件 id）读取文件内容。

模型位置复用：合成走 ``api.tts.model``，其导入时即读取 ``api.config.MODELS_DIR``，
因此与 Web 端 offline-tts 页面用的是同一份 ``.env``、同一模型目录
（``<MODELS_DIR>/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice`` 等）。MCP 进程在本进程内
直接加载模型，不依赖后端在运行，但会与后端各自占一份显存（二者互斥）。

运行方式：
- stdio（默认，本地 MCP 客户端如 Claude Desktop 直接以子进程拉起）：
      uv run python mcp/server.py
      uv run python mcp/server.py --transport stdio
- SSE（常驻 HTTP 服务，供远程/多客户端连接，默认 127.0.0.1:8000，挂载 /sse）：
      uv run python mcp/server.py --transport sse
      uv run python mcp/server.py --transport sse --host 0.0.0.0 --port 8000
- streamable-http（默认挂载 /mcp）：
      uv run python mcp/server.py --transport streamable-http

传输方式也可用环境变量 MCP_TRANSPORT（及 MCP_HOST / MCP_PORT）控制。
"""

from __future__ import annotations

import base64
import logging
import mimetypes
import os
import sys
import time
import uuid
from mimetypes import guess_type
from pathlib import Path
from typing import Optional

# 让 `import api.*` 能找到项目根（mcp/ 的上级目录）
PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from mcp.server.fastmcp import FastMCP  # noqa: E402

logger = logging.getLogger(__name__)

# 生成音频的落盘目录（可用环境变量覆盖；data/ 已在 .gitignore）
_DEFAULT_OUTPUT_DIR = PROJECT_ROOT / "data" / "mcp" / "tts"

# 默认音色：薇薇安（内置音色 id 为 Vivian）
DEFAULT_VOICE = "薇薇安"

# 语速合法范围，与 api/tts/model.py 保持一致
SPEED_MIN = 0.5
SPEED_MAX = 2.0

# 读取文件返回内容时的体积上限，避免大文件撑爆 MCP 响应
MAX_FILE_SIZE = 50 * 1024 * 1024


mcp = FastMCP(
    "study-studio-tts",
    instructions=(
        "Study Studio 本地语音合成服务。提供「列出音色 / 文本转语音 / 获取文件」三个工具："
        "先调用 list_voices 拿到可用音色，再用 text_to_speech 合成音频并拿到文件路径，"
        "最后用 get_file 按路径取回文件内容。"
    ),
)


def _get_output_dir() -> Path:
    raw = (os.environ.get("MCP_TTS_OUTPUT_DIR") or "").strip()
    out = Path(raw).expanduser() if raw else _DEFAULT_OUTPUT_DIR
    out.mkdir(parents=True, exist_ok=True)
    return out


def _resolve_voice(name_or_id: str):
    """按 id（精确）或名称（包含）解析音色；找不到返回 None。"""
    from api.db.file_manager import get_db

    target = (name_or_id or "").strip() or DEFAULT_VOICE
    db = get_db()
    voices = db.list_tts_voices()

    lowered = target.lower()
    for voice in voices:
        if voice.id.lower() == lowered:
            return voice
    for voice in voices:
        if lowered in voice.name.lower():
            return voice
    return None


def _synthesize(text: str, voice, language: str, speed: float):
    """按音色类型分派到对应的 TTS 生成函数，返回 (wav_bytes, sample_rate)。"""
    from api.tts.model import (
        generate_speech,
        generate_speech_clone,
        generate_speech_design,
    )

    if voice.type == "builtin":
        return generate_speech(
            text=text, speaker=voice.id, language=language, speed=speed
        )
    if voice.type == "designed":
        instruct = getattr(voice, "instruct", None) or ""
        return generate_speech_design(
            text=text, language=language, instruct=instruct, speed=speed
        )
    # 克隆音色：需要参考音频文件存在
    from api.db.file_manager import get_db

    db = get_db()
    ref_file = db.get_file(voice.ref_audio_file_id) if voice.ref_audio_file_id else None
    if not ref_file:
        raise RuntimeError("该克隆音色的参考音频文件不存在，无法合成")
    ref_path = db.get_full_file_path(ref_file.file_path)
    if not ref_path or not Path(ref_path).exists():
        raise RuntimeError("该克隆音色的参考音频文件已丢失，无法合成")
    return generate_speech_clone(
        text=text,
        language=language,
        ref_audio_path=str(ref_path),
        ref_text=voice.ref_text or "",
        speed=speed,
    )


def _save_output(wav_bytes: bytes, voice_id: str) -> Path:
    out_dir = _get_output_dir()
    stamp = int(time.time() * 1000)
    fname = f"tts_{voice_id}_{stamp}_{uuid.uuid4().hex[:6]}.wav"
    path = out_dir / fname
    path.write_bytes(wav_bytes)
    return path


@mcp.tool()
def list_voices() -> dict:
    """列出所有可用的 TTS 音色（内置 / 克隆 / 设计），结构与 Web 端「音色管理」页一致。

    返回音色列表，每项包含：id、name、type、ref_audio_file_id、ref_text、instruct、
    created_at；克隆音色额外带 ref_audio_missing（参考音频已被删除时为 true，合成会失败）。
    默认合成音色为「薇薇安」（id: Vivian）。
    调用 text_to_speech 时可用这里返回的 id 或 name 作为 voice 参数。
    """
    from api.db.file_manager import get_db

    db = get_db()
    voices = db.list_tts_voices()
    payload = []
    for v in voices:
        item = {
            "id": v.id,
            "name": v.name,
            "type": v.type,
            "ref_audio_file_id": v.ref_audio_file_id,
            "ref_text": v.ref_text,
            "instruct": getattr(v, "instruct", None),
            "created_at": v.created_at,
        }
        # 克隆音色的参考音频被删时，合成会失败，提前在列表里标出（与 Web 端一致）
        if v.type == "cloned":
            ref = v.ref_audio_file_id
            item["ref_audio_missing"] = not ref or db.get_file(ref) is None
        payload.append(item)
    return {"voices": payload, "default_voice": DEFAULT_VOICE}


@mcp.tool()
def text_to_speech(
    text: str,
    voice: str = DEFAULT_VOICE,
    language: str = "Chinese",
    speed: float = 1.0,
) -> dict:
    """语音合成：把文本合成为语音音频，返回生成的音频文件。

    Args:
        text: 要合成的文本（必填）。超过约 100 字会自动分段合成后拼接。
        voice: 音色名称或 id，默认「薇薇安」。可用 list_voices 查询全部音色。
        language: 语言，默认 Chinese（内置中文音色用 Chinese；英文/日文/韩文音色对应 English/Japanese/Korean）。
        speed: 语速倍率，0.5~2.0，1.0 为原始速度（变速保持音高）。

    Returns:
        成功: {"success": True, "file_path": ..., "voice": {...}, "language": ...,
               "duration_seconds": ..., "sample_rate": ..., "file_size_bytes": ...}
        失败: {"success": False, "error": "错误信息"}
    """
    try:
        if not text or not text.strip():
            return {"success": False, "error": "文本不能为空"}

        if not SPEED_MIN <= speed <= SPEED_MAX:
            return {
                "success": False,
                "error": f"语速需在 {SPEED_MIN}~{SPEED_MAX} 之间（1.0 为原始速度）",
            }

        resolved = _resolve_voice(voice)
        if resolved is None:
            from api.db.file_manager import get_db

            available = [
                {"id": v.id, "name": v.name, "type": v.type}
                for v in get_db().list_tts_voices()
            ]
            return {
                "success": False,
                "error": f"未找到音色「{voice}」，请先用 list_voices 查看可用音色",
                "available_voices": available,
            }

        logger.info(
            "MCP 语音合成：voice=%s text=%d字 language=%s speed=%.2f",
            resolved.id,
            len(text),
            language,
            speed,
        )
        wav_bytes, sample_rate = _synthesize(
            text.strip(), resolved, language, speed
        )

        path = _save_output(wav_bytes, resolved.id)

        import soundfile as sf

        duration = None
        try:
            duration = round(float(sf.info(str(path)).duration), 3)
        except Exception:  # noqa: BLE001 - 时长只是辅助信息，失败不影响返回
            duration = None

        return {
            "success": True,
            "file_path": str(path),
            "voice": {
                "id": resolved.id,
                "name": resolved.name,
                "type": resolved.type,
            },
            "language": language,
            "duration_seconds": round(duration, 3),
            "sample_rate": int(sample_rate),
            "file_size_bytes": path.stat().st_size,
        }
    except Exception as exc:  # noqa: BLE001 - 统一转成工具返回，不让 MCP 调用方看到异常栈
        logger.exception("MCP 语音合成失败：%s", exc)
        return {"success": False, "error": f"{type(exc).__name__}: {exc}"}


@mcp.tool()
def get_file(path: str) -> dict:
    """根据文件路径（或文件管理里的文件 id）获取文件内容。

    常用于取回 text_to_speech 生成的音频，或读取文件管理中的任意文件。
    出于安全，仅允许读取项目根目录（PROJECT_ROOT）内的文件；传入文件 id 时会
    走文件管理库按 id 取到真实路径。超过 50MB 的文件会被拒绝，避免撑爆响应。

    Args:
        path: 服务器本地绝对/相对路径，或文件管理库中的文件 id
              （text_to_speech 返回的 file_path 可直接传入）。

    Returns:
        {"success": True, "name": ..., "size": ..., "mime_type": ..., "content_base64": ...}
        或 {"success": False, "error": ...}
    """
    try:
        resolved: Optional[Path] = None

        # 1) 先当文件系统路径处理，限制在项目根目录内
        candidate = Path(path)
        if not candidate.is_absolute():
            candidate = PROJECT_ROOT / candidate
        candidate = candidate.resolve()
        root = PROJECT_ROOT.resolve()
        if candidate.is_file() and (root in candidate.parents or candidate == root):
            resolved = candidate

        # 2) 否则当文件管理库里的 id 处理
        if resolved is None:
            try:
                from api.db.file_manager import get_db

                db = get_db()
                rec = db.get_file(path)
                if rec is not None:
                    full = db.get_full_file_path(rec.file_path)
                    if full and Path(full).exists():
                        resolved = Path(full)
            except Exception:  # noqa: BLE001 - id 解析失败就当作路径无效
                resolved = None

        if resolved is None or not resolved.is_file():
            return {"success": False, "error": f"文件不存在或不在允许目录内：{path}"}

        size = resolved.stat().st_size
        if size > MAX_FILE_SIZE:
            return {
                "success": False,
                "error": f"文件过大（{size} 字节，超过 {MAX_FILE_SIZE} 字节上限）",
            }

        data = resolved.read_bytes()
        mime, _ = guess_type(str(resolved))
        return {
            "success": True,
            "name": resolved.name,
            "size": len(data),
            "mime_type": mime or "application/octet-stream",
            "content_base64": base64.b64encode(data).decode("ascii"),
        }
    except Exception as exc:  # noqa: BLE001
        logger.exception("MCP 获取文件失败：%s", exc)
        return {"success": False, "error": f"{type(exc).__name__}: {exc}"}


def _entrypoint() -> None:
    import argparse

    # 日志统一走 stderr + 文件，避免污染 stdio 的 JSON-RPC 流
    from api.telemetry import setup_logging

    setup_logging()

    parser = argparse.ArgumentParser(description="Study Studio TTS MCP server")
    parser.add_argument(
        "--transport",
        default=os.environ.get("MCP_TRANSPORT", "stdio"),
        choices=["stdio", "sse", "streamable-http"],
        help="MCP 传输方式（默认 stdio）",
    )
    parser.add_argument(
        "--host",
        default=os.environ.get("MCP_HOST", "127.0.0.1"),
        help="SSE / streamable-http 监听地址（默认 127.0.0.1）",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("MCP_PORT", "8000")),
        help="SSE / streamable-http 监听端口（默认 8000）",
    )
    args = parser.parse_args()

    if args.transport in ("sse", "streamable-http"):
        mcp.settings.host = args.host
        mcp.settings.port = args.port

    mcp.run(transport=args.transport)


if __name__ == "__main__":
    _entrypoint()
