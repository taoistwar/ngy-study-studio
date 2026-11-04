"""离线/录音识别的任务编排：入队、执行、错误翻译。

识别是分钟级的活：模型加载（含强制对齐，实测约 1 分钟）+ 逐段推理，长音频还会更久。
挂在单个 HTTP 请求上，前端 10 分钟就超时并误报「识别失败」，而后端其实还在跑。
因此 POST 只登记离线任务并立即返回，前端用 GET /asr/tasks/{task_id} 轮询进度。
"""

import logging
import tempfile
from datetime import datetime
from pathlib import Path

from fastapi import HTTPException

from api.asr import ASRModel
from api.db.file_manager import (
    MAX_AUDIO_SEGMENT_DURATION,
    DatabaseManager,
    FileRecord,
    get_db,
    split_long_audio,
)
from api.languages import normalize_code
from api.offline_task_manager import TaskCancelled, enqueue_task
from api.telemetry import get_tracer

from .media import extract_audio_from_video, has_audio_stream
from .models import RecognizeRequest
from .pipeline import _friendly_error, _process_units

logger = logging.getLogger(__name__)


def _extract_video_audio(db: DatabaseManager, file: FileRecord) -> FileRecord:
    """把视频里的音轨抽成 wav 并登记为「提取」文件，返回该文件记录。"""
    full_file_path = db.get_full_file_path(file.file_path)

    if not has_audio_stream(str(full_file_path)):
        raise HTTPException(status_code=400, detail="视频文件没有音频轨道，无法识别")

    temp_dir = Path(tempfile.gettempdir())
    temp_audio_path = str(temp_dir / f"{file.id}_extracted_audio.wav")

    with get_tracer(__name__).start_as_current_span(
        "asr.extract_audio",
        attributes={
            "asr.file_id": file.id,
            "media.filename": file.original_filename,
            "media.duration_s": float(file.duration or 0),
        },
    ) as span:
        success, error_msg = extract_audio_from_video(str(full_file_path), temp_audio_path)
        span.set_attribute("asr.extract_audio.ok", success)
    if not success:
        logger.error(f"Failed to extract audio from video {file.id}: {error_msg}")
        raise HTTPException(status_code=500, detail=f"音频提取失败: {error_msg}")

    logger.info(f"Successfully extracted audio from video {file.id} to {temp_audio_path}")

    extracted_audio_file = db.add_file(
        source_path=temp_audio_path,
        original_filename=f"{Path(file.original_filename).stem}_extracted_audio.wav",
        file_type="audio",
        file_category="extract",
        ref_id=file.id,
        folder_id=file.folder_id,  # 派生文件跟随源文件所在目录（课程目录）
    )
    logger.info(f"Added extracted audio file to database: {extracted_audio_file.id}")

    try:
        Path(temp_audio_path).unlink(missing_ok=True)
    except Exception as e:
        logger.warning(f"Failed to clean up temp audio file: {e}")

    return extracted_audio_file


async def _start_offline_task(
    file_id: str,
    request: RecognizeRequest,
    expect_video: bool,
):
    """校验文件后把识别登记为离线任务，返回 task_id 供前端轮询。"""
    db = get_db()
    file = db.get_file(file_id)
    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")

    if expect_video and file.file_type != "video":
        raise HTTPException(status_code=400, detail="只能识别视频文件")
    if not expect_video and file.file_type not in ("audio", "video"):
        raise HTTPException(status_code=400, detail="只能识别音频或视频文件")

    task = enqueue_task(
        "asr_offline",
        f"{'视频识别' if expect_video else '离线识别'} · {file.original_filename}",
        payload={
            "file_id": file_id,
            "expect_video": expect_video,
            "model_name": request.model_name,
            "max_split_duration": request.max_split_duration,
            "generate_lyrics": request.generate_lyrics,
            "generate_subtitle": request.generate_subtitle,
            "generate_text": request.generate_text,
        },
        priority=request.priority,
    )
    return {"task_id": task["id"], "status": "pending", "total": 0}


def _run_offline_job(
    state: dict,
    file_id: str,
    request: RecognizeRequest,
    expect_video: bool,
) -> None:
    """执行整条离线识别链路；由离线任务 worker 或课节字幕任务调用。"""
    db = get_db()
    try:
        if hasattr(state, "check_cancelled"):
            state.check_cancelled()
        state["status"] = "processing"
        file = db.get_file(file_id)
        if not file:
            raise HTTPException(status_code=404, detail="文件不存在")

        extracted_audio_file = None
        if expect_video:
            state["message"] = "正在从视频中提取音频…"
            logger.info(f"Processing video file {file_id}: {file.original_filename}")
            extracted_audio_file = _extract_video_audio(db, file)
            audio_file_path = str(db.get_full_file_path(extracted_audio_file.file_path))
        else:
            audio_file_path = str(db.get_full_file_path(file.file_path))

        max_duration = request.max_split_duration or MAX_AUDIO_SEGMENT_DURATION
        state["message"] = "正在检查音频长度…"

        # 只有超长音频才拆分子文件；短音频直接用原文件识别，避免多出一个音频子文件
        units = split_long_audio(
            db,
            file_id,
            file_record=file,
            max_duration=max_duration,
            file_path_to_split=audio_file_path,
        )
        if not units:
            units = [file]
        is_split = units[0].id != file_id and len(units) > 1

        state["total"] = len(units)
        state["message"] = (
            f"音频较长，已拆分为 {len(units)} 段，开始识别…" if is_split else "开始识别…"
        )

        with get_tracer(__name__).start_as_current_span(
            "asr.transcribe",
            attributes={
                "asr.model": request.model_name,
                "asr.file_id": file_id,
                "asr.units": len(units),
                "asr.split": is_split,
                "asr.video": expect_video,
                "audio.duration_s": float(file.duration or 0),
            },
        ) as span:
            result = _process_units(
                db=db,
                parent_file_id=file_id,
                units=units,
                is_split=is_split,
                model_name=request.model_name,
                generate_lyrics=request.generate_lyrics,
                generate_subtitle=request.generate_subtitle,
                generate_text=request.generate_text,
                original_video_file=file if expect_video else None,
                extracted_audio_file=extracted_audio_file,
                state=state,
            )
            span.set_attribute("asr.segments", len(result.get("segments") or []))
            span.set_attribute("asr.warning_count", len(result.get("warnings") or []))
            span.set_attribute(
                "asr.timestamps_fallback", bool(result.get("timestamps_fallback"))
            )

        if expect_video:
            result["is_video"] = True
            result["video_filename"] = file.original_filename
            result["extracted_audio_file_id"] = (
                extracted_audio_file.id if extracted_audio_file else None
            )

        state["result"] = result
        state["done"] = state["total"]
        state["progress"] = 100.0
        state["status"] = "completed"
        state["message"] = result.get("summary") or "识别完成"
    except TaskCancelled:
        raise
    except HTTPException as e:
        logger.warning(f"ASR task for {file_id} failed: {e.detail}")
        state["status"] = "failed"
        state["error"] = e.detail
    except Exception as e:
        logger.exception(f"ASR task for {file_id} failed: {e}")
        state["status"] = "failed"
        state["error"] = _friendly_error(e)


def run_realtime_recognition(state: dict, file_id: str, model_name: str) -> None:
    """录音识别：对已上传的录音文件跑一次 ASR 并写入识别记录。"""
    db = get_db()
    try:
        state["status"] = "processing"
        state["message"] = "正在加载识别模型…"
        asr = ASRModel()
        asr.load_model(model_name)
        if hasattr(state, "check_cancelled"):
            state.check_cancelled()
        file = db.get_file(file_id)
        if not file:
            raise HTTPException(status_code=404, detail="文件不存在")
        state["message"] = "正在识别录音…"
        with get_tracer(__name__).start_as_current_span(
            "asr.transcribe",
            attributes={
                "asr.model": model_name,
                "asr.file_id": file_id,
                "audio.duration_s": float(file.duration or 0),
            },
        ) as span:
            result = asr.transcribe_file(str(db.get_full_file_path(file.file_path)))
            span.set_attribute("asr.text_chars", len(result.text or ""))

        history_id = db.add_asr_history(
            file_id=file_id,
            text=result.text,
            model_name=model_name,
            language=normalize_code(result.language),
            source_type="realtime",
        )

        state["result"] = {
            "id": history_id,
            "file_id": file_id,
            "text": result.text,
            "model_name": model_name,
            "language": result.language,
            "source_type": "realtime",
            "created_at": datetime.now().isoformat(),
        }
        state["progress"] = 100.0
        state["status"] = "completed"
        state["message"] = "识别完成"
    except TaskCancelled:
        raise
    except Exception as e:
        state["status"] = "failed"
        state["error"] = _friendly_error(e)
        raise
