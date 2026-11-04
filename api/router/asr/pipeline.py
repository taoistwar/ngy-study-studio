"""离线识别的核心流程：逐单元推理、合并结果、生成歌词/字幕/文本文件。"""

import json
import logging
import tempfile
from datetime import datetime
from pathlib import Path
from typing import List, Optional

from fastapi import HTTPException

from api.asr import ASRModel
from api.db.file_manager import (
    DatabaseManager,
    merge_asr_results,
)
from api.gpu import gpu_guard
from api.languages import normalize_code
from api.telemetry import get_tracer

from .media import (
    _patch_segments_missing_text_suffix,
    _segments_coverage_ok,
    _segments_from_full_text,
    generate_lrc_file,
    generate_srt_file,
    generate_text_file,
)

logger = logging.getLogger(__name__)


def _friendly_error(exc: Exception) -> str:
    """把底层异常翻成用户能据此行动的说法。"""
    text = str(exc)
    if "out of memory" in text.lower():
        return "显存不足（CUDA out of memory）：等待其它合成/识别任务结束后重试；仍失败请重启后端服务"
    return text


def _transcribe_unit(asr: ASRModel, audio_path: str, need_timestamps: bool):
    """识别单个单元，返回 (ASRResult, 是否退化为无时间戳)。

    带时间戳识别要额外加载强制对齐模型（0.6B）；它加载失败（最典型是显存不足）
    不该让整条识别白跑——退化为纯文本识别，时间轴按文本长度估算（见 _segments_from_full_text）。
    """
    try:
        return asr.transcribe_file(audio_path, return_timestamps=need_timestamps), False
    except Exception as e:
        if not need_timestamps:
            raise
        logger.warning(f"带时间戳识别失败，退化为无时间戳识别（时间轴按文本长度估算）: {e}")
        return asr.transcribe_file(audio_path, return_timestamps=False), True


def _process_units(
    db: DatabaseManager,
    parent_file_id: str,
    units: List,
    is_split: bool,
    model_name: str,
    generate_lyrics: bool = False,
    generate_subtitle: bool = False,
    generate_text: bool = False,
    original_video_file=None,
    extracted_audio_file=None,
    state: Optional[dict] = None,
):
    """识别各音频单元、合并结果，并按需生成歌词(.lrc)/字幕(.srt)文件。

    ``units`` 是待识别的音频单元：长音频被拆分时是拆分子文件；未拆分时就是文件本身
    ——这样短音频不会再平白多出一个音频子文件。识别结果与生成的文件都挂在父文件上。
    """
    asr = ASRModel()
    need_timestamps = bool(generate_lyrics or generate_subtitle)

    parent_file = db.get_file(parent_file_id)

    processed_results = []
    skipped_count = 0
    all_segments = []
    cumulative_time = 0.0
    errors: List[str] = []
    detected_language = None
    # 强制对齐（时间戳）起不来时就整体降级：整批按文本长度估算时间轴，不再每段重试
    timestamps_unavailable = False
    timestamps_enabled = need_timestamps

    # 整批识别期间持有 GPU 锁：既不与 TTS 抢显存，也避免识别到一半模型被释放、每段都要重新加载
    with gpu_guard("asr.transcribe", model=model_name):
        # 先加载模型，让「加载模型」这段耗时对用户可见
        try:
            asr.load_model(model_name, with_forced_aligner=need_timestamps)
        except Exception as e:
            if not need_timestamps:
                raise
            timestamps_unavailable = True
            timestamps_enabled = False
            logger.warning(f"强制对齐模型加载失败，本次改为无时间戳识别（时间轴按文本长度估算）: {e}")
            if state is not None:
                state["message"] = "时间戳对齐不可用，改按文本长度估算时间轴…"

        for idx, unit in enumerate(units):
            if state is not None and hasattr(state, "check_cancelled"):
                state.check_cancelled()
            logger.info(f"Processing unit {idx + 1}/{len(units)}: {unit.id}")
            if state is not None:
                state["done"] = idx
                state["progress"] = round(idx / len(units) * 100, 1)
                state["message"] = (
                    f"正在识别第 {idx + 1}/{len(units)} 段…（{unit.original_filename}）"
                )

            # 单元就是父文件本身时（未拆分）不写单元历史，最后统一写父文件的历史，避免留下两条
            save_unit_history = unit.id != parent_file_id

            # 派生的音频（拆分子文件、视频提取的音频）已有有效结果时跳过；
            # 未拆分时单元就是原文件，不跳过——用户点识别就是想重跑并生成歌词/字幕
            existing_history = (
                db.get_latest_valid_asr_history(unit.id) if save_unit_history else None
            )

            if existing_history and existing_history.get("text"):
                logger.info(f"Skipping unit {unit.id}: already has valid result")
                skipped_count += 1
                processed_results.append(
                    {
                        "file_id": unit.id,
                        "original_filename": unit.original_filename,
                        "duration": unit.duration,
                        "text": existing_history["text"],
                        "history_id": existing_history["id"],
                        "skipped": True,
                    }
                )

                # Collect segments from existing history with time offset
                if need_timestamps:
                    existing_metadata = existing_history.get("metadata", {})
                    if isinstance(existing_metadata, str):
                        try:
                            existing_metadata = json.loads(existing_metadata)
                        except Exception:
                            existing_metadata = {}
                    existing_segments = existing_metadata.get("segments", [])
                    for seg in existing_segments:
                        all_segments.append(
                            {
                                "text": seg.get("text", ""),
                                "start": seg.get("start", 0) + cumulative_time,
                                "end": seg.get("end", 0) + cumulative_time,
                            }
                        )

                cumulative_time += unit.duration or 0.0
                continue

            # Run ASR on this unit
            try:
                unit_full_path = db.get_full_file_path(unit.file_path)
                with get_tracer(__name__).start_as_current_span(
                    "asr.transcribe.unit",
                    attributes={
                        "asr.model": model_name,
                        "asr.unit_id": unit.id,
                        "asr.unit_index": idx,
                        "asr.unit_total": len(units),
                        "audio.duration_s": float(unit.duration or 0),
                        "asr.need_timestamps": timestamps_enabled,
                    },
                ) as unit_span:
                    result, timestamps_fallback = _transcribe_unit(
                        asr, str(unit_full_path), timestamps_enabled
                    )
                    unit_span.set_attribute("asr.text_chars", len(result.text or ""))
                    unit_span.set_attribute("asr.timestamps_fallback", timestamps_fallback)
                if detected_language is None:
                    detected_language = result.language
                if timestamps_fallback:
                    timestamps_unavailable = True
                    timestamps_enabled = False
                    if state is not None:
                        state["message"] = "时间戳对齐不可用，改按文本长度估算时间轴…"

                # Prepare unit metadata with segments for future retrieval
                unit_metadata = {}
                unit_segments = []

                # Collect segments with time offset
                if need_timestamps and result.segments:
                    for seg in result.segments:
                        unit_segments.append(
                            {
                                "text": seg["text"],
                                "start": seg["start"],
                                "end": seg["end"],
                            }
                        )
                        all_segments.append(
                            {
                                "text": seg["text"],
                                "start": seg["start"] + cumulative_time,
                                "end": seg["end"] + cumulative_time,
                            }
                        )

                    if unit_segments:
                        unit_metadata["segments"] = unit_segments

                history_id = None
                if save_unit_history:
                    history_id = db.add_asr_history(
                        file_id=unit.id,
                        text=result.text,
                        model_name=model_name,
                        language=normalize_code(result.language),
                        source_type="offline",
                        metadata=unit_metadata if unit_metadata else None,
                    )

                processed_results.append(
                    {
                        "file_id": unit.id,
                        "original_filename": unit.original_filename,
                        "duration": unit.duration,
                        "text": result.text,
                        "history_id": history_id,
                        "skipped": False,
                        "timestamps_fallback": timestamps_fallback,
                    }
                )

                cumulative_time += unit.duration or 0.0
                logger.info(f"Completed unit {unit.id}: text length = {len(result.text)}")

            except Exception as e:
                logger.exception(f"Failed to process unit {unit.id}")
                errors.append(f"{unit.original_filename}: {_friendly_error(e)}")
                processed_results.append(
                    {
                        "file_id": unit.id,
                        "original_filename": unit.original_filename,
                        "duration": unit.duration,
                        "text": "",
                        "error": str(e),
                    }
                )
                cumulative_time += unit.duration or 0.0

        if state is not None:
            state["done"] = len(units)
            state["message"] = "正在整理识别结果…"

    # Merge results
    if is_split:
        merged_text, results = merge_asr_results(db, units)
    else:
        merged_text = "\n".join(
            r.get("text", "") for r in processed_results if r.get("text")
        )
        results = processed_results

    if not merged_text and errors:
        # 每段都失败时以前会「假成功」（返回空文本），用户只看到一个空的识别记录
        raise HTTPException(
            status_code=500,
            detail="识别失败：" + "；".join(errors[:3]),
        )

    total_duration = cumulative_time
    segments_to_use = all_segments
    if need_timestamps:
        if not _segments_coverage_ok(all_segments, merged_text):
            logger.warning(
                "ASR segments do not cover full text, using fallback segments from full text"
            )
            segments_to_use = _segments_from_full_text(merged_text, total_duration)
        segments_to_use = _patch_segments_missing_text_suffix(
            segments_to_use, merged_text, total_duration
        )

    # 识别派生的歌词/字幕/文本跟随源文件所在目录，课程下的文件才不会散落到根目录
    derived_folder_id = parent_file.folder_id if parent_file else None

    metadata = {}
    lyrics_file_record = None
    subtitle_file_record = None
    text_file_record = None
    lyrics_filename = None
    subtitle_filename = None
    text_filename = None

    # 歌词/字幕先落在临时目录，入库时由 add_file 拷进 FILES_DIR，避免在文件目录里留下同名副本
    with tempfile.TemporaryDirectory() as temp_dir:
        if generate_lyrics and segments_to_use:
            lyrics_filename = Path(parent_file.original_filename).stem + ".lrc"
            lyrics_path = Path(temp_dir) / lyrics_filename
            generate_lrc_file(segments_to_use, lyrics_path)

            # Add lyrics file to files table
            if lyrics_path.exists():
                lyrics_file_record = db.add_file(
                    source_path=str(lyrics_path),
                    original_filename=lyrics_filename,
                    file_type="lyrics",
                    file_category="convert",
                    ref_id=parent_file_id,
                    folder_id=derived_folder_id,
                )
                metadata["lyrics_file_id"] = lyrics_file_record.id
                metadata["lyrics_file"] = lyrics_filename

        if generate_subtitle and segments_to_use:
            subtitle_filename = Path(parent_file.original_filename).stem + ".srt"
            srt_path = Path(temp_dir) / subtitle_filename
            generate_srt_file(segments_to_use, srt_path)

            # Add subtitle file to files table
            if srt_path.exists():
                subtitle_file_record = db.add_file(
                    source_path=str(srt_path),
                    original_filename=subtitle_filename,
                    file_type="subtitles",
                    file_category="convert",
                    ref_id=parent_file_id,
                    folder_id=derived_folder_id,
                )
                metadata["subtitle_file_id"] = subtitle_file_record.id
                metadata["subtitle_file"] = subtitle_filename

        if generate_text and merged_text:
            text_filename = Path(parent_file.original_filename).stem + ".txt"
            text_path = Path(temp_dir) / text_filename
            generate_text_file(merged_text, text_path)

            # Add plain text file to files table
            if text_path.exists():
                text_file_record = db.add_file(
                    source_path=str(text_path),
                    original_filename=text_filename,
                    file_type="text",
                    file_category="convert",
                    ref_id=parent_file_id,
                    folder_id=derived_folder_id,
                )
                metadata["text_file_id"] = text_file_record.id
                metadata["text_file"] = text_filename

    # Add ASR history for the parent file (extracted audio or original audio)
    source_type = "offline_split" if is_split else "offline"
    parent_history_id = db.add_asr_history(
        file_id=parent_file_id,
        text=merged_text,
        model_name=model_name,
        language=normalize_code(detected_language),
        source_type=source_type,
        metadata=metadata if metadata else None,
    )

    # If this is from a video file, also add ASR history for the original video
    video_history_id = None
    if original_video_file and extracted_audio_file:
        video_metadata = metadata.copy() if metadata else {}
        video_metadata["extracted_audio_file_id"] = extracted_audio_file.id
        video_metadata["processed_as_audio"] = True
        video_metadata["is_split"] = is_split
        video_metadata["child_count"] = len(units) if is_split else 0

        video_history_id = db.add_asr_history(
            file_id=original_video_file.id,
            text=merged_text,
            model_name=model_name,
            language=normalize_code(detected_language),
            source_type=source_type,
            metadata=video_metadata if video_metadata else None,
        )
        logger.info(f"Added ASR history for video file: {video_history_id}")

    generated_files = [f for f in (lyrics_filename, subtitle_filename, text_filename) if f]
    if merged_text:
        summary = "识别完成"
        if generated_files:
            summary += "，已生成 " + "、".join(generated_files)
        if timestamps_unavailable and generated_files:
            summary += "（时间轴按文本长度估算）"
    else:
        summary = "识别完成，但没有识别到文本内容（音频中可能没有语音），未生成歌词/字幕/文本文件"

    response_segments = (
        segments_to_use
        if need_timestamps and segments_to_use
        else all_segments
    )
    response = {
        "id": parent_history_id,
        "file_id": parent_file_id,
        "text": merged_text,
        "is_split": is_split,
        "child_count": len(units) if is_split else 0,
        "skipped_count": skipped_count,
        "unit_count": len(units),
        "segments": response_segments,
        "model_name": model_name,
        "language": detected_language,
        "source_type": source_type,
        "created_at": datetime.now().isoformat(),
        "summary": summary,
        "warnings": errors,
        "timestamps_fallback": len(units) if timestamps_unavailable else 0,
    }

    # Add video-related info if applicable
    if original_video_file:
        response["original_video_file_id"] = original_video_file.id
        response["video_history_id"] = video_history_id

    if lyrics_file_record:
        response["lyrics_file_id"] = lyrics_file_record.id
        response["lyrics_file"] = lyrics_file_record.original_filename
    if subtitle_file_record:
        response["subtitle_file_id"] = subtitle_file_record.id
        response["subtitle_file"] = subtitle_file_record.original_filename
    if text_file_record:
        response["text_file_id"] = text_file_record.id
        response["text_file"] = text_file_record.original_filename

    return response
