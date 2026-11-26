"""Qwen3-TTS model wrapper for text-to-speech synthesis."""

import io
import logging
import os
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any, Callable, List, Optional, Tuple, Union

import numpy as np
import soundfile as sf

from api.config import MODELS_DIR
from api.gpu import GPU_LOCK, free_cuda_cache, gpu_busy, gpu_guard
from api.telemetry import get_tracer

logger = logging.getLogger(__name__)

# 模型路径配置 - 由 .env 的 MODELS_DIR 指定，未配置时回退到项目内 data/models（与 ASR 一致）
_BASE_MODEL_DIR = str(MODELS_DIR)

# 推理串行锁：与 ASR 共用的 GPU_LOCK（10G 卡装不下 TTS + ASR 两套模型，
# 同侧并发也只是排队，串行化能避免显存争抢与 CUDA 上下文损坏）。
# 用 RLock 是为了允许 generate_* 在持锁期间再进入 get_tts_* 加载模型。
_INFERENCE_LOCK = GPU_LOCK

# 语速范围：模型本身没有语速参数，用 ffmpeg atempo 后处理实现（保持音高不变）
SPEED_MIN = 0.5
SPEED_MAX = 2.0


def inference_busy() -> bool:
    """当前是否有推理正在执行（用于给排队等待的任务提示，避免看起来像卡死）。"""
    return gpu_busy()


def release_tts_models() -> None:
    """释放 TTS 模型占用的显存（ASR 需要显存时调用；下次合成会自动重新加载）。

    必须在 GPU_LOCK 内执行：既避免与正在跑的合成抢模型，也保证释放完后没有别的线程
    立刻又把它加载回来。RLock 可重入，已持锁的调用方直接调用即可。
    """
    global _tts_model, _tts_base_model, _tts_design_model
    with GPU_LOCK:
        held = [
            name
            for name, model in (
                ("custom_voice", _tts_model),
                ("base", _tts_base_model),
                ("design", _tts_design_model),
            )
            if model is not None
        ]
        if not held:
            return
        _tts_model = None
        _tts_base_model = None
        _tts_design_model = None
        free_cuda_cache()
        logger.info(f"已释放 TTS 模型显存（{', '.join(held)}），下次合成会重新加载")


def loaded_tts_models() -> List[str]:
    """当前驻留显存的 TTS 模型（中文名，供空闲回收与界面展示）。"""
    return [
        label
        for label, model in (
            ("语音合成（预置音色）", _tts_model),
            ("语音合成（音色克隆）", _tts_base_model),
            ("语音合成（音色设计）", _tts_design_model),
        )
        if model is not None
    ]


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


# ==================== 长文本分段合成 ====================
# Qwen3-TTS-1.7B 一次喂整篇长文本会出问题（漏字、后半段跑飞、音色漂移），
# 因此统一按 TTS_CHUNK_MAX_CHARS 字左右切成小段，逐段合成后再首尾拼成一条音频。
TTS_CHUNK_MAX_CHARS = 100

# 单段生成的 token 上限：12Hz 码率下 1024 token ≈ 85 秒音频，远大于 100 字所需的量，
# 既不会截断正常语句，又能挡住复读式无限生成（实测有句子卡 20 分钟）。
_TTS_MAX_NEW_TOKENS = 1024

# 长文本分段合成（逐段独立生成）用的「确定性」解码参数。
# 根因：每段都走一次独立的随机采样（do_sample=True），同一音色在每段的声学实现
# 都是一次新的随机抽样，段与段之间音色/语气漂移，首尾拼接后差异明显可闻。
# 关掉随机采样（do_sample 与 subtalker_dosample 都设 False）后，给定相同的音色条件，
# 声学实现稳定一致，跨段不再漂移。
# 注意 repetition_penalty 必须给足（实测 1.05 会退化）：贪心解码偶尔掉进「静音环」——
# 一句话还没说完就不再出声，只反复吐静音码直到 max_new_tokens，产出一段 81.84 秒、
# 后 78 秒全静音的音频（2026-11-26 记录 a573fef90811 里 25 段有 14 段如此）。
# 提到 1.3 后这些句子都能正常收尾，且仍是确定性解码，不影响跨段音色一致性。
# 只透传这几个通用参数，不传 subtalker_temperature 等克隆专用参数，避免模型版本差异导致 TypeError。
_TTS_DETERMINISTIC_GENERATE: dict[str, Any] = {
    "do_sample": False,
    "subtalker_dosample": False,
    "repetition_penalty": 1.3,
    "max_new_tokens": _TTS_MAX_NEW_TOKENS,
}

# 兜底：万一确定性解码仍然退化，用采样解码重试这一段（采样不会卡在静音环里，
# 代价是这一段的音色实现与相邻段略有差异，但总比整句没声音、文件长 80 秒好）。
_TTS_FALLBACK_GENERATE: dict[str, Any] = {
    "do_sample": True,
    "temperature": 0.9,
    "top_p": 1.0,
    "subtalker_dosample": True,
    "subtalker_temperature": 0.9,
    "repetition_penalty": 1.05,
    "max_new_tokens": _TTS_MAX_NEW_TOKENS,
}

# 设计音色「试听候选」用的采样参数：同一种子可复现，不同种子给出不同音色实现，便于挑选。
# 注意模型库不接收 seed 参数，随机性由调用方用 torch.manual_seed 控制全局 RNG。
_TTS_VARIANT_GENERATE: dict[str, Any] = {
    "do_sample": True,
    "temperature": 0.8,
    "top_p": 0.95,
    "subtalker_dosample": True,
    "subtalker_temperature": 0.8,
    "repetition_penalty": 1.05,
    "max_new_tokens": _TTS_MAX_NEW_TOKENS,
}

# max_chars 是目标值而不是硬上限：句子完整性优先。为了让一句话（或一个从句）不被拦腰断到下一段，
# 允许超到 SOFT_RATIO；过短的尾巴（一个词、半句话）宁可并回上一段，也不单独成段。
_TTS_CHUNK_SOFT_RATIO = 1.25

# 切分优先级：换行（行级硬边界）> 句末标点 > 句内标点 > 按长度硬切
_SENTENCE_END_CHARS = "。！？!?；;…"
# 句内断点只认标点，刻意不含空格：中英混排里的空格不是句子边界，
# 否则「…又求爷爷告奶奶地配 prompt。」会在空格处断开，把半句话甩到下一段
_CLAUSE_END_CHARS = "，,、：:）)】」』"


def _split_keep_separator(text: str, separators: str) -> List[str]:
    """按分隔符切分，分隔符保留在前一段末尾（原样拼回去不丢字符）。"""
    parts: List[str] = []
    buf = ""
    for ch in text:
        buf += ch
        if ch in separators:
            parts.append(buf)
            buf = ""
    if buf:
        parts.append(buf)
    return parts


def _hard_split(piece: str, max_chars: int) -> List[str]:
    """没有任何标点可断的超长片段：按长度硬切，尽量切在空格上，别把英文单词劈开。"""
    parts: List[str] = []
    rest = piece
    while len(rest) > max_chars:
        cut = max_chars
        space = rest.rfind(" ", 0, max_chars + 1)
        if space > max_chars // 2:
            cut = space + 1
        parts.append(rest[:cut])
        rest = rest[cut:]
    if rest:
        parts.append(rest)
    return parts


def _split_line_into_units(line: str, max_chars: int, soft_max: int) -> List[str]:
    """把一行文本切成「尽量完整」的单元：整句 > 从句 > 按长度硬切。"""
    if len(line) <= soft_max:
        return [line]

    units: List[str] = []
    for sentence in _split_keep_separator(line, _SENTENCE_END_CHARS):
        if not sentence.strip():
            continue
        if len(sentence) <= soft_max:
            units.append(sentence)
            continue
        for clause in _split_keep_separator(sentence, _CLAUSE_END_CHARS):
            if len(clause) <= soft_max:
                units.append(clause)
            else:
                units.extend(_hard_split(clause, max_chars))
    return units


def _pack_units(units: List[str], max_chars: int, soft_max: int, min_tail: int) -> List[str]:
    """把同一行内的单元贪心合并成不超过 max_chars 的段，过短的尾巴并回上一段。"""
    chunks: List[str] = []
    for unit in units:
        if not chunks:
            chunks.append(unit)
            continue
        merged_len = len(chunks[-1]) + len(unit)
        if merged_len <= max_chars:
            chunks[-1] += unit
        elif len(unit) <= min_tail and merged_len <= soft_max:
            # 尾巴太短：并回上一段，宁可这段略超长，也不要它单独成段
            chunks[-1] += unit
        else:
            chunks.append(unit)
    return chunks


def split_text_for_tts(text: str, max_chars: int = TTS_CHUNK_MAX_CHARS) -> List[str]:
    """
    把文本切成每段 max_chars 字左右的小段，供分段合成使用。

    切分规则（优先级由高到低）：
    1. **换行是硬边界**：一行（独立成行的短句、口播词）至少成一段，绝不与上一行/下一行混合；
    2. 行内优先整句成段（略超 max_chars 也保持整句，见 _TTS_CHUNK_SOFT_RATIO）；整句过长才在句内
       标点处切成从句，仍放不下才按长度硬切；
    3. 行内合并时，过短的尾巴并回上一段，避免把一句话的后半截（如「…配 prompt。」）单独甩成一段。
    """
    text = (text or "").strip()
    if not text:
        return []
    if "\n" not in text and len(text) <= max_chars:
        return [text]

    soft_max = max(max_chars, int(max_chars * _TTS_CHUNK_SOFT_RATIO))
    min_tail = max(8, max_chars // 6)

    chunks: List[str] = []
    for raw_line in text.split("\n"):
        line = raw_line.strip()
        if not line:
            continue
        chunks.extend(
            _pack_units(_split_line_into_units(line, max_chars, soft_max), max_chars, soft_max, min_tail)
        )
    # 只去掉段首空白：段尾空白是分段时留下的单词分隔符（英文），保留可避免拼接时把词粘在一起
    return [c.lstrip() for c in chunks if c.strip()]


def _concat_audio(audios: List[Any]) -> np.ndarray:
    """把分段音频首尾拼接（同一模型、同一采样率）。"""
    if not audios:
        raise RuntimeError("没有可拼接的音频片段")
    flat = [np.asarray(a, dtype=np.float32).reshape(-1) for a in audios]
    return flat[0] if len(flat) == 1 else np.concatenate(flat)


def _write_wav_bytes(audio: np.ndarray, sr: int) -> bytes:
    buf = io.BytesIO()
    sf.write(buf, audio, sr, format="WAV")
    return buf.getvalue()


# ==================== 退化音频（静音环）检测与兜底 ====================
# 正常一句话的收尾静音不到 0.3 秒；退化时尾部静音长达几十秒（见 _TTS_DETERMINISTIC_GENERATE 注释）。
_SILENCE_FRAME_SEC = 0.05
_VOICED_RMS_THRESHOLD = 1e-3
_DEGENERATE_TAIL_SEC = 3.0
_KEEP_TAIL_SEC = 0.3


def _voiced_end_sec(audio: Any, sr: int) -> float:
    """返回最后一个有声帧的结束时间（秒）；整段静音返回 0.0。

    用 50ms 帧 RMS 判断有声/静音，退化音频的尾巴是数字静音（RMS ~1e-4），
    与正常语音差两个数量级以上，阈值很好分。
    """
    if sr <= 0:
        return 0.0
    samples = np.asarray(audio, dtype=np.float32).reshape(-1)
    frame = max(int(sr * _SILENCE_FRAME_SEC), 1)
    usable = len(samples) - len(samples) % frame
    if usable <= 0:
        return 0.0
    rms = np.sqrt(np.mean(samples[:usable].reshape(-1, frame) ** 2, axis=1))
    voiced = np.flatnonzero(rms > _VOICED_RMS_THRESHOLD)
    if voiced.size == 0:
        return 0.0
    return (int(voiced[-1]) + 1) * frame / float(sr)


def _trim_tail_silence(
    audio: Any, sr: int, keep_sec: float = _KEEP_TAIL_SEC
) -> Tuple[Any, bool]:
    """裁掉尾部超长静音（模型退化时一直吐静音帧），返回 (音频, 是否裁剪过)。

    只有「收尾静音超过 _DEGENERATE_TAIL_SEC」才动手，正常语句的短暂停顿原样保留。
    """
    if sr <= 0:
        return audio, False
    total_sec = len(np.asarray(audio).reshape(-1)) / float(sr)
    voiced_end = _voiced_end_sec(audio, sr)
    if voiced_end <= 0.0 or total_sec - voiced_end <= _DEGENERATE_TAIL_SEC:
        return audio, False
    keep = max(int(round((voiced_end + keep_sec) * sr)), 1)
    return np.asarray(audio, dtype=np.float32).reshape(-1)[:keep], True


def _ensure_audible(audio: Any, sr: int, position: int, chunk: str) -> None:
    """整段静音说明这句根本没合成出来：直接报错，不要把无声文件当成功交付。"""
    if _voiced_end_sec(audio, sr) > 0.0:
        return
    raise RuntimeError(f"第 {position} 段语音合成为空（整段静音）：{chunk[:30]}")


def _synthesize_chunk_guarded(
    chunk: str,
    position: int,
    total: int,
    synthesize_one: Callable[[str], Tuple[Any, int]],
    synthesize_retry: Optional[Callable[[str], Tuple[Any, int]]] = None,
) -> Tuple[Any, int]:
    """合成一段并挡住「静音环」退化：先裁尾部超长静音，再尽量用采样解码重试一次。"""
    audio, sr = synthesize_one(chunk)
    audio, trimmed = _trim_tail_silence(audio, sr)
    _ensure_audible(audio, sr, position, chunk)
    if not trimmed:
        return audio, sr

    if synthesize_retry is None:
        logger.warning(
            "第 %d/%d 段合成退化（%.1fs 后是超长静音），已裁掉尾部静音：%r",
            position, total, _voiced_end_sec(audio, sr), chunk[:30],
        )
        return audio, sr

    logger.warning(
        "第 %d/%d 段合成退化（%.1fs 后是超长静音），改用采样解码重试：%r",
        position, total, _voiced_end_sec(audio, sr), chunk[:30],
    )
    retry_audio, retry_sr = synthesize_retry(chunk)
    retry_audio, retry_trimmed = _trim_tail_silence(retry_audio, retry_sr)
    if retry_trimmed:
        logger.warning("第 %d/%d 段重试后仍然退化，保留裁剪结果", position, total)
    _ensure_audible(retry_audio, retry_sr, position, chunk)
    return retry_audio, retry_sr


def _synthesize_by_chunks(
    text: str,
    synthesize_one: Callable[[str], Tuple[Any, int]],
    on_progress: Optional[Callable[[int, int], None]] = None,
    synthesize_retry: Optional[Callable[[str], Tuple[Any, int]]] = None,
) -> Tuple[np.ndarray, int]:
    """
    按段合成再拼接：`synthesize_one` 每次只收到不超过 TTS_CHUNK_MAX_CHARS 字的文本。

    逐段串行调用（不批量），避免多段同时进 CUDA —— 1.7B 模型显存已接近占满。
    on_progress(done, total) 用于把段进度透出给任务轮询。
    synthesize_retry 是退化段的兜底合成（一般是同一段改用采样解码），不传则只裁静音。
    """
    chunks = split_text_for_tts(text)
    if not chunks:
        raise ValueError("文本为空，无法合成")

    audios: List[np.ndarray] = []
    sr = 0
    for idx, chunk in enumerate(chunks, start=1):
        audio, sr = _synthesize_chunk_guarded(
            chunk, idx, len(chunks), synthesize_one, synthesize_retry
        )
        audios.append(audio)
        if on_progress is not None:
            on_progress(idx, len(chunks))
    return _concat_audio(audios), int(sr)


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


def _free_vram_for_tts() -> None:
    """加载 TTS 模型前先释放 ASR 与流式识别引擎的显存（10G 卡装不下多套模型，残留就会 OOM）。"""
    try:
        from api.asr.streaming import release_streaming_engine

        release_streaming_engine()
    except Exception:
        pass
    try:
        from api.asr import release_asr_model
    except Exception:
        return
    release_asr_model()


def get_tts_model():
    """Get or create the CustomVoice TTS model singleton (lazy load on first use)."""
    global _tts_model
    if _tts_model is None:
        with gpu_guard("model.load", model="tts_custom_voice"):
            if _tts_model is None:
                try:
                    import torch
                    from qwen_tts import Qwen3TTSModel

                    _free_vram_for_tts()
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
        with gpu_guard("model.load", model="tts_base"):
            if _tts_base_model is None:
                try:
                    import torch
                    from qwen_tts import Qwen3TTSModel

                    _free_vram_for_tts()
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
        with gpu_guard("model.load", model="tts_voice_design"):
            if _tts_design_model is None:
                try:
                    import torch
                    from qwen_tts import Qwen3TTSModel

                    _free_vram_for_tts()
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
    on_progress: Optional[Callable[[int, int], None]] = None,
) -> Tuple[bytes, int]:
    """
    Generate speech audio from text.

    Args:
        text: Input text to synthesize（超过 TTS_CHUNK_MAX_CHARS 会自动分段合成后拼接）.
        speaker: Speaker id (e.g. Vivian, Serena, Uncle_Fu).
        language: Language name (Chinese, English, Auto, etc.).
        instruct: Optional natural language style instruction.
        speed: 语速倍率（SPEED_MIN~SPEED_MAX，1.0 为原始速度，变速保持音高）。
        on_progress: 可选回调 on_progress(已合成段数, 总段数)。

    Returns:
        Tuple of (wav_bytes, sample_rate).
    """
    with gpu_guard("tts.synthesize", model="custom_voice"):
        model = get_tts_model()
        with get_tracer(__name__).start_as_current_span(
            "tts.synthesize",
            attributes={
                "tts.model": "custom_voice",
                "tts.voice": speaker,
                "tts.language": language,
                "tts.chars": len(text),
            },
        ) as span:
            def _synthesize_one(chunk: str, *, sampling: bool = False) -> Tuple[Any, int]:
                wavs, sr = model.generate_custom_voice(
                    text=chunk,
                    language=language,
                    speaker=speaker,
                    instruct=instruct or "",
                    **(_TTS_FALLBACK_GENERATE if sampling else _TTS_DETERMINISTIC_GENERATE),
                )
                # wavs is list of numpy arrays, sr is int
                return wavs[0], sr

            audio, sr = _synthesize_by_chunks(
                text,
                _synthesize_one,
                on_progress,
                synthesize_retry=lambda chunk: _synthesize_one(chunk, sampling=True),
            )
            wav_bytes = _write_wav_bytes(audio, sr)
            span.set_attribute(
                "tts.audio.duration_s",
                round(len(audio) / sr, 3) if sr else 0.0,
            )
    # 变速在锁外做（ffmpeg 子进程，不需要占用 GPU）
    return apply_speed_to_wav(wav_bytes, speed), int(sr)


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
    on_progress: Optional[Callable[[int, int], None]] = None,
) -> Tuple[bytes, int]:
    """
    Generate speech using the Base model with a cloned voice (reference audio + transcript).

    Args:
        text: Input text to synthesize（超过 TTS_CHUNK_MAX_CHARS 会自动分段合成后拼接）.
        language: Language name (Chinese, English, Auto, etc.).
        ref_audio_path: Path to reference audio file (e.g. 3-second clip).
        ref_text: Transcript of the reference audio.
        voice_clone_prompt: 由 create_voice_clone_prompt 预计算的结果，与 ref_audio 二选一传入。
        x_vector_only_mode: 未传 voice_clone_prompt 时，构建提示是否仅用 x-vector（与 precompute 一致时勿重复设）。
        generate_overrides: 覆盖默认的 temperature/top_p 等，合并进 model.generate。
        speed: 语速倍率（SPEED_MIN~SPEED_MAX，1.0 为原始速度，变速保持音高）。
        on_progress: 可选回调 on_progress(已合成段数, 总段数)。

    Returns:
        Tuple of (wav_bytes, sample_rate).
    """
    gen: dict[str, Any] = {**_TTS_DETERMINISTIC_GENERATE}
    if generate_overrides:
        gen.update(generate_overrides)

    with gpu_guard("tts.synthesize", model="base"):
        model = get_tts_base_model()
        with get_tracer(__name__).start_as_current_span(
            "tts.synthesize",
            attributes={
                "tts.model": "base",
                "tts.language": language,
                "tts.chars": len(text),
                "tts.x_vector_only": x_vector_only_mode,
            },
        ) as span:
            def _synthesize_one(chunk: str, *, sampling: bool = False) -> Tuple[Any, int]:
                # 同一段 voice clone 提示在所有分段间复用，保证音色一致；
                # 退化段重试时换成采样解码（generate_overrides 优先于确定性参数）。
                params = {**gen, **(_TTS_FALLBACK_GENERATE if sampling else {})}
                if voice_clone_prompt is not None:
                    wavs, sr = model.generate_voice_clone(
                        text=chunk,
                        language=language,
                        voice_clone_prompt=voice_clone_prompt,
                        **params,
                    )
                else:
                    wavs, sr = model.generate_voice_clone(
                        text=chunk,
                        language=language,
                        ref_audio=ref_audio_path,
                        ref_text=ref_text or "",
                        x_vector_only_mode=x_vector_only_mode,
                        **params,
                    )
                return wavs[0], sr

            audio, sr = _synthesize_by_chunks(
                text,
                _synthesize_one,
                on_progress,
                synthesize_retry=lambda chunk: _synthesize_one(chunk, sampling=True),
            )
            wav_bytes = _write_wav_bytes(audio, sr)
            span.set_attribute(
                "tts.audio.duration_s",
                round(len(audio) / sr, 3) if sr else 0.0,
            )
    # 变速在锁外做（ffmpeg 子进程，不需要占用 GPU）
    return apply_speed_to_wav(wav_bytes, speed), int(sr)


def generate_speech_design(
    text: str,
    language: str,
    instruct: str,
    speed: float = 1.0,
    on_progress: Optional[Callable[[int, int], None]] = None,
) -> Tuple[bytes, int]:
    """
    Generate speech using the VoiceDesign model with a natural language voice description.

    Args:
        text: Input text to synthesize（超过 TTS_CHUNK_MAX_CHARS 会自动分段合成后拼接）.
        language: Language name (Chinese, English, Auto, etc.).
        instruct: Natural language description of the target voice (e.g. age, gender, style).
        speed: 语速倍率（SPEED_MIN~SPEED_MAX，1.0 为原始速度，变速保持音高）。
        on_progress: 可选回调 on_progress(已合成段数, 总段数)。

    Returns:
        Tuple of (wav_bytes, sample_rate).
    """
    with gpu_guard("tts.synthesize", model="voice_design"):
        model = get_tts_design_model()
        with get_tracer(__name__).start_as_current_span(
            "tts.synthesize",
            attributes={
                "tts.model": "voice_design",
                "tts.language": language,
                "tts.chars": len(text),
            },
        ) as span:
            def _synthesize_one(chunk: str, *, sampling: bool = False) -> Tuple[Any, int]:
                wavs, sr = model.generate_voice_design(
                    text=chunk,
                    language=language,
                    instruct=instruct or "",
                    **(_TTS_FALLBACK_GENERATE if sampling else _TTS_DETERMINISTIC_GENERATE),
                )
                return wavs[0], sr

            audio, sr = _synthesize_by_chunks(
                text,
                _synthesize_one,
                on_progress,
                synthesize_retry=lambda chunk: _synthesize_one(chunk, sampling=True),
            )
            wav_bytes = _write_wav_bytes(audio, sr)
            span.set_attribute(
                "tts.audio.duration_s",
                round(len(audio) / sr, 3) if sr else 0.0,
            )
    # 变速在锁外做（ffmpeg 子进程，不需要占用 GPU）
    return apply_speed_to_wav(wav_bytes, speed), int(sr)


def generate_speech_design_variant(
    text: str,
    language: str,
    instruct: str,
    seed: int,
    speed: float = 1.0,
    on_progress: Optional[Callable[[int, int], None]] = None,
) -> Tuple[bytes, int]:
    """
    设计音色的一次「候选试听」（采样）：同一 seed 可复现，不同 seed 给出不同音色实现，便于挑选。

    模型库的 generate 不接收 seed，所以随机性由调用方用 ``torch.manual_seed`` 控制全局 RNG。
    每个分片都用同一个 seed 起点，保证整段在该 seed 下确定性可复现。
    """
    import torch

    with gpu_guard("tts.synthesize", model="voice_design"):
        model = get_tts_design_model()
        with get_tracer(__name__).start_as_current_span(
            "tts.synthesize",
            attributes={
                "tts.model": "voice_design",
                "tts.language": language,
                "tts.chars": len(text),
                "tts.seed": seed,
            },
        ) as span:
            def _synthesize_one(chunk: str, *, sampling: bool = False) -> Tuple[Any, int]:
                # 同一 seed 起点：整段在这个 seed 下可复现，不同 seed 才是不同候选；
                # 退化重试换个 seed，避免又抽回同一条静音轨迹。
                torch.manual_seed(seed + 1 if sampling else seed)
                wavs, sr = model.generate_voice_design(
                    text=chunk,
                    language=language,
                    instruct=instruct or "",
                    **_TTS_VARIANT_GENERATE,
                )
                return wavs[0], sr

            audio, sr = _synthesize_by_chunks(
                text,
                _synthesize_one,
                on_progress,
                synthesize_retry=lambda chunk: _synthesize_one(chunk, sampling=True),
            )
            wav_bytes = _write_wav_bytes(audio, sr)
            span.set_attribute(
                "tts.audio.duration_s",
                round(len(audio) / sr, 3) if sr else 0.0,
            )
    # 变速在锁外做（ffmpeg 子进程，不需要占用 GPU）
    return apply_speed_to_wav(wav_bytes, speed), int(sr)
