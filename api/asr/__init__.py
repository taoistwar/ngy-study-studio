"""
ASR module for loading and using Qwen3-ASR models.
"""

import logging
import os

from api.config import MODELS_DIR
from api.gpu import GPU_LOCK, free_cuda_cache

# Set HuggingFace mirror endpoint before importing any HF-related modules
# This ensures downloads use the mirror if HF_ENDPOINT is set in environment
_hf_endpoint = os.environ.get("HF_ENDPOINT")
if _hf_endpoint:
    # Ensure the environment variable is set before any HF imports
    os.environ["HF_ENDPOINT"] = _hf_endpoint
else:
    # Default to hf-mirror.com for users in China (can be overridden by setting HF_ENDPOINT)
    os.environ["HF_ENDPOINT"] = os.environ.get("HF_ENDPOINT", "https://hf-mirror.com")

from dataclasses import dataclass, field
from typing import Optional, Tuple, List

import numpy as np
import soundfile as sf
import torch

from api.telemetry import get_tracer

logger = logging.getLogger(__name__)


@dataclass
class ASRResult:
    """Result from ASR transcription."""

    text: str
    language: Optional[str] = None
    segments: List[dict] = field(default_factory=list)


def _coerce_forced_align_items(time_stamps) -> List[tuple[str, float, float]]:
    """Turn ForcedAlignResult or iterable of items into (text, start_sec, end_sec)."""
    if time_stamps is None:
        return []
    if isinstance(time_stamps, dict):
        return []
    raw_items = getattr(time_stamps, "items", None)
    if raw_items is not None and not callable(raw_items):
        seq = list(raw_items)
    else:
        try:
            seq = list(time_stamps)
        except TypeError:
            return []
    rows: List[tuple[str, float, float]] = []
    for it in seq:
        if isinstance(it, dict):
            t = str(it.get("text", "") or "")
            st = float(it.get("start", it.get("start_time", 0)))
            et = float(it.get("end", it.get("end_time", st)))
        else:
            t = str(getattr(it, "text", "") or "")
            st = float(getattr(it, "start_time", getattr(it, "start", 0)))
            et = float(getattr(it, "end_time", getattr(it, "end", st)))
        rows.append((t, st, et))
    return rows


def _build_segments_from_forced_align(full_text: str, time_stamps) -> List[dict]:
    """
    Walk transcript and forced-align tokens in lockstep, then cut on punctuation.

    The aligner emits one item per CJK character or per Latin word. The previous
    implementation advanced one timestamp per string character, which desyncs on
    English words and can drop the entire tail (e.g. last sentence).
    """
    items = _coerce_forced_align_items(time_stamps)
    text = full_text or ""
    if not text.strip() or not items:
        return []

    delimiters = set("，。、,.!?；：")

    def flush(
        buf: List[str],
        cur_start: Optional[float],
        cur_end: Optional[float],
        out: List[dict],
    ) -> None:
        if not buf:
            return
        s = "".join(buf).strip()
        if s and cur_start is not None:
            ce = float(cur_end if cur_end is not None else cur_start)
            out.append({"text": s, "start": float(cur_start), "end": ce})

    segments: List[dict] = []
    buf: List[str] = []
    cur_start: Optional[float] = None
    cur_end: Optional[float] = None
    i = 0
    n = len(text)
    last_et = items[-1][2]

    for token_text, st, et in items:
        if not token_text:
            continue
        while i < n and text[i].isspace():
            buf.append(text[i])
            i += 1
        if i >= n:
            flush(buf, cur_start, cur_end, segments)
            buf, cur_start, cur_end = [], None, None
            segments.append({"text": token_text.strip(), "start": st, "end": et})
            continue

        pos = i if text.startswith(token_text, i) else text.find(token_text, i, min(n, i + max(len(token_text) * 3, 160)))
        if pos < 0:
            flush(buf, cur_start, cur_end, segments)
            buf, cur_start, cur_end = [], None, None
            segments.append({"text": token_text.strip(), "start": st, "end": et})
            continue

        if pos > i:
            buf.append(text[i:pos])
            i = pos

        if cur_start is None:
            cur_start = st
        cur_end = et
        buf.append(token_text)
        i += len(token_text)

        while i < n and text[i].isspace():
            buf.append(text[i])
            i += 1
        if i < n and text[i] in delimiters:
            buf.append(text[i])
            i += 1
            flush(buf, cur_start, cur_end, segments)
            buf, cur_start, cur_end = [], None, None

    flush(buf, cur_start, cur_end, segments)

    if i < n:
        tail = text[i:]
        if tail.strip():
            if segments:
                segments[-1]["text"] = (segments[-1]["text"] + tail).strip()
                segments[-1]["end"] = max(float(segments[-1]["end"]), float(last_et))
            else:
                segments.append({"text": tail.strip(), "start": float(items[0][1]), "end": float(last_et)})

    return [s for s in segments if s.get("text", "").strip()]


class ASRModel:
    """ASR Model wrapper for Qwen3-ASR."""

    _instance = None
    _model = None
    _current_model_name = None
    _current_with_forced_aligner = False

    @classmethod
    def release(cls) -> None:
        """释放 ASR（含强制对齐）模型占用的显存，下次推理会自动重新加载。

        必须在 GPU_LOCK 内执行，避免与正在跑的识别抢模型。RLock 可重入。

        注意：模型引用是 load_model 里 `self._model = ...` 赋的**实例**属性，
        只看类属性会「以为释放了、其实显存还在」，所以实例与类属性都要清掉。
        """
        with GPU_LOCK:
            instance = cls._instance
            if instance is None or instance._model is None:
                return
            instance._model = None
            instance._current_model_name = None
            instance._current_with_forced_aligner = False
            cls._model = None
            cls._current_model_name = None
            cls._current_with_forced_aligner = False
            free_cuda_cache()
            logger.info("已释放显存（ASR 模型 + 强制对齐），下次识别会重新加载")

    @classmethod
    def is_loaded(cls) -> bool:
        """模型是否已驻留显存（供空闲回收与界面展示判断）。"""
        instance = cls._instance
        return instance is not None and instance._model is not None

    # 模型路径配置 - 由 .env 的 MODELS_DIR 指定，未配置时回退到项目内 data/models
    _BASE_MODEL_DIR = str(MODELS_DIR)

    # HuggingFace 模型 ID 映射
    MODEL_CHOICES = {
        "Qwen3-ASR-1.7B": "Qwen/Qwen3-ASR-1.7B",
    }
    FORCED_ALIGNER_MODEL_ID = "Qwen/Qwen3-ForcedAligner-0.6B"

    # 本地模型缓存路径
    @classmethod
    def get_local_model_path(cls, model_id: str) -> str:
        """Get local model path from model ID."""
        # Convert model ID to local path (e.g., "Qwen/Qwen3-ASR-1.7B" -> "data/models/Qwen/Qwen3-ASR-1.7B")
        return os.path.join(cls._BASE_MODEL_DIR, model_id.replace("/", os.sep))

    @classmethod
    def is_model_downloaded(cls, model_id: str) -> bool:
        """Check if model is already downloaded locally."""
        local_path = cls.get_local_model_path(model_id)
        # Check for essential model files
        return os.path.exists(local_path) and (
            os.path.exists(os.path.join(local_path, "config.json")) or
            os.path.exists(os.path.join(local_path, "model.safetensors")) or
            os.path.exists(os.path.join(local_path, "pytorch_model.bin"))
        )

    def __new__(cls):
        if cls._instance is None:
            cls._instance = super().__new__(cls)
        return cls._instance

    def _download_model(self, model_id: str, local_path: str) -> None:
        """Download model from HuggingFace Hub to local path."""
        from huggingface_hub import snapshot_download

        logger.info("模型未在本地找到，开始下载: %s", model_id)
        logger.debug("下载目标路径: %s", local_path)
        logger.debug("使用镜像: %s", os.environ.get("HF_ENDPOINT", "https://huggingface.co"))

        try:
            snapshot_download(
                repo_id=model_id,
                local_dir=local_path,
                local_dir_use_symlinks=False,
                resume_download=True,
            )
            logger.info("模型下载完成: %s", model_id)
        except Exception as e:
            logger.exception("模型下载失败: %s", model_id)
            raise RuntimeError(f"Failed to download model {model_id}: {e}")

    def _free_vram_for_asr(self) -> None:
        """加载 ASR 模型前先释放其他侧模型显存。

        10G 卡上 TTS(1.7B)、流式识别引擎(vLLM，约 4GB) 与 ASR+强制对齐(1.7B+0.6B)
        不能同时驻留，任一残留都会让强制对齐模型加载失败（CUDA error: out of memory）。
        """
        # 流式识别引擎（vLLM）常驻显存，先释放（未加载时是空操作）
        try:
            from api.asr.streaming import release_streaming_engine

            release_streaming_engine()
        except Exception:
            pass
        try:
            from api.tts.model import release_tts_models
        except Exception:
            return
        release_tts_models()

    def load_model(
        self,
        model_name: str = "Qwen3-ASR-1.7B",
        with_forced_aligner: bool = False,
    ):
        """Load the ASR model. Set with_forced_aligner=True when needing timestamps (e.g. for LRC/SRT).

        If model is not found locally, it will be automatically downloaded from HuggingFace Hub.
        """
        if (
            self._model is not None
            and self._current_model_name == model_name
            and self._current_with_forced_aligner == with_forced_aligner
        ):
            return self._model

        model_id = self.MODEL_CHOICES.get(model_name)
        if not model_id:
            raise ValueError(f"Unknown model: {model_name}")

        # 加载期间独占 GPU：先释放 TTS 显存，避免 10G 卡上两套模型叠加导致 OOM
        with GPU_LOCK:
            if (
                self._model is not None
                and self._current_model_name == model_name
                and self._current_with_forced_aligner == with_forced_aligner
            ):
                return self._model

            self._free_vram_for_asr()

            logger.info(
                "正在加载 ASR 模型: %s%s",
                model_name,
                " (含时间戳对齐)" if with_forced_aligner else "",
            )
            logger.debug("模型ID: %s", model_id)
            logger.debug("HF_ENDPOINT: %s", os.environ.get("HF_ENDPOINT", "not set"))

            try:
                from qwen_asr import Qwen3ASRModel
            except ImportError:
                raise ImportError(
                    "qwen-asr is not installed. Please install it with: pip install qwen-asr"
                )

            # Check if model is downloaded locally
            local_model_path = self.get_local_model_path(model_id)
            if self.is_model_downloaded(model_id):
                logger.debug("使用本地模型: %s", local_model_path)
                model_path_to_load = local_model_path
            else:
                # Download model if not found locally
                self._download_model(model_id, local_model_path)
                model_path_to_load = local_model_path

            # Determine device and dtype
            if torch.cuda.is_available():
                device_map = "cuda:0"
                dtype = torch.bfloat16
            else:
                device_map = "cpu"
                dtype = torch.float32

            logger.debug("设备: %s, 数据类型: %s", device_map, dtype)

            load_kwargs: dict = {
                "dtype": dtype,
                "device_map": device_map,
                "max_inference_batch_size": 16,
                "max_new_tokens": 256,
            }
            if with_forced_aligner:
                # Check and download forced aligner model if needed
                aligner_local_path = self.get_local_model_path(self.FORCED_ALIGNER_MODEL_ID)
                if not self.is_model_downloaded(self.FORCED_ALIGNER_MODEL_ID):
                    self._download_model(self.FORCED_ALIGNER_MODEL_ID, aligner_local_path)
                load_kwargs["forced_aligner"] = aligner_local_path
                load_kwargs["forced_aligner_kwargs"] = dict(
                    dtype=dtype,
                    device_map=device_map,
                )

            with get_tracer(__name__).start_as_current_span(
                "model.load",
                attributes={
                    "model.name": model_name,
                    "model.id": model_id,
                    "model.device": device_map,
                    "model.with_forced_aligner": with_forced_aligner,
                },
            ):
                self._model = Qwen3ASRModel.from_pretrained(
                    model_path_to_load, **load_kwargs
                )
            self._current_model_name = model_name
            self._current_with_forced_aligner = with_forced_aligner
            logger.info("ASR 模型加载完成: %s", model_name)
            return self._model

    def transcribe_file(
        self,
        audio_path: str,
        model_name: str = "Qwen3-ASR-1.7B",
        language: Optional[str] = None,
        return_timestamps: bool = False,
    ) -> ASRResult:
        """Transcribe an audio file.

        Args:
            audio_path: Path to the audio file
            model_name: Name of the model to use
            language: Language hint (None for auto-detection)
            return_timestamps: Whether to return segment timestamps

        Returns:
            ASRResult with transcription text and detected language
        """
        # 整个「加载 + 推理」期间持有 GPU 锁：否则 TTS 可能同时加载模型抢显存，
        # 或者把我们刚加载的模型释放掉（见 release_asr_model / release_tts_models）。
        with GPU_LOCK:
            model = self.load_model(model_name, with_forced_aligner=return_timestamps)

            results = model.transcribe(
                audio=audio_path,
                language=language,
                return_time_stamps=return_timestamps,
            )

            segments: List[dict] = []
            if results and len(results) > 0:
                if return_timestamps and getattr(results[0], "time_stamps", None):
                    full_text = results[0].text if hasattr(results[0], "text") else ""
                    if full_text.strip():
                        segments = _build_segments_from_forced_align(full_text, results[0].time_stamps)
                return ASRResult(
                    text=results[0].text,
                    language=results[0].language
                    if hasattr(results[0], "language")
                    else None,
                    segments=segments,
                )
            return ASRResult(text="", language=None, segments=[])

    def transcribe_array(
        self,
        audio_array: np.ndarray,
        sample_rate: int,
        model_name: str = "Qwen3-ASR-1.7B",
        language: Optional[str] = None,
    ) -> ASRResult:
        """Transcribe audio from numpy array.

        Args:
            audio_array: Audio data as numpy array
            sample_rate: Sample rate of the audio
            model_name: Name of the model to use
            language: Language hint (None for auto-detection)

        Returns:
            ASRResult with transcription text
        """
        with GPU_LOCK:
            model = self.load_model(model_name)

        # Resample to 16kHz if needed
        if sample_rate != 16000:
            audio_array = self._resample_audio(audio_array, sample_rate, 16000)

        # Convert to float32 if needed
        if audio_array.dtype != np.float32:
            audio_array = audio_array.astype(np.float32)

        # Handle stereo by taking first channel
        if len(audio_array.shape) > 1:
            audio_array = audio_array[:, 0]

        with GPU_LOCK:
            results = model.transcribe(
                audio=audio_array,
                language=language,
            )

        if results and len(results) > 0:
            return ASRResult(
                text=results[0].text,
                language=results[0].language
                if hasattr(results[0], "language")
                else None,
            )
        return ASRResult(text="", language=None)

    def _resample_audio(
        self, audio: np.ndarray, orig_sr: int, target_sr: int
    ) -> np.ndarray:
        """Resample audio to target sample rate."""
        try:
            import torchaudio.transforms as T

            resampler = T.Resample(orig_sr, target_sr)
            return resampler(torch.from_numpy(audio)).numpy()
        except ImportError:
            # Fallback to linear interpolation
            duration = len(audio) / orig_sr
            new_length = int(duration * target_sr)
            return np.interp(
                np.linspace(0, len(audio) - 1, new_length),
                np.arange(len(audio)),
                audio,
            )


# Global instance
asr_model = ASRModel()


def release_asr_model() -> None:
    """释放 ASR（含强制对齐）模型显存，供 TTS 侧加载模型前调用。"""
    ASRModel.release()
