"""
视频译制程序 —— 翻译 + 配音

功能：
  1. 对视频语音做 ASR 识别（带时间戳）
  2. 说话人分离（多人区分）
  3. LLM 翻译为目标语言
  4. 用原始音色做目标语言配音（声音克隆）
  5. 输出带配音声道 + 双语字幕的视频

支持两种译制模式：
  --target zh  将非中文视频译制为中文（默认）
  --target en  将非英文视频译制为英文

可指定已生成的双语 SRT，跳过 ASR/翻译/写 SRT，仅做说话人分离+配音+封装（见 --srt）。

用法：
  python lesson.py input_video.mp4 [--target zh|en] [--output out.mp4]
                                    [--no-dub] [--no-subtitle]
                                    [--srt 已有双语.srt] [--model MODEL] [--num-speakers N]
                                    [--tts-timeout SEC] [--no-tts-qc]
                                    [--tts-qc-retry N] [--tts-qc-asr-timeout SEC]
                                    [--tts-qc-ratio R] [--tts-qc-cer C]
                                    [--tts-x-vector-only] [--tts-clone-temp T]
"""

from __future__ import annotations

import argparse
import difflib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import warnings
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import httpx

# ---------------------------------------------------------------------------
# Environment — load .env before any heavy imports
# ---------------------------------------------------------------------------

_project_root = Path(__file__).resolve().parent

_env_file = _project_root / ".env"
if _env_file.exists():
    from dotenv import load_dotenv

    # override=True：用项目 .env 覆盖当前 shell 里残留的旧 KEY，避免 401/403 仍用旧值
    load_dotenv(_env_file, override=True)

OPENAI_BASE_URL = os.environ.get("OPENAI_BASE_URL", "")
OPENAI_API_KEY = os.environ.get("OPENAI_API_KEY", "")
DEFAULT_LLM_MODEL = os.environ.get("OPENAI_LLM_MODEL", "openai/gpt-4o")

TRANSLATE_BATCH_SIZE = 12
TTS_SEGMENT_TIMEOUT_SEC = 120
TTS_QC_ENABLED = True
TTS_QC_MAX_RETRY = 2  # 总尝试次数 = 1 + retry
TTS_QC_ASR_TIMEOUT_SEC = 90
TTS_QC_RATIO_THRESHOLD = 0.62
TTS_QC_CER_THRESHOLD = 0.45
# TTS 音色稳定：Qwen3 默认可高达 0.9 的 temperature，多句会飘；与 model 内默认 0.35 对齐
TTS_X_VECTOR_ONLY = False
TTS_CLONE_TEMPERATURE: Optional[float] = None

# 目标语言配置
TARGET_LANG_CONFIG = {
    "zh": {
        "name": "简体中文",
        "tts_language": "Chinese",
        "iso639": "chi",
        "suffix": "cn",
        "detect_codes": ("zh", "chinese", "mandarin", "cn"),
    },
    "en": {
        "name": "English",
        "tts_language": "English",
        "iso639": "eng",
        "suffix": "en",
        "detect_codes": ("en", "english"),
    },
}

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _has_cjk(s: str) -> bool:
    return any("\u4e00" <= c <= "\u9fff" for c in (s or ""))


def _segment_tts_text(seg: dict, target_lang: str) -> str:
    """
    对一条字幕段，按目标语选择用于 TTS 的文本（优先含目标语内容的一行）。

    外置 SRT 若行顺序为「中/英」与约定（原文+译文）相反，仅靠 translated 会念成英语。
    """
    t = (seg.get("translated") or "").strip()
    s = (seg.get("text") or "").strip()
    if target_lang == "zh":
        if _has_cjk(t) and not _has_cjk(s):
            return t
        if _has_cjk(s) and not _has_cjk(t):
            return s
        if _has_cjk(t):
            return t
        if _has_cjk(s):
            return s
        return t or s
    if target_lang == "en":
        if t and not _has_cjk(t) and _has_cjk(s):
            return t
        if s and not _has_cjk(s) and _has_cjk(t):
            return s
        if t and not _has_cjk(t):
            return t
        if s and not _has_cjk(s):
            return s
        return t or s
    return t or s


def _ref_text_for_speaker_clone(seg: dict, target_lang: str) -> str:
    """
    与参考原声对应的转写：译制为中文时选「原语」行（通常英文），以匹配切片里的真实发音。
    """
    t = (seg.get("translated") or "").strip()
    s = (seg.get("text") or "").strip()
    if target_lang == "zh":
        if _has_cjk(t) and not _has_cjk(s):
            return s
        if _has_cjk(s) and not _has_cjk(t):
            return t
        if not _has_cjk(s) and _has_cjk(t):
            return s
        if not _has_cjk(t) and _has_cjk(s):
            return t
        return s or t
    if target_lang == "en":
        if t and not _has_cjk(t) and _has_cjk(s):
            return t
        if s and not _has_cjk(s) and _has_cjk(t):
            return s
        return t or s
    return s or t


def _log(step: str, msg: str) -> None:
    print(f"[{step}] {msg}", flush=True)


def _check_ffmpeg() -> None:
    if shutil.which("ffmpeg") is None:
        sys.exit("错误：找不到 ffmpeg，请先安装 ffmpeg 并确保其在 PATH 中。")
    if shutil.which("ffprobe") is None:
        sys.exit("错误：找不到 ffprobe，请先安装 ffmpeg 并确保其在 PATH 中。")


def _ffprobe_video_info(video_path: str) -> dict:
    """ffprobe: duration (秒), has_video, has_audio。"""
    r = subprocess.run(
        [
            "ffprobe", "-v", "error",
            "-show_entries", "stream=codec_type",
            "-show_entries", "format=duration",
            "-of", "json",
            video_path,
        ],
        capture_output=True, text=True,
    )
    if r.returncode != 0:
        _log("预检", f"ffprobe 失败: {r.stderr or r.stdout or ''}"[-2000:])
        r.check_returncode()
    data = json.loads(r.stdout or "{}")
    streams = data.get("streams") or []
    types = {s.get("codec_type") for s in streams if isinstance(s, dict)}
    try:
        dur = float((data.get("format") or {}).get("duration") or 0.0)
    except (TypeError, ValueError):
        dur = 0.0
    return {
        "duration": dur,
        "has_video": "video" in types,
        "has_audio": "audio" in types,
    }


# ---------------------------------------------------------------------------
# 启动前预检
# ---------------------------------------------------------------------------


def preflight(
    video_path: str,
    *,
    subtitles_in: Optional[str],
    do_dub: bool,
    will_need_source_audio: bool = True,
) -> dict:
    """
    在抽音频/加在前尽量检查环境与输入。

    当 subtitles_in 有值时解析并校验双语 SRT，并返回 srt_cues 供主流程复用，避免读两次文件。

    Returns:
        含: video_duration, has_video, has_audio, srt_cues (list or None)
    """
    _check_ffmpeg()
    if not os.path.isfile(video_path):
        sys.exit(f"错误：视频文件不存在: {video_path}")
    if not os.access(video_path, os.R_OK):
        sys.exit(f"错误：无权限读取视频文件: {video_path}")

    vinfo = _ffprobe_video_info(os.path.abspath(video_path))
    if not vinfo["has_video"]:
        sys.exit("错误：该文件不包含可识别的视频流。")

    need_asr = not (subtitles_in and subtitles_in.strip())
    if will_need_source_audio and (need_asr or do_dub) and not vinfo["has_audio"]:
        sys.exit("错误：视频无音轨。当前流程需要音轨以抽音频（ASR 或配音用参考原声）。")

    srt_cues: Optional[List[dict]] = None
    if subtitles_in and str(subtitles_in).strip():
        s_path = os.path.abspath(subtitles_in.strip())
        if not os.path.isfile(s_path):
            sys.exit(f"错误：字幕文件不存在: {s_path}")
        if not os.access(s_path, os.R_OK):
            sys.exit(f"错误：无权限读字幕: {s_path}")
        from api.utils.subtitle_parser import (
            read_and_validate_srt_bilingual,
            srt_duration_mismatch_message,
        )
        _log("预检", f"使用外置双臂字幕: {s_path} …")
        srt_cues = read_and_validate_srt_bilingual(s_path)
        w = srt_duration_mismatch_message(
            srt_cues, float(vinfo.get("duration") or 0.0), margin_sec=2.0
        )
        if w:
            _log("预检", w)
    else:
        if not (OPENAI_BASE_URL and OPENAI_API_KEY):
            sys.exit(
                "错误：未在 .env 中配置 OPENAI_BASE_URL 和 OPENAI_API_KEY。"
                "自动生成字幕/翻译需调用 LLM。若已有人类字幕，请使用 --srt 指定文件。"
            )

    if do_dub:
        try:
            import torch
            if torch.cuda.is_available():
                _log("预检", "检测到 CUDA，TTS/ASR 等将优先使用 GPU。")
            else:
                _log("预检", "未检测到可用 CUDA，TTS/ASR 将使用 CPU（较慢，仅提示）。")
        except ImportError:
            _log("预检", "无法导入 torch，大模型将依赖后续实际加载时的情况。")

    return {
        "video_duration": vinfo.get("duration") or 0.0,
        "has_video": vinfo.get("has_video", False),
        "has_audio": vinfo.get("has_audio", False),
        "srt_cues": srt_cues,
    }


def _run_subprocess_or_raise(cmd: list, step: str) -> None:
    """执行命令；失败时打印 stderr 再抛出，便于排错。"""
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        _log(step, f"命令失败: {' '.join(cmd)}")
        if r.stderr:
            _log(step, f"stderr: {r.stderr[-6000:]}")
        r.check_returncode()


def _single_speaker_diarization(duration_sec: float):
    """无 pyannote 或分析失败时：整段视为同一说话人。"""
    from pyannote.core import Annotation, Segment

    ann = Annotation()
    if duration_sec > 0:
        ann[Segment(0, duration_sec)] = "SPEAKER_00"
    return ann


# ---------------------------------------------------------------------------
# Step 1  提取音频
# ---------------------------------------------------------------------------


def extract_audio(video_path: str, tmp_dir: str) -> str:
    """从视频中提取 16kHz 单声道 WAV 音频。"""
    wav_path = os.path.join(tmp_dir, "audio_16k.wav")
    cmd = [
        "ffmpeg", "-y", "-i", video_path,
        "-vn", "-acodec", "pcm_s16le", "-ar", "16000", "-ac", "1",
        wav_path,
    ]
    _run_subprocess_or_raise(cmd, "Step1")
    _log("Step1", f"音频提取完成 → {wav_path}")
    return wav_path


# ---------------------------------------------------------------------------
# Step 2  ASR 语音识别
# ---------------------------------------------------------------------------


def transcribe(wav_path: str):
    """用 Qwen3-ASR + ForcedAligner 识别并返回带时间戳的段落。"""
    from api.asr import asr_model

    _log("Step2", "正在加载 ASR 模型并识别 ...")
    result = asr_model.transcribe_file(
        wav_path,
        return_timestamps=True,
    )
    _log("Step2", f"识别完成，语言={result.language}，段落数={len(result.segments)}")
    return result


# ---------------------------------------------------------------------------
# Step 3  说话人分离
# ---------------------------------------------------------------------------


def diarize(wav_path: str, num_speakers: Optional[int] = None):
    """用 pyannote.audio 进行说话人分离。无 token / 拉取失败 / 推理失败时回退为单说话人。"""
    import numpy as np
    import soundfile as sf
    import torch

    # 用 soundfile 预加载，避免走 torchcodec 读文件（部分环境 libnvrtc / torchcodec 不兼容会失败）
    data, sample_rate = sf.read(wav_path, dtype="float32")
    if data.ndim == 2:
        data = np.mean(data, axis=1)
    duration_sec = float(len(data)) / float(sample_rate)

    hf_token = (os.environ.get("HF_TOKEN", "") or "").strip() or None
    if not hf_token:
        _log("Step3", "未设置 HF_TOKEN（或需在 huggingface.co 对 pyannote 模型点 Accept），使用单说话人回退。")
        return _single_speaker_diarization(duration_sec)

    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", message=".*torchcodec.*", category=UserWarning)
        from pyannote.audio import Pipeline  # 延后导入，避免无 token 时整页 torchcodec 提示

    _log("Step3", "正在加载说话人分离模型 ...")
    old_ep = os.environ.get("HF_ENDPOINT")
    # Gated 模型在 hf-mirror 上常 403，拉取时改用官方 API
    try:
        if old_ep:
            os.environ.pop("HF_ENDPOINT", None)
        try:
            pipeline = Pipeline.from_pretrained(
                "pyannote/speaker-diarization-3.1",
                token=hf_token,
            )
        except TypeError:
            pipeline = Pipeline.from_pretrained(
                "pyannote/speaker-diarization-3.1",
                use_auth_token=hf_token,
            )
    except Exception as e:
        _log("Step3", f"无法加载说话人模型 ({e!r})，使用单说话人回退。")
        if old_ep is not None:
            os.environ["HF_ENDPOINT"] = old_ep
        return _single_speaker_diarization(duration_sec)
    finally:
        if old_ep is not None and os.environ.get("HF_ENDPOINT") != old_ep:
            os.environ["HF_ENDPOINT"] = old_ep

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    pipeline = pipeline.to(device)

    waveform = torch.from_numpy(np.ascontiguousarray(data)).float().unsqueeze(0)
    if device.type == "cuda":
        waveform = waveform.to(device)
    audio_in = {"waveform": waveform, "sample_rate": sample_rate}

    _log("Step3", "正在分析说话人 ...")
    kwargs = {}
    if num_speakers is not None:
        kwargs["num_speakers"] = num_speakers
    try:
        diarization = pipeline(audio_in, **kwargs)
    except Exception as e:
        _log("Step3", f"说话人分析失败 ({e!r})，使用单说话人回退。")
        return _single_speaker_diarization(duration_sec)

    speakers = set()
    for _, _, speaker in diarization.itertracks(yield_label=True):
        speakers.add(speaker)
    _log("Step3", f"说话人分离完成，检测到 {len(speakers)} 位说话人: {sorted(speakers)}")
    return diarization


# ---------------------------------------------------------------------------
# Step 4  合并 ASR + 说话人
# ---------------------------------------------------------------------------


def assign_speakers_to_segments(segments: List[dict], diarization) -> List[dict]:
    """为每个带 start/end 的时段分配说话人（取与 diarization 时间重叠最大者）。"""
    dia_turns = [
        (turn.start, turn.end, speaker)
        for turn, _, speaker in diarization.itertracks(yield_label=True)
    ]
    for seg in segments:
        seg_start = float(seg["start"])
        seg_end = float(seg["end"])
        best_speaker, max_overlap = "SPEAKER_00", 0.0
        for t_start, t_end, speaker in dia_turns:
            overlap = min(seg_end, t_end) - max(seg_start, t_start)
            if overlap > max_overlap:
                best_speaker = speaker
                max_overlap = overlap
        seg["speaker"] = best_speaker
    return segments


def assign_speakers(asr_segments: List[dict], diarization) -> List[dict]:
    """为每个 ASR 段落分配说话人标签（取时间重叠最大的说话人）。"""
    assign_speakers_to_segments(asr_segments, diarization)
    _log("Step4", f"说话人标签分配完成，共 {len(asr_segments)} 段")
    return asr_segments


# ---------------------------------------------------------------------------
# Step 5  LLM 翻译
# ---------------------------------------------------------------------------


def _translate_batch_llm(
    base_url: str,
    api_key: str,
    model: str,
    line_texts: List[str],
    source_lang: str,
    target_lang_name: str,
) -> List[str]:
    """调用 LLM 将一批句子翻译为目标语言。"""
    from api.llm.client import chat_completion

    input_block = "\n".join(line_texts)
    user_content = (
        f"你是一名专业翻译。将以下{source_lang}句子翻译成{target_lang_name}。\n"
        "要求：只输出翻译结果，每句一行，与输入顺序严格一致；"
        "不要输出序号、时间戳或任何解释。\n\n"
        f"输入（每行一句）：\n{input_block}"
    )
    try:
        result = chat_completion(
            base_url=base_url,
            api_key=api_key,
            model=model,
            messages=[{"role": "user", "content": user_content}],
            max_tokens=4096,
            temperature=0.3,
            timeout=300.0,
        )
    except httpx.HTTPStatusError as e:
        st = e.response.status_code
        _log("Step5", f"LLM 返回 HTTP {st}。响应片段: {(e.response.text or '')[:500]}")
        sys.exit(
            f"LLM 翻译 API 失败（HTTP {st}）。请检查 .env 中 OPENAI_BASE_URL、OPENAI_API_KEY 是否有效，"
            f"并确认 {base_url!r} 上所选模型有权限。返回 401/403 多为密钥、代理或模型名错误。"
        )
    result = re.sub(r"<think>.*?</think>", "", result, flags=re.DOTALL)
    out_lines = [s.strip() for s in result.strip().split("\n") if s.strip()]
    while len(out_lines) < len(line_texts):
        out_lines.append("")
    return out_lines[: len(line_texts)]


def translate_segments(
    segments: List[dict],
    source_lang: str,
    model: str,
    target_lang_name: str,
) -> List[dict]:
    """批量翻译所有段落，将翻译结果写入 seg['translated']。"""
    if not OPENAI_BASE_URL or not OPENAI_API_KEY:
        sys.exit("错误：未设置 OPENAI_BASE_URL 和 OPENAI_API_KEY，请在 .env 中配置。")

    total = len(segments)
    for i in range(0, total, TRANSLATE_BATCH_SIZE):
        batch = segments[i : i + TRANSLATE_BATCH_SIZE]
        line_texts = [seg["text"] for seg in batch]
        _log("Step5", f"翻译中 {i+1}~{min(i+TRANSLATE_BATCH_SIZE, total)}/{total} ...")
        translations = _translate_batch_llm(
            OPENAI_BASE_URL, OPENAI_API_KEY, model, line_texts,
            source_lang, target_lang_name,
        )
        for seg, trans in zip(batch, translations):
            seg["translated"] = trans

    _log("Step5", f"翻译完成，共 {total} 段")
    return segments


# ---------------------------------------------------------------------------
# Step 6  双语 SRT 字幕
# ---------------------------------------------------------------------------


def _fmt_srt_ts(seconds: float) -> str:
    h = int(seconds // 3600)
    m = int((seconds % 3600) // 60)
    s = int(seconds % 60)
    ms = int((seconds % 1) * 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def write_bilingual_srt(segments: List[dict], output_path: str) -> None:
    """生成双语 SRT 字幕（原文 + 译文）。"""
    with open(output_path, "w", encoding="utf-8") as f:
        for idx, seg in enumerate(segments):
            start = seg["start"]
            end = seg["end"]
            original = seg.get("text", "").strip()
            translated = seg.get("translated", "").strip()
            f.write(f"{idx + 1}\n")
            f.write(f"{_fmt_srt_ts(start)} --> {_fmt_srt_ts(end)}\n")
            if translated and original:
                f.write(f"{original}\n{translated}\n\n")
            else:
                f.write(f"{original or translated}\n\n")
    _log("Step6", f"双语字幕已写入 → {output_path}")


# ---------------------------------------------------------------------------
# Step 7  提取每位说话人的参考音频
# ---------------------------------------------------------------------------


def extract_speaker_references(
    wav_path: str,
    segments: List[dict],
    tmp_dir: str,
    target_lang: str = "zh",
) -> Dict[str, Tuple[str, str]]:
    """
    为每位说话人选一段 3~10 秒的清晰片段作为声音克隆参考。

    返回 {speaker_id: (ref_wav_path, ref_text)}。ref_text 为与参考原声同语种的转写。
    """
    speaker_segs: Dict[str, List[dict]] = {}
    for seg in segments:
        sp = seg.get("speaker", "SPEAKER_00")
        speaker_segs.setdefault(sp, []).append(seg)

    refs: Dict[str, Tuple[str, str]] = {}
    for speaker, segs in speaker_segs.items():
        best = None
        for seg in sorted(segs, key=lambda s: s["end"] - s["start"], reverse=True):
            dur = seg["end"] - seg["start"]
            if 3.0 <= dur <= 10.0:
                best = seg
                break
        if best is None:
            best = max(segs, key=lambda s: s["end"] - s["start"])

        ref_path = os.path.join(tmp_dir, f"ref_{speaker}.wav")
        start = max(0.0, best["start"] - 0.1)
        duration = best["end"] - best["start"] + 0.2
        _run_subprocess_or_raise(
            [
                "ffmpeg", "-y", "-i", wav_path,
                "-ss", str(start), "-t", str(duration),
                "-acodec", "pcm_s16le", "-ar", "16000", "-ac", "1",
                ref_path,
            ],
            "Step7",
        )
        refs[speaker] = (ref_path, _ref_text_for_speaker_clone(best, target_lang))

    _log("Step7", f"已提取 {len(refs)} 位说话人的参考音频")
    return refs


# ---------------------------------------------------------------------------
# Step 8  TTS 声音克隆配音
# ---------------------------------------------------------------------------


def _fit_tts_audio_to_window(
    wav_bytes: bytes,
    sample_rate: int,
    window_sec: float,
) -> Tuple[bytes, int, float]:
    """
    若 TTS 片段时长超过可用窗口，则用 time-stretch 加速到窗口内，尽量不丢字。

    Returns:
        (possibly_adjusted_wav_bytes, sample_rate, speed_rate)
    """
    if window_sec <= 0:
        return wav_bytes, sample_rate, 1.0

    import io
    import librosa
    import numpy as np
    import soundfile as sf

    audio, sr = sf.read(io.BytesIO(wav_bytes), dtype="float32")
    if audio.ndim == 2:
        audio = audio.mean(axis=1)
    sr = int(sr or sample_rate)
    if sr <= 0 or len(audio) == 0:
        return wav_bytes, sample_rate, 1.0

    duration_sec = len(audio) / sr
    if duration_sec <= window_sec:
        return wav_bytes, sr, 1.0

    # rate > 1.0 表示加速（时长变短）
    speed_rate = max(duration_sec / max(window_sec, 1e-3), 1.0)
    audio_fast = librosa.effects.time_stretch(np.asarray(audio, dtype=np.float32), rate=speed_rate)

    out = io.BytesIO()
    sf.write(out, audio_fast, sr, format="WAV")
    out.seek(0)
    return out.read(), sr, float(speed_rate)


def _run_with_timeout(func, timeout_sec: int, *args, **kwargs):
    """POSIX 下对阻塞函数加超时保护，避免单句 TTS 卡死整个任务。"""
    if timeout_sec <= 0 or os.name != "posix":
        return func(*args, **kwargs)

    def _handler(signum, frame):
        raise TimeoutError(f"调用超时（>{timeout_sec}s）")

    old_handler = signal.getsignal(signal.SIGALRM)
    signal.signal(signal.SIGALRM, _handler)
    signal.setitimer(signal.ITIMER_REAL, float(timeout_sec))
    try:
        return func(*args, **kwargs)
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0.0)
        signal.signal(signal.SIGALRM, old_handler)


def _normalize_for_compare(text: str) -> str:
    """统一文本比较口径：小写、去空白与标点，仅保留中英数字。"""
    t = (text or "").lower()
    t = re.sub(r"\s+", "", t)
    t = re.sub(r"[^0-9a-z\u4e00-\u9fff]+", "", t)
    return t


def _levenshtein_distance(a: str, b: str) -> int:
    """简易编辑距离（字符级）。"""
    if a == b:
        return 0
    if not a:
        return len(b)
    if not b:
        return len(a)
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            ins = cur[j - 1] + 1
            dele = prev[j] + 1
            sub = prev[j - 1] + (0 if ca == cb else 1)
            cur.append(min(ins, dele, sub))
        prev = cur
    return prev[-1]


def _asr_text_for_tts_qc(wav_bytes: bytes) -> str:
    """对单句 TTS 音频做 ASR，返回拼接文本。"""
    from api.asr import asr_model

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
        tmp_wav = tf.name
    try:
        # 统一写成 16k 单声道，减少 ASR 不稳定因素
        with open(tmp_wav, "wb") as f:
            f.write(wav_bytes)
        result = asr_model.transcribe_file(tmp_wav, return_timestamps=True)
        segs = getattr(result, "segments", []) or []
        text = " ".join((s.get("text") or "").strip() for s in segs if isinstance(s, dict))
        if not text and hasattr(result, "text"):
            text = (getattr(result, "text") or "").strip()
        return text.strip()
    finally:
        try:
            os.remove(tmp_wav)
        except OSError:
            pass


def _tts_qc_compare(
    target_text: str,
    asr_text: str,
    *,
    ratio_threshold: float,
    cer_threshold: float,
) -> Tuple[bool, float, float]:
    """
    比较目标文本与 ASR 回读文本，返回:
      (is_pass, ratio, cer)
    """
    t = _normalize_for_compare(target_text)
    a = _normalize_for_compare(asr_text)
    if not t:
        return True, 1.0, 0.0
    ratio = difflib.SequenceMatcher(None, t, a).ratio()
    dist = _levenshtein_distance(t, a)
    cer = dist / max(len(t), 1)
    passed = ratio >= ratio_threshold or cer <= cer_threshold
    return passed, float(ratio), float(cer)


def clone_dub_segments(
    segments: List[dict],
    speaker_refs: Dict[str, Tuple[str, str]],
    tts_language: str,
    target_lang: str = "zh",
    *,
    tts_timeout_sec: float = TTS_SEGMENT_TIMEOUT_SEC,
    tts_qc_enabled: bool = TTS_QC_ENABLED,
    tts_qc_max_retry: int = TTS_QC_MAX_RETRY,
    tts_qc_asr_timeout_sec: float = TTS_QC_ASR_TIMEOUT_SEC,
    tts_qc_ratio_threshold: float = TTS_QC_RATIO_THRESHOLD,
    tts_qc_cer_threshold: float = TTS_QC_CER_THRESHOLD,
    tts_x_vector_only: bool = TTS_X_VECTOR_ONLY,
    tts_clone_temperature: Optional[float] = TTS_CLONE_TEMPERATURE,
) -> List[Tuple[float, bytes, int]]:
    """为每段译文生成克隆配音，返回 [(start_sec, wav_bytes, sample_rate)]。"""
    from api.tts.model import (
        generate_speech_clone,
        precompute_voice_clone_prompts,
    )

    tts_gen_overrides: Optional[dict] = None
    if tts_clone_temperature is not None:
        t0 = float(tts_clone_temperature)
        tts_gen_overrides = {"temperature": t0, "subtalker_temperature": t0}
    if not speaker_refs:
        _log("Step8", "无说话人参考，跳过配音")
        return []
    try:
        voice_prompts = precompute_voice_clone_prompts(
            speaker_refs,
            x_vector_only_mode=tts_x_vector_only,
        )
        _log(
            "Step8",
            f"已预计算 {len(voice_prompts)} 位说话人的 voice clone 提示（复用以稳定音色）",
        )
    except Exception as e:
        _log("Step8", f"预计算 voice clone prompt 失败，将逐句带 ref 调用: {e}")
        voice_prompts = {}

    tts_segments: List[Tuple[float, bytes, int]] = []
    total = len(segments)
    for i, seg in enumerate(segments):
        to_speak = _segment_tts_text(seg, target_lang)
        if not to_speak:
            continue
        speaker = seg.get("speaker", "SPEAKER_00")
        ref_tup = speaker_refs.get(speaker)
        if not ref_tup or ref_tup[0] is None:
            sp_key, (ref_path, ref_text) = next(iter(speaker_refs.items()))
        else:
            sp_key = speaker
            ref_path, ref_text = ref_tup
        vp = None
        if voice_prompts:
            vp = voice_prompts.get(sp_key) or voice_prompts.get(
                speaker
            ) or next(iter(voice_prompts.values()))

        _log("Step8", f"配音 {i+1}/{total}: [{speaker}] {to_speak[:30]}...")
        start_sec = float(seg["start"])
        end_sec = float(seg.get("end", start_sec))
        next_start = (
            float(segments[i + 1].get("start", end_sec))
            if i + 1 < total else end_sec
        )
        slot_end = min(end_sec, next_start)
        window_sec = max(slot_end - start_sec, 0.05)

        best_candidate: Optional[Tuple[float, bytes, int, float, float]] = None
        max_attempts = 1 + max(0, int(tts_qc_max_retry))
        for attempt in range(1, max_attempts + 1):
            try:
                t0 = time.time()
                gen_kw: dict = {
                    "text": to_speak,
                    "language": tts_language,
                    "ref_audio_path": ref_path,
                    "ref_text": ref_text or "",
                    "generate_overrides": tts_gen_overrides,
                }
                if vp is not None:
                    gen_kw["voice_clone_prompt"] = vp
                wav_bytes, sr = _run_with_timeout(
                    generate_speech_clone, tts_timeout_sec, **gen_kw
                )
                wav_bytes, sr, speed_rate = _fit_tts_audio_to_window(
                    wav_bytes, sr, window_sec
                )
                if speed_rate > 1.01:
                    _log(
                        "Step8",
                        f"  ↳ 时窗 {window_sec:.2f}s，自动加速 x{speed_rate:.2f} 以避免重叠",
                    )

                if not tts_qc_enabled:
                    _log("Step8", f"  ↳ 用时 {time.time() - t0:.1f}s")
                    best_candidate = (start_sec, wav_bytes, sr, 1.0, 0.0)
                    break

                asr_text = _run_with_timeout(
                    _asr_text_for_tts_qc,
                    tts_qc_asr_timeout_sec,
                    wav_bytes,
                )
                passed, ratio, cer = _tts_qc_compare(
                    to_speak,
                    asr_text,
                    ratio_threshold=tts_qc_ratio_threshold,
                    cer_threshold=tts_qc_cer_threshold,
                )
                _log(
                    "Step8",
                    f"  ↳ 质检尝试 {attempt}/{max_attempts}: ratio={ratio:.2f}, cer={cer:.2f}, 用时 {time.time() - t0:.1f}s",
                )
                if (
                    best_candidate is None
                    or ratio > best_candidate[3]
                    or (ratio == best_candidate[3] and cer < best_candidate[4])
                ):
                    best_candidate = (start_sec, wav_bytes, sr, ratio, cer)
                if passed:
                    break
            except TimeoutError as e:
                _log("Step8", f"  ⚠ 第 {attempt} 次超时: {e}")
            except Exception as e:
                _log("Step8", f"  ⚠ 第 {attempt} 次失败: {e}")

        if best_candidate is not None:
            if tts_qc_enabled and not (
                best_candidate[3] >= tts_qc_ratio_threshold
                or best_candidate[4] <= tts_qc_cer_threshold
            ):
                _log(
                    "Step8",
                    f"  ⚠ 质检未达标，采用最佳候选: ratio={best_candidate[3]:.2f}, cer={best_candidate[4]:.2f}",
                )
            tts_segments.append((best_candidate[0], best_candidate[1], best_candidate[2]))
        else:
            _log("Step8", "  ⚠ 本句多次重试失败，已跳过")

    _log("Step8", f"配音完成，共生成 {len(tts_segments)} 段")
    return tts_segments


# ---------------------------------------------------------------------------
# Step 9  混合配音时间轴
# ---------------------------------------------------------------------------


def mix_dub_audio(tts_segments: List[Tuple[float, bytes, int]], tmp_dir: str) -> str:
    """将所有 TTS 片段按时间轴混合为一个 WAV 文件。"""
    from api.tts.dub import mix_timeline

    if not tts_segments:
        _log("Step9", "无配音片段，跳过混合")
        return ""

    dubbed_wav_bytes, sr = mix_timeline(tts_segments)
    dubbed_path = os.path.join(tmp_dir, "dubbed.wav")
    with open(dubbed_path, "wb") as f:
        f.write(dubbed_wav_bytes)
    _log("Step9", f"配音混合完成 → {dubbed_path}")
    return dubbed_path


# ---------------------------------------------------------------------------
# Step 10  合成最终视频
# ---------------------------------------------------------------------------


def mux_final_video(
    video_path: str,
    dubbed_wav_path: str,
    srt_path: str,
    output_path: str,
    *,
    has_dub: bool = True,
    has_subtitle: bool = True,
    target_iso639: str = "chi",
    target_lang_name: str = "Chinese",
) -> None:
    """
    用 ffmpeg 合并原视频、（可选）配音音轨、（可选）字幕。

    有配音时，输出中第一条音轨为「目标语配音」，第二条为原片音轨，并标 default 于前者，
    避免播放器仍默认播原声。

    注意：必须先把所有 -i 列完，再写 -map / -c:*，否则 ffmpeg 会报
    "Option map cannot be applied to input url ..."（exit 234）。

    字幕 SRT 使用 -f srt 显式作为输入，便于各平台识别字幕流；软字幕为 mov_text。
    """
    has_wav = bool(has_dub and dubbed_wav_path)
    has_srt = bool(has_subtitle and srt_path and os.path.exists(srt_path))
    if has_subtitle and srt_path and not has_srt:
        _log(
            "Step10",
            f"已请求封装字幕，但文件不存在，跳过挂轨: {srt_path!r}",
        )

    cmd: List[str] = ["ffmpeg", "-y", "-i", video_path]
    dubs_in_idx: Optional[int] = None
    srt_in_idx: Optional[int] = None
    if has_wav:
        cmd.extend(["-i", dubbed_wav_path])
        dubs_in_idx = 1
    if has_srt:
        srt_in_idx = 2 if dubs_in_idx is not None else 1
        cmd.extend(["-f", "srt", "-i", srt_path])

    cmd.extend(["-map", "0:v:0"])
    if has_wav and dubs_in_idx is not None:
        cmd.extend(["-map", f"{dubs_in_idx}:a:0", "-map", "0:a:0"])
    else:
        cmd.extend(["-map", "0:a:0"])
    if srt_in_idx is not None:
        cmd.extend(["-map", f"{srt_in_idx}:s:0"])

    cmd.extend(["-c:v", "copy"])

    dub_title = f"{target_lang_name} Dub"
    if dubs_in_idx is not None:
        cmd.extend(["-c:a:0", "aac", "-b:a:0", "192k", "-c:a:1", "copy"])
        cmd.extend(
            [
                "-metadata:s:a:0", f"language={target_iso639}",
                "-metadata:s:a:0", f"title={dub_title}",
                "-metadata:s:a:1", "language=und",
                "-metadata:s:a:1", "title=Original",
            ]
        )
        cmd.extend(["-disposition:a:0", "default", "-disposition:a:1", "0"])
    else:
        if srt_in_idx is not None:
            # 无配音、仅将 SRT 封成 mov_text 时，若对原声 copy，部分原编码在 MP4 中会被播放器/系统解码成「无声」；
            # 重编码为 AAC 可保证常见端可播。
            cmd.extend(["-c:a:0", "aac", "-b:a:0", "192k"])
            _log(
                "Step10",
                "原声轨重编码为 AAC（仅挂字幕、无合成配音时，避免与 mov_text 同封装后 copy 无声）",
            )
        else:
            cmd.extend(["-c:a:0", "copy"])

    if srt_in_idx is not None:
        cmd.extend(
            [
                "-c:s", "mov_text",
                "-metadata:s:s:0", f"language={target_iso639}",
                "-metadata:s:s:0", "title=Bilingual",
                "-disposition:s:0", "default",
            ]
        )

    cmd.extend(["-movflags", "+faststart", output_path])

    _log("Step10", "正在合成最终视频 ...")
    _run_subprocess_or_raise(cmd, "Step10")
    _log("Step10", f"输出完成 → {output_path}")


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------


def run_pipeline(
    video_path: str,
    output_path: str,
    *,
    target_lang: str = "zh",
    do_dub: bool = True,
    do_subtitle: bool = True,
    llm_model: str = DEFAULT_LLM_MODEL,
    num_speakers: Optional[int] = None,
    subtitles_in_path: Optional[str] = None,
    tts_timeout_sec: float = TTS_SEGMENT_TIMEOUT_SEC,
    tts_qc_enabled: bool = TTS_QC_ENABLED,
    tts_qc_max_retry: int = TTS_QC_MAX_RETRY,
    tts_qc_asr_timeout_sec: float = TTS_QC_ASR_TIMEOUT_SEC,
    tts_qc_ratio_threshold: float = TTS_QC_RATIO_THRESHOLD,
    tts_qc_cer_threshold: float = TTS_QC_CER_THRESHOLD,
    tts_x_vector_only: bool = TTS_X_VECTOR_ONLY,
    tts_clone_temperature: Optional[float] = TTS_CLONE_TEMPERATURE,
) -> None:
    """
    执行视频译制流水线。若 subtitles_in_path 指定已有双臂 SRT，则跳过
    ASR/翻译/写 SRT，仍做抽音频、说话人分离、按 SRT 时段配说话人、TTS 与封装。
    """
    cfg = TARGET_LANG_CONFIG.get(target_lang)
    if cfg is None:
        sys.exit(
            f"错误：不支持的目标语言 '{target_lang}'，"
            f"可选: {', '.join(TARGET_LANG_CONFIG)}"
        )

    _log("主流程", f"目标语言: {cfg['name']} ({target_lang})")
    if do_dub:
        _log(
            "主流程",
            f"TTS: 超时 {tts_timeout_sec:.0f}s; 质检 {'开' if tts_qc_enabled else '关'}, "
            f"重试 {tts_qc_max_retry}, ASR 超时 {tts_qc_asr_timeout_sec:.0f}s, "
            f"ratio≥{tts_qc_ratio_threshold} 或 cer≤{tts_qc_cer_threshold}; "
            f"克隆: x_vector_only={tts_x_vector_only}, "
            f"clone_temp={tts_clone_temperature if tts_clone_temperature is not None else '默认(约0.35)'}",
        )

    subs_in = (subtitles_in_path or "").strip() or None
    # 无 ASR 且不要配音时不在预检阶段强制要求有音轨（但 mux 仍 -map 0:a:0，无音轨时可能在 Step10 失败）
    p = preflight(
        video_path,
        subtitles_in=subs_in,
        do_dub=do_dub,
        will_need_source_audio=bool((not subs_in) or do_dub),
    )
    srt_cues: Optional[List[dict]] = p.get("srt_cues")
    srt_user_abs = os.path.abspath(subs_in) if subs_in else None

    # 外置 SRT + 仅重封装：直接 mux
    if subs_in and not do_dub:
        srt_path = srt_user_abs if (do_subtitle and srt_user_abs) else ""
        mux_final_video(
            video_path,
            "",
            srt_path,
            output_path,
            has_dub=False,
            has_subtitle=bool(do_subtitle and srt_path and os.path.exists(srt_path)),
            target_iso639=cfg["iso639"],
            target_lang_name=cfg["name"],
        )
        _log("主流程", "========== 译制完成 ==========")
        _log("主流程", f"视频: {output_path}")
        if srt_path and os.path.exists(srt_path):
            _log("主流程", f"字幕: {srt_path}")
        return

    tmp_dir = tempfile.mkdtemp(prefix="lesson_dub_")
    _log("主流程", f"临时目录: {tmp_dir}")

    try:
        srt_path = ""
        dubbed_wav_path = ""
        wav_path = extract_audio(video_path, tmp_dir)

        # ----- 外置 SRT + 配音：不 ASR / 不 LLM 翻译 / 不写 SRT -----
        if subs_in and srt_cues is not None and do_dub:
            diarization_result = diarize(wav_path, num_speakers=num_speakers)
            segments: List[dict] = [dict(c) for c in srt_cues]
            assign_speakers_to_segments(segments, diarization_result)
            _log("Step4", f"说话人标签分配完成，共 {len(segments)} 段")
            if not segments:
                _log("主流程", "外置 SRT 无有效段落，退出。")
                return
            srt_path = srt_user_abs if (do_subtitle and srt_user_abs) else ""
            speaker_refs = extract_speaker_references(
                wav_path, segments, tmp_dir, target_lang=target_lang
            )
            tts_segments = clone_dub_segments(
                segments, speaker_refs, cfg["tts_language"],
                target_lang=target_lang,
                tts_timeout_sec=tts_timeout_sec,
                tts_qc_enabled=tts_qc_enabled,
                tts_qc_max_retry=tts_qc_max_retry,
                tts_qc_asr_timeout_sec=tts_qc_asr_timeout_sec,
                tts_qc_ratio_threshold=tts_qc_ratio_threshold,
                tts_qc_cer_threshold=tts_qc_cer_threshold,
                tts_x_vector_only=tts_x_vector_only,
                tts_clone_temperature=tts_clone_temperature,
            )
            dubbed_wav_path = mix_dub_audio(tts_segments, tmp_dir)
            mux_final_video(
                video_path,
                dubbed_wav_path,
                srt_path,
                output_path,
                has_dub=bool(dubbed_wav_path),
                has_subtitle=bool(
                    do_subtitle and srt_path and os.path.exists(srt_path)
                ),
                target_iso639=cfg["iso639"],
                target_lang_name=cfg["name"],
            )
        else:
            # ----- 自动生成：ASR + 翻译 + 写 SRT -----
            asr_result = transcribe(wav_path)
            if not asr_result.segments:
                _log("主流程", "未识别到任何语音段落，退出。")
                return

            segments = asr_result.segments
            detected_lang = (asr_result.language or "").lower()
            diarization_result = diarize(wav_path, num_speakers=num_speakers)
            segments = assign_speakers(segments, diarization_result)
            is_target_lang = detected_lang in cfg["detect_codes"]
            need_dub = do_dub and not is_target_lang

            if is_target_lang:
                _log(
                    "主流程",
                    f"检测到视频语言已经是{cfg['name']}，跳过翻译和配音。",
                )
                for seg in segments:
                    seg["translated"] = seg["text"]
            else:
                source_lang_name = {
                    "en": "英语", "english": "英语",
                    "ja": "日语", "japanese": "日语",
                    "ko": "韩语", "korean": "韩语",
                    "fr": "法语", "french": "法语",
                    "de": "德语", "german": "德语",
                    "es": "西班牙语", "spanish": "西班牙语",
                    "zh": "中文", "chinese": "中文", "mandarin": "中文",
                }.get(detected_lang, detected_lang or "外语")
                segments = translate_segments(
                    segments, source_lang_name, llm_model, cfg["name"],
                )

            srt_path = ""
            if do_subtitle:
                srt_path = str(Path(output_path).with_suffix(".srt"))
                write_bilingual_srt(segments, srt_path)

            dubbed_wav_path = ""
            if need_dub:
                speaker_refs = extract_speaker_references(
                    wav_path, segments, tmp_dir, target_lang=target_lang
                )
                tts_segments = clone_dub_segments(
                    segments, speaker_refs, cfg["tts_language"],
                    target_lang=target_lang,
                    tts_timeout_sec=tts_timeout_sec,
                    tts_qc_enabled=tts_qc_enabled,
                    tts_qc_max_retry=tts_qc_max_retry,
                    tts_qc_asr_timeout_sec=tts_qc_asr_timeout_sec,
                    tts_qc_ratio_threshold=tts_qc_ratio_threshold,
                    tts_qc_cer_threshold=tts_qc_cer_threshold,
                    tts_x_vector_only=tts_x_vector_only,
                    tts_clone_temperature=tts_clone_temperature,
                )
                dubbed_wav_path = mix_dub_audio(tts_segments, tmp_dir)

            mux_final_video(
                video_path,
                dubbed_wav_path,
                srt_path,
                output_path,
                has_dub=bool(need_dub and dubbed_wav_path),
                has_subtitle=bool(do_subtitle and srt_path),
                target_iso639=cfg["iso639"],
                target_lang_name=cfg["name"],
            )

        _log("主流程", "========== 译制完成 ==========")
        _log("主流程", f"视频: {output_path}")
        if srt_path:
            _log("主流程", f"字幕: {srt_path}")

    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        _log("主流程", "临时文件已清理")


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def main() -> None:
    lang_keys = ", ".join(TARGET_LANG_CONFIG)
    parser = argparse.ArgumentParser(
        description="视频译制程序：翻译 + 配音",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "示例:\n"
            "  python lesson.py lecture.mp4                        # 默认译制为中文\n"
            "  python lesson.py lecture.mp4 --target en            # 译制为英文\n"
            "  python lesson.py lecture.mp4 --output lecture_cn.mp4\n"
            "  python lesson.py lecture.mp4 --no-dub               # 仅生成字幕\n"
            "  python lesson.py a.mp4 --srt a.srt -o out.mp4        # 使用已有双臂 SRT，跳过 ASR/翻译\n"
            "  python lesson.py a.mp4 --srt a.srt --no-subtitle    # 仅按 SRT 时间轴配音，不封装字幕轨\n"
            "  python lesson.py a.mp4 --srt a.srt --no-tts-qc       # 关闭 TTS 后 ASR 质检（更快）\n"
            "  python lesson.py lecture.mp4 --model google/gemini-2.5-flash\n"
            "  python lesson.py lecture.mp4 --num-speakers 2\n"
        ),
    )
    parser.add_argument("video", help="输入视频文件路径")
    parser.add_argument("--target", "-t", default="zh", choices=list(TARGET_LANG_CONFIG),
                        help=f"目标语言（{lang_keys}，默认: zh）")
    parser.add_argument("--output", "-o", default="", help="输出视频路径（默认: {原名}_{语言后缀}.mp4）")
    parser.add_argument(
        "--srt", "--subtitles",
        dest="srt",
        default=None,
        metavar="PATH",
        help="已有双臂字幕 .srt（与程序写出格式相同），跳过 ASR/LLM/写 SRT，仍做说话人分配与（可选）配音",
    )
    parser.add_argument("--no-dub", action="store_true", help="仅生成字幕，不做配音")
    parser.add_argument(
        "--no-subtitle",
        action="store_true",
        help="不输出/不封装字幕轨；与 --srt 同用时仍用 SRT 作配音时间轴与文本",
    )
    parser.add_argument("--model", default=DEFAULT_LLM_MODEL, help=f"LLM 翻译模型（默认: {DEFAULT_LLM_MODEL}）")
    parser.add_argument("--num-speakers", type=int, default=None, help="指定说话人数量（可选，不指定则自动检测）")
    parser.add_argument(
        "--tts-timeout",
        type=float,
        default=TTS_SEGMENT_TIMEOUT_SEC,
        metavar="SEC",
        help=f"单句 TTS 最大等待时间（秒，0 表示不限制；默认 {TTS_SEGMENT_TIMEOUT_SEC}）",
    )
    parser.add_argument(
        "--no-tts-qc",
        action="store_true",
        help="关闭 TTS 后 ASR 质检与重试（加快速度，质量靠随机性）",
    )
    parser.add_argument(
        "--tts-qc-retry",
        type=int,
        default=TTS_QC_MAX_RETRY,
        help=f"质检未通过时额外重试次数（总尝试=1+该值；默认 {TTS_QC_MAX_RETRY}）",
    )
    parser.add_argument(
        "--tts-qc-asr-timeout",
        type=float,
        default=TTS_QC_ASR_TIMEOUT_SEC,
        metavar="SEC",
        help=f"每句回读用的 ASR 最大等待时间（秒；默认 {TTS_QC_ASR_TIMEOUT_SEC}）",
    )
    parser.add_argument(
        "--tts-qc-ratio",
        type=float,
        default=TTS_QC_RATIO_THRESHOLD,
        metavar="R",
        help=f"质检通过：归一化文本相似度 ratio 下限，或与 cer 二选一；默认 {TTS_QC_RATIO_THRESHOLD}",
    )
    parser.add_argument(
        "--tts-qc-cer",
        type=float,
        default=TTS_QC_CER_THRESHOLD,
        metavar="C",
        help=f"质检通过：字符级错误率 cer 上限，或与 ratio 二选一；默认 {TTS_QC_CER_THRESHOLD}",
    )
    parser.add_argument(
        "--tts-x-vector-only",
        action="store_true",
        help="仅用语义 x-vector 锁说话人（忽略参考句 ICL，同一人更稳、略不自然；与 Qwen3 一致）",
    )
    parser.add_argument(
        "--tts-clone-temp",
        type=float,
        default=None,
        metavar="T",
        help="覆盖克隆采样的 temperature（同时作用于 subtalker_temperature；越小越稳，如 0.2~0.4；未设则约 0.35）",
    )

    args = parser.parse_args()
    if args.tts_qc_retry < 0:
        sys.exit("错误: --tts-qc-retry 不能为负。")
    if not (0.0 <= args.tts_qc_ratio <= 1.0 and 0.0 <= args.tts_qc_cer <= 1.0):
        sys.exit("错误: --tts-qc-ratio 与 --tts-qc-cer 应在 0~1 之间。")
    if args.tts_clone_temp is not None and not (0.05 < args.tts_clone_temp < 1.5):
        sys.exit("错误: --tts-clone-temp 建议在 0.05~1.5 之间。")

    cfg = TARGET_LANG_CONFIG[args.target]
    video_path = os.path.abspath(args.video)
    if args.output:
        output_path = os.path.abspath(args.output)
    else:
        stem = Path(video_path).stem
        suffix = cfg["suffix"]
        output_path = str(Path(video_path).parent / f"{stem}_{suffix}.mp4")

    _log("主流程", f"输入: {video_path}")
    _log("主流程", f"输出: {output_path}")
    _log("主流程", f"目标语言: {cfg['name']} ({args.target})")
    _log("主流程", f"配音: {'否' if args.no_dub else '是'}")
    _log("主流程", f"字幕: {'否' if args.no_subtitle else '是'}")
    _log("主流程", f"翻译模型: {args.model}")
    if args.srt:
        _log("主流程", f"外置双臂字幕: {os.path.abspath(args.srt)}")
    run_pipeline(
        video_path,
        output_path,
        target_lang=args.target,
        do_dub=not args.no_dub,
        do_subtitle=not args.no_subtitle,
        llm_model=args.model,
        num_speakers=args.num_speakers,
        subtitles_in_path=args.srt,
        tts_timeout_sec=args.tts_timeout,
        tts_qc_enabled=not args.no_tts_qc,
        tts_qc_max_retry=args.tts_qc_retry,
        tts_qc_asr_timeout_sec=args.tts_qc_asr_timeout,
        tts_qc_ratio_threshold=args.tts_qc_ratio,
        tts_qc_cer_threshold=args.tts_qc_cer,
        tts_x_vector_only=args.tts_x_vector_only,
        tts_clone_temperature=args.tts_clone_temp,
    )


if __name__ == "__main__":
    main()
