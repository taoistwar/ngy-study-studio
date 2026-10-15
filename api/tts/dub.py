"""
Dubbing: mix multiple TTS segments onto a timeline by start time.
Used for subtitle/lyrics dubbing (each line at its start time).
"""

import io
from typing import List, Tuple

import numpy as np
import soundfile as sf
from nb_log import get_logger

logger = get_logger(__name__, log_level_int=20)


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
