"""
Dubbing: mix multiple TTS segments onto a timeline by start time.
Used for subtitle/lyrics dubbing (each line at its start time).
"""

import io
import logging
from pathlib import Path
from typing import List, Sequence, Tuple

import numpy as np
import soundfile as sf

logger = logging.getLogger(__name__)


def _decode_wav(wav_bytes: bytes) -> Tuple[np.ndarray, int]:
    """Decode WAV bytes to (samples float32, sample_rate)."""
    buf = io.BytesIO(wav_bytes)
    data, sr = sf.read(buf, dtype="float32")
    if data.ndim == 2:
        data = data.mean(axis=1)
    return data, int(sr)


def _resample(audio: np.ndarray, orig_sr: int, target_sr: int) -> np.ndarray:
    """Resample audio to target_sr using librosa."""
    if orig_sr == target_sr:
        return audio
    import librosa
    return librosa.resample(audio, orig_sr=orig_sr, target_sr=target_sr)


def plan_slots(items: List[tuple], media_duration: float) -> List[Tuple[float, float]]:
    """给每句算它的时间格 (start, end)：最迟在下一句开始前结束。

    ``items`` 是过滤掉空译文后的 ``(cue_index, cue, text)`` 列表。长句（偶发的
    超长生成）若不裁，会叠到下一句上，末尾还会把音轨拖到视频之后。
    """
    slots: List[Tuple[float, float]] = []
    for pos, (_cue_index, cue, _text) in enumerate(items):
        start = float(cue["start"])
        end = float(cue["end"] or start)
        if pos + 1 < len(items):
            end = max(end, float(items[pos + 1][1]["start"]))
        if media_duration > start:
            end = min(end, media_duration)
        slots.append((start, max(end, start)))
    return slots


def mix_timeline(
    segments: List[Tuple[float, bytes, int] | Tuple[float, float, bytes, int]],
    target_sr: int = None,
) -> Tuple[bytes, int]:
    """
    Mix segments onto a single timeline.

    Supported segment tuple shapes:
    - (start_time_sec, wav_bytes, sample_rate)
    - (start_time_sec, end_time_sec, wav_bytes, sample_rate)
      When end_time_sec is provided, audio is hard-clipped to [start, end) to avoid overlap.

    Args:
        segments: List of tuples described above.
        target_sr: Target sample rate for output. If None, use the first segment's rate.

    Returns:
        (wav_bytes, sample_rate) of the mixed mono WAV.
    """
    if not segments:
        raise ValueError("segments must not be empty")

    decoded = []
    for seg in segments:
        if len(seg) == 3:
            start_sec, wav_bytes, sr = seg
            end_sec = None
        elif len(seg) == 4:
            start_sec, end_sec, wav_bytes, sr = seg
        else:
            raise ValueError("segment must be (start, wav, sr) or (start, end, wav, sr)")
        audio, _ = _decode_wav(wav_bytes)
        decoded.append((float(start_sec), end_sec, audio, int(sr)))

    if target_sr is None:
        target_sr = decoded[0][3]

    total_duration_sec = 0.0
    for start_sec, end_sec, audio, sr in decoded:
        if end_sec is not None and end_sec > start_sec:
            max_samples = int(round((end_sec - start_sec) * sr))
            if max_samples > 0:
                audio = audio[:max_samples]
            else:
                audio = np.zeros(0, dtype=np.float32)
        duration_sec = len(audio) / sr if sr > 0 else 0.0
        end_sec = start_sec + duration_sec
        if end_sec > total_duration_sec:
            total_duration_sec = end_sec

    total_samples = int(round(total_duration_sec * target_sr))
    buffer = np.zeros(total_samples, dtype=np.float32)

    for start_sec, clip_end_sec, audio, sr in decoded:
        if clip_end_sec is not None and clip_end_sec > start_sec:
            max_samples = int(round((clip_end_sec - start_sec) * sr))
            if max_samples <= 0:
                continue
            audio = audio[:max_samples]
        if sr != target_sr:
            audio = _resample(audio, sr, target_sr)
        start_sample = int(round(start_sec * target_sr))
        end_sample = start_sample + len(audio)
        if start_sample < 0:
            audio = audio[-start_sample:]
            start_sample = 0
        if end_sample > total_samples:
            audio = audio[: total_samples - start_sample]
            end_sample = total_samples
        buffer[start_sample:end_sample] += audio

    # Clip to avoid overflow when segments overlap
    buffer = np.clip(buffer, -1.0, 1.0)

    out = io.BytesIO()
    sf.write(out, buffer, target_sr, format="WAV")
    out.seek(0)
    return out.read(), target_sr


def mix_timeline_files(
    segments: Sequence[Tuple[float, "Path | str"]],
    target_sr: int = None,
) -> Tuple[bytes, int]:
    """Mix wav files onto a timeline by start time.

    配音记录的各行音频已各自落盘，拼接整段时按 (起始秒, 文件路径) 直接混音，
    每行仍按自己的起始时间对齐，不受前面各行实际语速影响。
    """
    items = []
    for start_sec, path in segments:
        wav_path = Path(path)
        if not wav_path.exists():
            raise FileNotFoundError(f"音频文件不存在: {wav_path}")
        sr = int(sf.info(str(wav_path)).samplerate)
        items.append((float(start_sec), wav_path.read_bytes(), sr))
    return mix_timeline(items, target_sr)


def concat_wav_files(paths: Sequence[Path | str]) -> Tuple[bytes, int]:
    """
    把多个 wav 文件按给定顺序首尾拼接成一条音频。

    用于「文本分段合成」：某一段重新生成后，手工把最新的各段音频重新拼成整段。
    同一模型各段采样率一致，直接拼接；万一不一致，按第一段的采样率重采样后再拼。
    """
    if not paths:
        raise ValueError("paths must not be empty")

    target_sr = 0
    audios: List[np.ndarray] = []
    for idx, item in enumerate(paths, start=1):
        path = Path(item)
        if not path.exists():
            raise FileNotFoundError(f"音频文件不存在: {path}")
        audio, sr = sf.read(str(path), dtype="float32")
        if audio.ndim == 2:
            audio = audio.mean(axis=1)
        if idx == 1:
            target_sr = int(sr)
        elif int(sr) != target_sr:
            audio = _resample(audio, int(sr), target_sr)
        audios.append(audio)

    merged = audios[0] if len(audios) == 1 else np.concatenate(audios)
    out = io.BytesIO()
    sf.write(out, merged, target_sr, format="WAV")
    out.seek(0)
    return out.read(), target_sr
