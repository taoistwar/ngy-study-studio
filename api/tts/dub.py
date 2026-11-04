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


# 时间格放不下的长句先加速（保持音高），最多压到 2 倍；仍超出才硬裁
_MAX_STRETCH_RATIO = 2.0
_STRETCH_MIN_SLOT_SEC = 0.2


def _fit_audio_to_slot(audio: np.ndarray, sr: int, slot_sec: float) -> np.ndarray:
    """让一段配音尽量完整落进自己的时间格，减少「齐尾切断」丢字。"""
    if slot_sec <= 0 or sr <= 0 or audio.size == 0:
        return audio
    duration_sec = len(audio) / sr
    if duration_sec <= slot_sec * 1.02:
        return audio
    ratio = min(_MAX_STRETCH_RATIO, duration_sec / slot_sec)
    if slot_sec >= _STRETCH_MIN_SLOT_SEC and audio.size >= 2048:
        try:
            import librosa
            audio = librosa.effects.time_stretch(
                audio.astype(np.float32), rate=float(ratio)
            )
        except Exception as exc:  # 极短/异常音频回退为硬裁，不让整条配音失败
            logger.debug("时间格变速失败，改为硬裁: %s", exc)
    return audio[: max(0, int(round(slot_sec * sr)))]


def plan_slots(items: List[tuple], media_duration: float) -> List[Tuple[float, float]]:
    """给每句算它的时间格 (start, end)：最迟在下一句开始前结束。

    ``items`` 是过滤掉空译文后的 ``(cue_index, cue, text)`` 列表。长句（偶发的
    超长生成）若不裁，会叠到下一句上，末尾还会把音轨拖到视频之后。
    中间每句都占到下一句起始为止：空隙可以占满，重叠则夹紧，两种情况都不会叠句。
    """
    slots: List[Tuple[float, float]] = []
    for pos, (_cue_index, cue, _text) in enumerate(items):
        start = max(0.0, float(cue["start"]))
        end = max(float(cue["end"] or start), start)
        if pos + 1 < len(items):
            end = max(start, float(items[pos + 1][1]["start"]))
        if media_duration is not None and media_duration >= 0 and media_duration > start:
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

    fitted = []
    total_duration_sec = 0.0
    for start_sec, end_sec, audio, sr in decoded:
        if end_sec is not None and float(end_sec) <= float(start_sec):
            # 零/负时长格：整段不混入，也不能把它的起始时间算进总时长
            continue
        if end_sec is not None:
            slot_sec = float(end_sec) - float(start_sec)
            audio = _fit_audio_to_slot(audio, sr, slot_sec)
        fitted.append((start_sec, end_sec, audio, sr))
        duration_sec = len(audio) / sr if sr > 0 else 0.0
        seg_end_sec = start_sec + duration_sec
        if seg_end_sec > total_duration_sec:
            total_duration_sec = seg_end_sec

    total_samples = int(round(total_duration_sec * target_sr))
    buffer = np.zeros(total_samples, dtype=np.float32)

    for start_sec, clip_end_sec, audio, sr in fitted:
        if clip_end_sec is not None and clip_end_sec <= start_sec:
            continue
        if sr != target_sr:
            audio = _resample(audio, sr, target_sr)
        if clip_end_sec is not None:
            # 重采样后按目标采样率再裁一次，确保不越出时间格
            max_samples = int(round((clip_end_sec - start_sec) * target_sr))
            audio = audio[: max(0, max_samples)]
        start_sample = int(round(start_sec * target_sr))
        if start_sample < 0:
            audio = audio[-start_sample:]  # 负起始时间：丢掉落在 0 之前的部分
            start_sample = 0
        end_sample = start_sample + len(audio)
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
    segments: Sequence[tuple],
    target_sr: int = None,
) -> Tuple[bytes, int]:
    """Mix wav files onto a timeline by start time.

    配音记录的各行音频已各自落盘，拼接整段时按 (起始秒, 文件路径) 直接混音，
    每行仍按自己的起始时间对齐，不受前面各行实际语速影响。
    也接受 (起始秒, 结束秒, 文件路径)：结束秒用来把长句裁进自己的时间格，避免叠句。
    """
    items = []
    for seg in segments:
        if len(seg) == 2:
            start_sec, path = seg
            end_sec = None
        elif len(seg) == 3:
            start_sec, end_sec, path = seg
        else:
            raise ValueError("segment must be (start, path) or (start, end, path)")
        wav_path = Path(path)
        if not wav_path.exists():
            raise FileNotFoundError(f"音频文件不存在: {wav_path}")
        sr = int(sf.info(str(wav_path)).samplerate)
        if end_sec is None:
            items.append((float(start_sec), wav_path.read_bytes(), sr))
        else:
            items.append((float(start_sec), float(end_sec), wav_path.read_bytes(), sr))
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
