"""说话人分离：用 CAM++ 声纹模型给每段语音打上说话人标签。

课节转换要把每个人的声音分别克隆，所以得先知道「这句话是谁说的」。

为什么不用 Qwen3-TTS 自带的 `ref_spk_embedding`：那是给 TTS 做条件的向量，
实测同一个人 0.982、不同人 0.976，几乎无法区分；CAM++ 在同人 0.69、异人 -0.08
的量级上，才够做聚类。

模型来自 ModelScope（26MB，CPU 可跑），首次使用自动下载到 MODELS_DIR/CAMPlus。
"""

import logging
import os
import threading
from typing import List, Optional

import numpy as np

from api.config import MODELS_DIR

logger = logging.getLogger(__name__)

MODEL_ID = "iic/speech_campplus_sv_zh-cn_16k-common"
MODEL_FILE = "campplus_cn_common.bin"
MODEL_DIR_NAME = "CAMPlus"

SAMPLE_RATE = 16000
EMBEDDING_SIZE = 192
# 余弦相似度阈值：同人 0.69、异人 -0.08，取中间偏同人侧，避免把一个人拆成多个人
SIMILARITY_THRESHOLD = 0.35
# 太短的片段声纹不稳（几百毫秒），低于这个时长不提取，继承相邻说话人
MIN_EMBED_SECONDS = 1.0
# 说话人上限：超过就归到最相似的那个，避免背景噪声被当成新说话人
MAX_SPEAKERS = 8
# 重叠检测：一句切成前后两半，相似度低于这个值就认为句内换了人/两人同时在说
OVERLAP_SIMILARITY_THRESHOLD = 0.5
MIN_OVERLAP_CHECK_SECONDS = 2.0

_model = None
_model_lock = threading.Lock()


def model_dir() -> str:
    return os.path.join(str(MODELS_DIR), MODEL_DIR_NAME)


def _ensure_model_files() -> str:
    """返回本地模型目录；缺失时从 ModelScope 下载。"""
    local = model_dir()
    bin_path = os.path.join(local, MODEL_FILE)
    if os.path.exists(bin_path):
        return local
    from modelscope.hub.snapshot_download import snapshot_download

    os.makedirs(local, exist_ok=True)
    logger.info("下载说话人声纹模型 %s -> %s", MODEL_ID, local)
    snapshot_download(MODEL_ID, local_dir=local)
    return local


def _get_model():
    """CAM++ 单例（CPU 推理：26MB 模型，单句几十毫秒，不值得抢 GPU）。"""
    global _model
    if _model is not None:
        return _model
    with _model_lock:
        if _model is None:
            import torch
            from modelscope.models.audio.sv.DTDNN import CAMPPlus

            local = _ensure_model_files()
            model = CAMPPlus(feat_dim=80, embedding_size=EMBEDDING_SIZE)
            state = torch.load(os.path.join(local, MODEL_FILE), map_location="cpu")
            if isinstance(state, dict) and "state_dict" in state:
                state = state["state_dict"]
            model.load_state_dict(state)
            model.eval()
            _model = model
            logger.info("说话人声纹模型已加载（CAM++）")
    return _model


def release_model() -> None:
    """释放模型（目前只用 CPU，主要是让空闲卸载有统一入口）。"""
    global _model
    with _model_lock:
        _model = None


def extract_embedding(audio: np.ndarray, sr: int) -> np.ndarray:
    """单段音频 → L2 归一化的 192 维声纹向量。"""
    import librosa
    import torch
    import torchaudio

    data = np.asarray(audio, dtype=np.float32).reshape(-1)
    if sr != SAMPLE_RATE:
        data = librosa.resample(data, orig_sr=sr, target_sr=SAMPLE_RATE)
    feat = torchaudio.compliance.kaldi.fbank(
        torch.from_numpy(data).unsqueeze(0),
        num_mel_bins=80,
        dither=0.0,
        sample_frequency=SAMPLE_RATE,
    )
    # 倒谱均值归一化：抵消录音设备/音量差异，这是 CAM++ 官方前处理的一部分
    feat = feat - feat.mean(dim=0, keepdim=True)
    with torch.no_grad():
        vec = _get_model()(feat.unsqueeze(0)).reshape(-1).float().numpy()
    return vec / (np.linalg.norm(vec) + 1e-9)


def assign_speakers(embeddings: List[Optional[np.ndarray]]) -> List[int]:
    """按时间顺序贪心聚类：与已有说话人中心够像就归入，否则新建一个。

    `embeddings` 里 None 表示该段太短没提声纹，直接继承前一句的说话人；
    开头就是 None 时归到 0 号。
    """
    centers: List[np.ndarray] = []
    counts: List[int] = []
    labels: List[int] = []
    last = 0

    for vec in embeddings:
        if vec is None:
            labels.append(last)
            continue

        best_index = -1
        best_score = -1.0
        for index, center in enumerate(centers):
            score = float(vec @ center)
            if score > best_score:
                best_index, best_score = index, score

        if best_index >= 0 and best_score >= SIMILARITY_THRESHOLD:
            counts[best_index] += 1
            # 增量平均后重新归一化，让中心随更多样本稳定下来
            center = (centers[best_index] * (counts[best_index] - 1) + vec) / counts[best_index]
            centers[best_index] = center / (np.linalg.norm(center) + 1e-9)
            label = best_index
        elif len(centers) < MAX_SPEAKERS:
            centers.append(vec.copy())
            counts.append(1)
            label = len(centers) - 1
        else:
            label = max(best_index, 0)

        labels.append(label)
        last = label

    return labels


def split_similarity(audio: np.ndarray, sr: int) -> Optional[float]:
    """把一段音频对半切开各取声纹，返回余弦相似度。

    同一个人前后两句相似度通常 > 0.5；明显偏低说明这半句里换了人，
    或者是两个人同时说话（重叠）。检测本身很便宜，CAM++ 单次几十毫秒。
    """
    half = len(audio) // 2
    if half <= 0:
        return None
    left = extract_embedding(audio[:half], sr)
    right = extract_embedding(audio[half:], sr)
    return float(left @ right)


def speaker_summary(labels: List[int]) -> str:
    """给进度文案用的简短统计，如「3 位说话人」。"""
    count = len(set(labels)) if labels else 0
    return f"{count} 位说话人"
