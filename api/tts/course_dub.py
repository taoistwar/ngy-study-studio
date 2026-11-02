"""课节配音：把译文合成成一条与原文时间轴对齐的目标语言音轨。

流程：原媒体抽音轨 → 每句切片取声纹 → 聚类出说话人 → 每个说话人取一段
参考音频作为克隆音色 → 逐句克隆合成 → 按原起始时间混成整段。

没有做「人声/背景音分离」，产出的是纯配音音轨；背景音乐需要时后续再叠加。
"""

import logging
import tempfile
from pathlib import Path
from typing import Callable, List, Optional

import numpy as np
import soundfile as sf

from api.db.file_manager import FileRecord, get_db
from api.languages import to_tts_name

from . import speaker
from .dub import mix_timeline

logger = logging.getLogger(__name__)

# 参考音频长度：太短音色不稳，太长白白增加编码开销
REF_MIN_SECONDS = 1.0
REF_MAX_SECONDS = 8.0
# 配音音轨采样率与 TTS 输出保持一致的可能性最高，混音时统一到第一个片段的采样率
DEFAULT_SR = 24000


def _log(message: str) -> None:
    logger.info(message)


def _format_time(seconds: float) -> str:
    total = max(int(seconds), 0)
    return f"{total // 60:02d}:{total % 60:02d}"


def _slice(audio: np.ndarray, sr: int, start: float, end: float) -> np.ndarray:
    begin = max(int(round(start * sr)), 0)
    finish = min(int(round(end * sr)), len(audio))
    if finish <= begin:
        return np.zeros(0, dtype=np.float32)
    return audio[begin:finish]


def _load_media_audio(media_path: Path, temp_dir: str) -> tuple[np.ndarray, int]:
    """把媒体音轨抽成 16k 单声道 wav，再读成 numpy（与识别时间轴同源）。"""
    from api.router.asr import extract_audio_from_video

    wav_path = str(Path(temp_dir) / "source_16k.wav")
    ok, error = extract_audio_from_video(str(media_path), wav_path)
    if not ok:
        raise RuntimeError(f"提取音轨失败：{error}")
    data, sr = sf.read(wav_path, dtype="float32")
    if data.ndim > 1:
        data = data.mean(axis=1)
    return np.asarray(data, dtype=np.float32), int(sr)


def _build_reference_clips(
    cues: List[dict], audio: np.ndarray, sr: int, labels: List[int]
) -> dict[int, np.ndarray]:
    """每个说话人挑一段最长的干净片段做音色参考。"""
    best: dict[int, float] = {}
    refs: dict[int, np.ndarray] = {}
    for cue, label in zip(cues, labels):
        duration = float(cue["end"]) - float(cue["start"])
        if duration < REF_MIN_SECONDS:
            continue
        if label in best and duration <= best[label]:
            continue
        clip = _slice(audio, sr, float(cue["start"]), min(float(cue["end"]), float(cue["start"]) + REF_MAX_SECONDS))
        if len(clip) < int(REF_MIN_SECONDS * sr):
            continue
        best[label] = duration
        refs[label] = clip
    # 全都太短时退回用首句，避免整段没有可克隆的音色
    if not refs and cues:
        first = cues[0]
        label = labels[0] if labels else 0
        refs[label] = _slice(audio, sr, float(first["start"]), float(first["end"]))
    return refs


def _build_prompts(refs: dict[int, np.ndarray], sr: int) -> dict[int, object]:
    """每位说话人只构建一次克隆提示，逐句复用以保证音色一致。"""
    from .model import get_tts_base_model

    model = get_tts_base_model()
    prompts: dict[int, object] = {}
    for label, clip in refs.items():
        prompts[label] = model.create_voice_clone_prompt(
            ref_audio=(clip, sr),
            x_vector_only_mode=True,
        )[0]
    return prompts


def build_dub_audio(
    db,
    media: FileRecord,
    cues: List[dict],
    translated: List[str],
    lang_code: str,
    *,
    on_progress: Optional[Callable[[str], None]] = None,
    check_cancelled: Optional[Callable[[], None]] = None,
) -> Optional[FileRecord]:
    """生成目标语言配音音轨并入库；没有可合成的句子时返回 (None, [], [])。

    返回 (音轨文件, 疑似换人/重叠的句子说明, 每句的说话人编号)，后者写进转换工程，
    供详情页编辑说话人/重新合成。

    逐句克隆合成，按原起始时间混音。单句失败只记日志，不拖垮整段配音。
    """
    from .model import generate_speech_clone

    # 带上原 cue 下标，便于把说话人编号回填到完整的分句列表
    items = [
        (cue_index, cue, text.strip())
        for cue_index, (cue, text) in enumerate(zip(cues, translated))
        if (text or "").strip()
    ]
    if not items:
        return None, [], []

    media_path = db.get_full_file_path(media.file_path)
    if not media_path.exists():
        raise RuntimeError(f"媒体文件不存在：{media.original_filename}")

    tts_language = to_tts_name(lang_code)
    with tempfile.TemporaryDirectory(prefix="lesson_dub_") as temp_dir:
        audio, sr = _load_media_audio(media_path, temp_dir)
        if len(audio) == 0:
            raise RuntimeError("媒体没有可用的音轨")

        if callable(on_progress):
            on_progress(f"语音生成 说话人分离（{len(items)} 句）…")
        embeddings: List[Optional[np.ndarray]] = []
        suspects: List[str] = []
        for index, (_cue_index, cue, _text) in enumerate(items, start=1):
            if callable(check_cancelled):
                check_cancelled()
            duration = float(cue["end"]) - float(cue["start"])
            if duration < speaker.MIN_EMBED_SECONDS:
                embeddings.append(None)
                continue
            clip = _slice(audio, sr, float(cue["start"]), float(cue["end"]))
            embeddings.append(speaker.extract_embedding(clip, sr) if len(clip) else None)
            # 长句对半再比一次：前后半段不像同一个人，说明句内换人或两人重叠
            if duration >= speaker.MIN_OVERLAP_CHECK_SECONDS and len(clip):
                score = speaker.split_similarity(clip, sr)
                if score is not None and score < speaker.OVERLAP_SIMILARITY_THRESHOLD:
                    suspects.append(
                        f"第 {index} 句（{_format_time(float(cue['start']))}）"
                        f"前后半段音色差异大，相似度 {score:.2f}，可能换人或重叠说话"
                    )

        labels = speaker.assign_speakers(embeddings)
        refs = _build_reference_clips([cue for _i, cue, _t in items], audio, sr, labels)
        prompts = _build_prompts(refs, sr)

        if callable(on_progress):
            on_progress(
                f"正在合成配音（{len(items)} 句，{len(set(labels))} 位说话人）…"
            )

        segments = []
        failed = 0
        total = len(items)
        for index, ((_cue_index, cue, text), label) in enumerate(zip(items, labels), start=1):
            if callable(check_cancelled):
                check_cancelled()
            prompt = prompts.get(label) or next(iter(prompts.values()), None)
            if prompt is None:
                raise RuntimeError("没有可用的音色参考")
            try:
                wav_bytes, wav_sr = generate_speech_clone(
                    text=text,
                    language=tts_language,
                    voice_clone_prompt=[prompt],
                )
            except Exception as exc:  # 单句失败不影响整段
                failed += 1
                logger.warning("第 %d 句配音失败（说话人 %d）：%s", index, label, exc)
                continue
            segments.append((float(cue["start"]), wav_bytes, wav_sr))
            # 每 5 句报一次进度：581 句的任务不至于刷出几百条执行记录
            if callable(on_progress) and (index % 5 == 0 or index == total):
                on_progress(
                    f"语音生成 第 {index}/{total} 句（{len(set(labels))} 位说话人）…"
                )

        if not segments:
            raise RuntimeError("所有句子配音都失败了")

        mixed, mixed_sr = mix_timeline(segments, target_sr=DEFAULT_SR)
        filename = f"{Path(media.original_filename).stem}_{lang_code}_dub.wav"
        out_path = Path(temp_dir) / filename
        out_path.write_bytes(mixed)
        record = db.add_file(
            source_path=str(out_path),
            original_filename=filename,
            file_type="audio",
            file_category="convert",
            ref_id=media.id,
            folder_id=media.folder_id,
            metadata={
                "converted": True,
                "language": lang_code,
                "kind": "dub",
                "speakers": len(set(labels)),
                "failed_segments": failed,
                "suspect_count": len(suspects),
                "suspect_segments": suspects[:10],
            },
        )
        _log(
            f"配音音轨完成：{filename}（{len(segments)}/{total} 句，"
            f"{len(set(labels))} 位说话人，失败 {failed} 句，"
            f"疑似换人/重叠 {len(suspects)} 句）"
        )
        for item in suspects[:10]:
            _log(f"  {item}")

        # 回填到完整分句列表：被跳过的空译文句没有说话人
        labels_full: List[Optional[int]] = [None] * len(cues)
        for (cue_index, _cue, _text), label in zip(items, labels):
            labels_full[cue_index] = label
        return record, suspects, labels_full


def _extract_stereo_audio(media_path: Path, out_path: Path) -> None:
    """demucs 需要 44.1k 立体声，单独抽一份（识别用的 16k 单声道不够）。"""
    import subprocess

    result = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(media_path),
            "-vn",
            "-ac",
            "2",
            "-ar",
            "44100",
            str(out_path),
        ],
        capture_output=True,
        text=True,
        timeout=1800,
    )
    if result.returncode != 0:
        lines = [line for line in (result.stderr or "").strip().splitlines() if line.strip()]
        raise RuntimeError("提取立体声音轨失败：" + (lines[-1] if lines else "未知错误"))


def build_dubbed_media(
    db,
    media: FileRecord,
    audio_file: FileRecord,
    lang_code: str,
    *,
    keep_background: bool = True,
) -> Optional[FileRecord]:
    """把配音合回原媒体：保留伴奏（背景音乐/音效），只替换人声。

    视频输出为换轨视频，纯音频输出为混音音轨。
    """
    from api.media_merger.replace_audio import (
        mix_audio_files,
        replace_audio_track,
        replace_audio_with_mix,
    )

    media_path = db.get_full_file_path(media.file_path)
    audio_path = db.get_full_file_path(audio_file.file_path)
    is_video = media.file_type == "video"
    stem = Path(media.original_filename).stem
    suffix = media_path_suffix(media) if is_video else ".m4a"
    filename = f"{stem}_{lang_code}_dub{suffix}"

    with tempfile.TemporaryDirectory(prefix="lesson_dub_mix_") as temp_dir:
        out_path = Path(temp_dir) / filename
        if keep_background:
            source_wav = Path(temp_dir) / "source_44k.wav"
            _extract_stereo_audio(media_path, source_wav)
            background = Path(temp_dir) / "accompaniment.wav"
            from .vocal_separator import separate_accompaniment

            separate_accompaniment(str(source_wav), str(background))
            if is_video:
                error = replace_audio_with_mix(
                    str(media_path), str(background), str(audio_path), str(out_path)
                )
            else:
                error = mix_audio_files(str(background), str(audio_path), str(out_path))
        else:
            error = replace_audio_track(str(media_path), str(audio_path), str(out_path))
        if error:
            raise RuntimeError(f"合成配音失败：{error}")

        record = db.add_file(
            source_path=str(out_path),
            original_filename=filename,
            file_type="video" if is_video else "audio",
            file_category="convert",
            ref_id=media.id,
            folder_id=media.folder_id,
            metadata={
                "converted": True,
                "language": lang_code,
                "kind": "dub_mix",
                "keep_background": keep_background,
                "source_audio_file_id": audio_file.id,
            },
        )
        _log(f"配音合成完成：{filename}（保留背景音：{'是' if keep_background else '否'}）")
        return record


def media_path_suffix(media: FileRecord) -> str:
    """保留原容器扩展名（.mp4/.mkv 等），替换音轨时编码参数按扩展名选。"""
    suffix = Path(getattr(media, "original_filename", "") or "").suffix.lower()
    return suffix or ".mp4"
