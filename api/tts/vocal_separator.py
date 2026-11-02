"""人声/伴奏分离：用 demucs (htdemucs) 把原音轨拆成「人声」和「伴奏」。

配音时保留伴奏（背景音乐、音效、环境声），只把人声换成目标语言，
避免换轨后整段背景音乐消失。

权重首次使用从 dl.fbaipublicfiles.com 下载（约 80MB），缓存到 torch hub 目录。
"""

import logging
import threading
from pathlib import Path
from typing import Optional

import numpy as np
import soundfile as sf

logger = logging.getLogger(__name__)

MODEL_NAME = "htdemucs"
# 分离时保留的非人声分量（drums/bass/other）合并成伴奏
VOCAL_STEM = "vocals"

_model = None
_model_lock = threading.Lock()


def _get_model():
    """demucs 单例；只加载网络结构，device 由调用方决定。"""
    global _model
    if _model is not None:
        return _model
    with _model_lock:
        if _model is None:
            from demucs.pretrained import get_model

            logger.info("加载人声分离模型 %s…", MODEL_NAME)
            _model = get_model(MODEL_NAME)
            _model.eval()
    return _model


def release_model() -> None:
    """释放模型：分离很占显存，用完就让位给识别/合成。"""
    global _model
    with _model_lock:
        _model = None
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:  # pragma: no cover - 清理失败不影响主流程
        pass


def _load_stereo(path: Path, target_sr: int) -> "np.ndarray":
    """读取音频并转成 demucs 需要的 (2, T) 立体声。"""
    import librosa

    data, sr = sf.read(str(path), dtype="float32", always_2d=True)
    mono = data.mean(axis=1) if data.shape[1] > 1 else data[:, 0]
    if sr != target_sr:
        mono = librosa.resample(mono.astype(np.float32), orig_sr=sr, target_sr=target_sr)
    return np.stack([mono, mono]).astype(np.float32)


def separate_accompaniment(
    audio_path: str,
    output_path: str,
    *,
    device: Optional[str] = None,
) -> str:
    """去掉人声，输出伴奏 wav，返回输出路径。

    输入应是原媒体的音轨（建议 44.1k，保留高频给伴奏用）。
    """
    import torch
    from demucs.apply import apply_model

    model = _get_model()
    target_sr = int(getattr(model, "samplerate", 44100))
    wav = _load_stereo(Path(audio_path), target_sr)

    if device is None:
        device = "cuda" if torch.cuda.is_available() else "cpu"
    model.to(device)

    tensor = torch.from_numpy(wav).unsqueeze(0).to(device)
    logger.info("开始分离人声/伴奏：%.1f 秒音频，device=%s", wav.shape[1] / target_sr, device)
    with torch.no_grad():
        separated = apply_model(model, tensor, device=device, progress=False)[0]

    stems = dict(zip(model.sources, separated))
    no_vocals = sum(stem for name, stem in stems.items() if name != VOCAL_STEM)
    # demucs 输出是 [-1,1] 的 float，直接写 wav
    sf.write(str(output_path), no_vocals.cpu().numpy().T, target_sr)
    logger.info("伴奏已写出：%s", output_path)
    return output_path
