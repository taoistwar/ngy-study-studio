"""Qwen3-TTS model wrapper for text-to-speech synthesis."""

import io
import os
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any, List, Optional, Tuple, Union

import numpy as np
import soundfile as sf
from nb_log import get_logger

from api.config import MODELS_DIR

logger = get_logger(__name__, log_level_int=20)

# 模型路径配置 - 由 .env 的 MODELS_DIR 指定，未配置时回退到项目内 data/models（与 ASR 一致）
_BASE_MODEL_DIR = str(MODELS_DIR)

# 推理串行锁：接口改为在线程池/后台线程执行后，多个请求会并发调用本模块，
# 同时进 CUDA 会争抢显存与上下文（1.7B 模型已占约 9.5G/10G），故显式串行化。
# 用 RLock 是为了允许 generate_* 在持锁期间再进入 get_tts_* 加载模型。
_INFERENCE_LOCK = threading.RLock()

# 语速范围：模型本身没有语速参数，用 ffmpeg atempo 后处理实现（保持音高不变）
SPEED_MIN = 0.5
SPEED_MAX = 2.0


def inference_busy() -> bool:
    """当前是否有推理正在执行（用于给排队等待的任务提示，避免看起来像卡死）。"""
    # RLock 没有 locked()，这里用一次非阻塞 acquire 试探；同线程持锁时会重入，
    # 那正是「本线程在跑推理」的情况，对排队判断来说等同于不忙。
    if _INFERENCE_LOCK.acquire(blocking=False):
        _INFERENCE_LOCK.release()
        return False
    return True


def apply_speed_to_wav(wav_bytes: bytes, speed: float) -> bytes:
    """
    调整语速：ffmpeg 的 atempo 滤镜做时长伸缩，音高不变（适合语音）。
    speed < 1 变慢，> 1 变快；等于 1.0 时原样返回。
    """
    if abs(speed - 1.0) < 1e-6:
        return wav_bytes

    with tempfile.TemporaryDirectory(prefix="tts_speed_") as tmp_dir:
        src = Path(tmp_dir) / "in.wav"
        dst = Path(tmp_dir) / "out.wav"
        src.write_bytes(wav_bytes)
        proc = subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-i", str(src),
                "-filter:a", f"atempo={speed:.4f}",
                "-c:a", "pcm_s16le",
                str(dst),
            ],
            capture_output=True,
        )
        if proc.returncode != 0 or not dst.exists():
            detail = proc.stderr.decode("utf-8", errors="replace").strip()[-300:]
            raise RuntimeError(f"语速调整失败（ffmpeg）: {detail}")
        return dst.read_bytes()

# Lazy-loaded singletons
_tts_model = None
_tts_base_model = None
_tts_design_model = None
_MODEL_ID = "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice"
_BASE_MODEL_ID = "Qwen/Qwen3-TTS-12Hz-1.7B-Base"
_DESIGN_MODEL_ID = "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign"


def _get_local_model_path(model_id: str) -> str:
    """将 HuggingFace model_id 转为 data/models 下的本地路径."""
    return os.path.join(_BASE_MODEL_DIR, model_id.replace("/", os.sep))


def _is_model_downloaded(model_id: str) -> bool:
    """检查模型是否已下载到本地 data/models."""
    local_path = _get_local_model_path(model_id)
    if not os.path.exists(local_path):
        return False
    return (
        os.path.exists(os.path.join(local_path, "config.json"))
        or os.path.exists(os.path.join(local_path, "model.safetensors"))
        or os.path.exists(os.path.join(local_path, "pytorch_model.bin"))
    )


def _download_model(model_id: str, local_path: str) -> None:
    """从 HuggingFace Hub 下载模型到 data/models 下."""
    from huggingface_hub import snapshot_download

    logger.info(f"TTS 模型未在本地找到，开始下载: {model_id} -> {local_path}")
    snapshot_download(
        repo_id=model_id,
        local_dir=local_path,
        local_dir_use_symlinks=False,
        resume_download=True,
    )
    logger.info(f"TTS 模型下载完成: {model_id}")


def get_tts_model():
    """Get or create the CustomVoice TTS model singleton (lazy load on first use)."""
    global _tts_model
    if _tts_model is None:
        with _INFERENCE_LOCK:
            if _tts_model is None:
                try:
                    import torch
                    from qwen_tts import Qwen3TTSModel

                    local_path = _get_local_model_path(_MODEL_ID)
                    if not _is_model_downloaded(_MODEL_ID):
                        _download_model(_MODEL_ID, local_path)
                    device = "cuda:0" if torch.cuda.is_available() else "cpu"
                    logger.info(f"Loading TTS model from {local_path} on {device}...")
                    load_kwargs = {"device_map": device}
                    if device != "cpu":
                        load_kwargs["dtype"] = torch.bfloat16
                    _tts_model = Qwen3TTSModel.from_pretrained(local_path, **load_kwargs)
                    logger.info("TTS model loaded successfully")
                except Exception as e:
                    logger.exception(f"Failed to load TTS model: {e}")
                    raise
    return _tts_model


def get_tts_base_model():
    """Get or create the Base TTS model singleton for voice cloning (lazy load on first use)."""
    global _tts_base_model
    if _tts_base_model is None:
        with _INFERENCE_LOCK:
            if _tts_base_model is None:
                try:
                    import torch
                    from qwen_tts import Qwen3TTSModel

                    local_path = _get_local_model_path(_BASE_MODEL_ID)
                    if not _is_model_downloaded(_BASE_MODEL_ID):
                        _download_model(_BASE_MODEL_ID, local_path)
                    device = "cuda:0" if torch.cuda.is_available() else "cpu"
                    logger.info(f"Loading TTS Base model from {local_path} on {device}...")
                    load_kwargs = {"device_map": device}
                    if device != "cpu":
                        load_kwargs["dtype"] = torch.bfloat16
                    _tts_base_model = Qwen3TTSModel.from_pretrained(local_path, **load_kwargs)
                    logger.info("TTS Base model loaded successfully")
                except Exception as e:
                    logger.exception(f"Failed to load TTS Base model: {e}")
                    raise
    return _tts_base_model


def get_tts_design_model():
    """Get or create the VoiceDesign TTS model singleton (lazy load on first use)."""
    global _tts_design_model
    if _tts_design_model is None:
        with _INFERENCE_LOCK:
            if _tts_design_model is None:
                try:
                    import torch
                    from qwen_tts import Qwen3TTSModel

                    local_path = _get_local_model_path(_DESIGN_MODEL_ID)
                    if not _is_model_downloaded(_DESIGN_MODEL_ID):
                        _download_model(_DESIGN_MODEL_ID, local_path)
                    device = "cuda:0" if torch.cuda.is_available() else "cpu"
                    logger.info(f"Loading TTS VoiceDesign model from {local_path} on {device}...")
                    load_kwargs = {"device_map": device}
                    if device != "cpu":
                        load_kwargs["dtype"] = torch.bfloat16
                    _tts_design_model = Qwen3TTSModel.from_pretrained(local_path, **load_kwargs)
                    logger.info("TTS VoiceDesign model loaded successfully")
                except Exception as e:
                    logger.exception(f"Failed to load TTS VoiceDesign model: {e}")
                    raise
    return _tts_design_model


def generate_speech(
    text: str,
    speaker: str,
    language: str = "Chinese",
    instruct: Optional[str] = None,
    speed: float = 1.0,
) -> Tuple[bytes, int]:
    """
    Generate speech audio from text.

    Args:
        text: Input text to synthesize.
        speaker: Speaker id (e.g. Vivian, Serena, Uncle_Fu).
        language: Language name (Chinese, English, Auto, etc.).
        instruct: Optional natural language style instruction.
        speed: 语速倍率（SPEED_MIN~SPEED_MAX，1.0 为原始速度，变速保持音高）。

    Returns:
        Tuple of (wav_bytes, sample_rate).
    """
    with _INFERENCE_LOCK:
        model = get_tts_model()
        wavs, sr = model.generate_custom_voice(
            text=text,
            language=language,
            speaker=speaker,
            instruct=instruct or "",
        )
        # wavs is list of numpy arrays, sr is int
        buf = io.BytesIO()
        # Take first segment if multiple
        audio = wavs[0] if isinstance(wavs[0], np.ndarray) else np.array(wavs[0])
        sf.write(buf, audio, sr, format="WAV")
        wav_bytes = buf.getvalue()
    # 变速在锁外做（ffmpeg 子进程，不需要占用 GPU）
    return apply_speed_to_wav(wav_bytes, speed), int(sr)


# Qwen3 默认 temperature=0.9 会导致同一人每句听感/音色漂移，此处用较低温度作稳定默认值。
_DEFAULT_CLONE_GENERATE: dict[str, Any] = {
    "temperature": 0.35,
    "subtalker_temperature": 0.35,
    "top_p": 0.95,
    "do_sample": True,
    "repetition_penalty": 1.05,
}


def precompute_voice_clone_prompts(
    speaker_refs: dict[str, Tuple[str, str]],
    *,
    x_vector_only_mode: bool = False,
) -> dict[str, List[Any]]:
    """
    每位说话人只构建一次 voice-clone prompt，多句 TTS 复用，减少参考重编码与随机差异。
    x_vector_only_mode=True 时仅用语义向量锁音色，忽略 ref 文本的 ICL（更稳、略不自然）。
    """
    with _INFERENCE_LOCK:
        model = get_tts_base_model()
        out: dict[str, List[Any]] = {}
        for sp, (ref_path, ref_t) in speaker_refs.items():
            out[sp] = model.create_voice_clone_prompt(
                ref_audio=ref_path,
                ref_text=ref_t or "",
                x_vector_only_mode=x_vector_only_mode,
            )
        return out


def generate_speech_clone(
    text: str,
    language: str,
    ref_audio_path: str = "",
    ref_text: str = "",
    *,
    voice_clone_prompt: Optional[Union[List[Any], Any]] = None,
    x_vector_only_mode: bool = False,
    generate_overrides: Optional[dict[str, Any]] = None,
    speed: float = 1.0,
) -> Tuple[bytes, int]:
    """
    Generate speech using the Base model with a cloned voice (reference audio + transcript).

    Args:
        text: Input text to synthesize.
        language: Language name (Chinese, English, Auto, etc.).
        ref_audio_path: Path to reference audio file (e.g. 3-second clip).
        ref_text: Transcript of the reference audio.
        voice_clone_prompt: 由 create_voice_clone_prompt 预计算的结果，与 ref_audio 二选一传入。
        x_vector_only_mode: 未传 voice_clone_prompt 时，构建提示是否仅用 x-vector（与 precompute 一致时勿重复设）。
        generate_overrides: 覆盖默认的 temperature/top_p 等，合并进 model.generate。
        speed: 语速倍率（SPEED_MIN~SPEED_MAX，1.0 为原始速度，变速保持音高）。

    Returns:
        Tuple of (wav_bytes, sample_rate).
    """
    gen: dict[str, Any] = {**_DEFAULT_CLONE_GENERATE}
    if generate_overrides:
        gen.update(generate_overrides)

    with _INFERENCE_LOCK:
        model = get_tts_base_model()
        if voice_clone_prompt is not None:
            wavs, sr = model.generate_voice_clone(
                text=text,
                language=language,
                voice_clone_prompt=voice_clone_prompt,
                **gen,
            )
        else:
            wavs, sr = model.generate_voice_clone(
                text=text,
                language=language,
                ref_audio=ref_audio_path,
                ref_text=ref_text or "",
                x_vector_only_mode=x_vector_only_mode,
                **gen,
            )
        buf = io.BytesIO()
        audio = wavs[0] if isinstance(wavs[0], np.ndarray) else np.array(wavs[0])
        sf.write(buf, audio, sr, format="WAV")
        wav_bytes = buf.getvalue()
    # 变速在锁外做（ffmpeg 子进程，不需要占用 GPU）
    return apply_speed_to_wav(wav_bytes, speed), int(sr)


def generate_speech_design(
    text: str,
    language: str,
    instruct: str,
    speed: float = 1.0,
) -> Tuple[bytes, int]:
    """
    Generate speech using the VoiceDesign model with a natural language voice description.

    Args:
        text: Input text to synthesize.
        language: Language name (Chinese, English, Auto, etc.).
        instruct: Natural language description of the target voice (e.g. age, gender, style).
        speed: 语速倍率（SPEED_MIN~SPEED_MAX，1.0 为原始速度，变速保持音高）。

    Returns:
        Tuple of (wav_bytes, sample_rate).
    """
    with _INFERENCE_LOCK:
        model = get_tts_design_model()
        wavs, sr = model.generate_voice_design(
            text=text,
            language=language,
            instruct=instruct or "",
        )
        buf = io.BytesIO()
        audio = wavs[0] if isinstance(wavs[0], np.ndarray) else np.array(wavs[0])
        sf.write(buf, audio, sr, format="WAV")
        wav_bytes = buf.getvalue()
    # 变速在锁外做（ffmpeg 子进程，不需要占用 GPU）
    return apply_speed_to_wav(wav_bytes, speed), int(sr)
