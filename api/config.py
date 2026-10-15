"""Runtime configuration, loaded from the project .env file."""

import os
from pathlib import Path

from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parent.parent
_ENV_FILE = PROJECT_ROOT / ".env"

if _ENV_FILE.exists():
    # override=True：用项目 .env 覆盖 shell 里残留的旧值，避免 401/403 仍用旧 KEY
    load_dotenv(_ENV_FILE, override=True)


def _resolve_models_dir() -> Path:
    """模型根目录：优先读 .env 的 MODELS_DIR，未配置时回退到项目内 data/models。"""
    raw = (os.environ.get("MODELS_DIR") or "").strip()
    if not raw:
        return PROJECT_ROOT / "data" / "models"
    path = Path(os.path.expandvars(os.path.expanduser(raw)))
    return path if path.is_absolute() else PROJECT_ROOT / path


# ASR / TTS 共用的模型根目录，其下按 HuggingFace repo id 组织：
#   <MODELS_DIR>/Qwen/Qwen3-ASR-1.7B、<MODELS_DIR>/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice ...
MODELS_DIR = _resolve_models_dir()
