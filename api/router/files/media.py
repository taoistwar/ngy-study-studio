"""文件删除、子文件管理，以及音频拆分/剪切/格式转换。"""

import asyncio
import logging
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException, Query

from api.db.file_manager import (
    AUDIO_FORMATS,
    convert_audio_format,
    get_db,
    split_audio_by_silence,
    trim_audio,
)
from api.utils import format_duration

from .models import ConvertRequest, SplitRequest, TrimRequest

router = APIRouter()
logger = logging.getLogger(__name__)


@router.delete("/{file_id}")
async def delete_file(file_id: str):
    """Delete a file."""
    db = get_db()

    file = db.get_file(file_id)
    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")

    deleted_files, deleted_history, deleted_children = db.delete_file(file_id)

    return {
        "success": True,
        "message": f"已删除 {deleted_files} 个文件，{deleted_history} 条历史记录",
    }


@router.get("/{file_id}/children")
async def get_children(
    file_id: str,
    file_category: Optional[str] = Query(
        None, description="Filter by file category: 'child' for child files, 'related' for non-child files"
    ),
):
    """Get child files of a parent file.

    Args:
        file_id: Parent file ID
        file_category: Optional filter - 'child' returns only child files, 'related' returns non-child files
    """
    db = get_db()
    file = db.get_file(file_id)
    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")

    if file_category == "related":
        # Get related files (file_category != 'child')
        files = db.get_related_files_by_parent(file_id)

        # 派生文件（识别出的歌词/字幕、视频提取的音频）自己没有下级，它的「相关文件」
        # 取「来源文件 + 同一来源产出的其它文件」，这样音频、歌词、字幕互为相关、可互相跳转
        if file.ref_id and file.file_category != "child":
            source = db.get_file(file.ref_id)
            siblings = [
                f for f in db.get_related_files_by_parent(file.ref_id) if f.id != file_id
            ]
            files = ([source] if source else []) + siblings
    else:
        # Get all ref files (default behavior)
        # files = db.get_ref_files(file_id)
        files = db.get_child_files(file_id)

    return [
        {
            "id": f.id,
            "original_filename": f.original_filename,
            "file_path": f.file_path,
            "file_type": f.file_type,
            "mime_type": f.mime_type,
            "file_size": f.file_size,
            "duration": f.duration,
            "sample_rate": f.sample_rate,
            "is_lossless": f.is_lossless,
            "bitrate": f.bitrate,
            "created_at": f.created_at,
            "file_category": f.file_category,
            "description": f.description,
        }
        for f in files
    ]


@router.delete("/{file_id}/children")
async def delete_children(file_id: str):
    """Delete all child files of a parent file."""
    db = get_db()

    file = db.get_file(file_id)
    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")

    children = db.get_child_files(file_id)
    if not children:
        return {"success": True, "message": "没有子文件需要删除", "deleted_files": 0, "deleted_history": 0}

    deleted_files, deleted_history = db.delete_child_files(file_id)

    return {
        "success": True,
        "message": f"已删除 {deleted_files} 个子文件，{deleted_history} 条识别记录",
        "deleted_files": deleted_files,
        "deleted_history": deleted_history,
    }


@router.post("/{file_id}/split")
async def split_file(file_id: str, request: SplitRequest):
    """Split an audio file."""
    db = get_db()
    file = db.get_file(file_id)

    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")

    if file.file_type != "audio":
        raise HTTPException(status_code=400, detail="只能拆分音频文件")

    if file.duration and file.duration <= request.max_duration:
        raise HTTPException(
            status_code=400,
            detail=f"文件时长 ({format_duration(file.duration)}) 已在限制范围内，无需拆分",
        )

    # Check and delete existing child files before splitting
    existing_children = db.get_child_files(file_id)
    if existing_children:
        deleted_files, deleted_history = db.delete_child_files(file_id)

    try:
        # Get full file path for processing
        full_file_path = db.get_full_file_path(file.file_path)
        original_ext = Path(file.original_filename).suffix.lower()
        # When max is small (e.g. 30s), default min=30 would drop short tail segments
        min_seg = min(30.0, max(request.max_duration * 0.5, 1.0))
        # ffmpeg 会跑几十秒到几分钟，放线程里避免阻塞整个事件循环
        output_files = await asyncio.to_thread(
            split_audio_by_silence,
            str(full_file_path),
            min_segment_duration=min_seg,
            max_segment_duration=request.max_duration,
            output_dir=str(full_file_path.parent),
            output_format=original_ext.lstrip(".") if original_ext else None,
            snap_search_sec=request.snap_search_sec,
        )

        if len(output_files) < 1:
            raise HTTPException(status_code=500, detail="拆分失败：未生成任何文件")

        if len(output_files) == 1:
            raise HTTPException(status_code=400, detail="文件已足够短，无需拆分")

        for output_path in output_files:
            db.add_file(
                source_path=output_path,
                file_type="audio",
                file_category="child",
                ref_id=file_id,
            )

        return {
            "success": True,
            "message": f"已拆分为 {len(output_files)} 个文件",
        }

    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("拆分音频失败：%s", file_id)
        raise HTTPException(status_code=500, detail=f"拆分失败：{exc}") from exc


@router.post("/{file_id}/trim")
async def trim_file(file_id: str, request: TrimRequest):
    """Trim an audio or video file to specified time range.

    Creates a new file from the specified start time to end time.
    The new file is saved as a separate original file (not as a child).
    """
    db = get_db()
    file = db.get_file(file_id)

    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")

    if file.file_type not in ("audio", "video"):
        raise HTTPException(status_code=400, detail="只能剪切音频或视频文件")

    # Validate time range
    if request.start_time < 0:
        raise HTTPException(status_code=400, detail="开始时间不能为负数")

    if request.end_time <= request.start_time:
        raise HTTPException(status_code=400, detail="结束时间必须大于开始时间")

    if file.duration and request.end_time > file.duration:
        raise HTTPException(
            status_code=400,
            detail=f"结束时间 ({format_duration(request.end_time)}) 超出文件时长 ({format_duration(file.duration)})",
        )

    try:
        # Get full file path for processing
        full_file_path = db.get_full_file_path(file.file_path)
        original_ext = Path(file.original_filename).suffix.lower()
        output_path, error = await asyncio.to_thread(
            trim_audio,
            file_path=str(full_file_path),
            start_time=request.start_time,
            end_time=request.end_time,
            output_format=original_ext.lstrip(".") if original_ext else "wav",
        )

        if error:
            raise HTTPException(status_code=500, detail=f"剪切失败：{error}")

        # Create as new original file
        duration = request.end_time - request.start_time

        new_file = db.add_file(
            source_path=str(output_path),
            file_type=file.file_type,
            file_category="convert",
            ref_id=file_id,
        )

        return {
            "success": True,
            "message": f"剪切成功！新文件时长: {format_duration(duration)}",
            "new_file_id": new_file.id,
            "duration": duration,
        }

    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("剪切文件失败：%s", file_id)
        raise HTTPException(status_code=500, detail=f"剪切失败：{exc}") from exc


@router.post("/{file_id}/convert")
async def convert_file(file_id: str, request: ConvertRequest):
    """Convert audio file to another format."""
    db = get_db()
    file = db.get_file(file_id)

    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")

    if file.file_type != "audio":
        raise HTTPException(status_code=400, detail="只能转换音频文件")

    if request.target_format not in AUDIO_FORMATS:
        raise HTTPException(status_code=400, detail="不支持的目标格式")

    try:
        # Get full file path for processing
        full_file_path = db.get_full_file_path(file.file_path)
        output_path, error = await asyncio.to_thread(
            convert_audio_format,
            file_path=str(full_file_path),
            target_format=request.target_format,
            bitrate=request.bitrate,
            custom_filename=Path(file.original_filename).stem,
        )

        if error:
            raise HTTPException(status_code=500, detail=f"转换失败：{error}")

        # Create as new original file
        new_file = db.add_file(
            source_path=str(output_path),
            file_type="audio",
            file_category="convert",
            ref_id=file_id,
        )

        return {
            "success": True,
            "message": f"转换成功！新文件 ID: {new_file.id[:8]}...",
            "new_file_id": new_file.id,
        }

    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("转换音频格式失败：%s", file_id)
        raise HTTPException(status_code=500, detail=f"转换失败：{exc}") from exc
