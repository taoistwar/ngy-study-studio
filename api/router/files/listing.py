"""文件列表、详情、元数据更新，以及批量删除/批量移动。"""

from typing import Optional

from fastapi import APIRouter, HTTPException, Query

from api.db.file_manager import get_db

from .models import BatchDeleteRequest, BatchMoveRequest, FileUpdateRequest

router = APIRouter()


@router.get("")
async def list_files(
    page: int = 1,
    page_size: int = 20,
    folder_id: Optional[str] = Query(None, description="Filter by folder ID (null for root)"),
    search: Optional[str] = Query(None, description="Filter by filename (partial match)"),
    search_id: Optional[str] = Query(None, description="Filter by file ID (partial match)"),
    file_type: Optional[str] = Query(
        None, description="Filter by file type: audio, video, lyrics, subtitles"
    ),
    file_category: Optional[str] = Query(
        None, description="Filter by file category: raw, extract, convert"
    ),
    media_type: Optional[str] = Query(
        None, description="Filter by media type: audio or video (excludes subtitle/lyric files)"
    ),
    sort_by: Optional[str] = Query(
        None, description="Sort field: created_at, original_filename, file_size, duration, file_type, id"
    ),
    sort_order: str = Query("desc", description="Sort order: asc or desc"),
):
    """Get list of audio files with pagination."""
    db = get_db()
    offset = (page - 1) * page_size

    # Handle special value "null" or "root" for root folder
    actual_folder_id = None
    if folder_id and folder_id not in ("null", "root", ""):
        actual_folder_id = folder_id

    if media_type and media_type not in ("audio", "video"):
        media_type = None
    if file_type and file_type not in ("audio", "video", "lyrics", "subtitles"):
        file_type = None
    if file_category and file_category not in ("raw", "extract", "convert"):
        file_category = None

    total = db.count_parent_files(
        folder_id=actual_folder_id,
        search=search,
        search_id=search_id,
        file_type=file_type,
        file_category=file_category,
        media_type=media_type,
    )
    parent_files = db.list_parent_files(
        limit=page_size,
        offset=offset,
        folder_id=actual_folder_id,
        search=search,
        search_id=search_id,
        file_type=file_type,
        file_category=file_category,
        media_type=media_type,
        sort_by=sort_by,
        sort_order=sort_order,
    )
    total_pages = (total + page_size - 1) // page_size if total > 0 else 1

    items = []
    for f in parent_files:
        children = db.get_child_files(f.id)
        items.append(
            {
                "id": f.id,
                "original_filename": f.original_filename,
                "file_type": f.file_type,
                "file_size": f.file_size,
                "duration": f.duration,
                "sample_rate": f.sample_rate,
                "is_lossless": f.is_lossless,
                "bitrate": f.bitrate,
                "created_at": f.created_at,
                "children_count": len(children),
                "folder_id": f.folder_id,
                # Expose additional metadata for UI convenience
                "file_category": f.file_category,
                "content_hash": f.content_hash,
                "description": f.description,
            }
        )

    return {
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_pages": total_pages,
    }


@router.get("/all-parents")
async def list_all_parent_files(
    page: int = 1,
    page_size: int = 20,
    search: Optional[str] = Query(None, description="Filter by filename (partial match)"),
    media_type: Optional[str] = Query(None, description="Filter by media type: audio or video"),
):
    """Get list of all parent/original files across ALL folders.

    This endpoint is specifically for media merge functionality.
    Returns files with file_category != 'child' from all folders.
    """
    db = get_db()
    offset = (page - 1) * page_size

    if media_type and media_type not in ("audio", "video"):
        media_type = None

    total = db.count_all_parent_files(search=search, media_type=media_type)
    parent_files = db.list_all_parent_files(
        limit=page_size,
        offset=offset,
        search=search,
        media_type=media_type,
    )
    total_pages = (total + page_size - 1) // page_size if total > 0 else 1

    items = []
    for f in parent_files:
        children = db.get_child_files(f.id)
        items.append(
            {
                "id": f.id,
                "original_filename": f.original_filename,
                "file_type": f.file_type,
                "file_size": f.file_size,
                "duration": f.duration,
                "sample_rate": f.sample_rate,
                "is_lossless": f.is_lossless,
                "bitrate": f.bitrate,
                "created_at": f.created_at,
                "children_count": len(children),
                "folder_id": f.folder_id,
                "file_category": f.file_category,
                "content_hash": f.content_hash,
                "description": f.description,
            }
        )

    return {
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_pages": total_pages,
    }


@router.post("/batch-delete")
async def batch_delete_files(request: BatchDeleteRequest):
    """Batch delete multiple files."""
    db = get_db()

    deleted_count = 0
    failed_ids = []

    for file_id in request.file_ids:
        file = db.get_file(file_id)
        if not file:
            failed_ids.append(file_id)
            continue

        try:
            db.delete_file(file_id)
            deleted_count += 1
        except Exception:
            failed_ids.append(file_id)

    return {
        "success": True,
        "message": f"成功删除 {deleted_count} 个文件",
        "deleted_count": deleted_count,
        "failed_count": len(failed_ids),
        "failed_ids": failed_ids,
    }


@router.post("/batch-move")
async def batch_move_files(request: BatchMoveRequest):
    """Batch move multiple files to a folder."""
    db = get_db()

    # Validate folder_id if provided
    if request.folder_id is not None:
        folder = db.get_folder(request.folder_id)
        if not folder:
            raise HTTPException(status_code=404, detail="目标文件夹不存在")

    moved_count = 0
    failed_ids = []

    for file_id in request.file_ids:
        file = db.get_file(file_id)
        if not file:
            failed_ids.append(file_id)
            continue

        try:
            success = db.move_file_to_folder(file_id, request.folder_id)
            if success:
                moved_count += 1
            else:
                failed_ids.append(file_id)
        except Exception:
            failed_ids.append(file_id)

    return {
        "success": True,
        "message": f"成功移动 {moved_count} 个文件",
        "moved_count": moved_count,
        "failed_count": len(failed_ids),
        "failed_ids": failed_ids,
    }


@router.get("/{file_id}")
async def get_file(file_id: str):
    """Get file details."""
    db = get_db()
    file = db.get_file(file_id)
    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")

    parent = db.get_parent_file(file_id)
    children = db.get_child_files(file_id)

    return {
        "id": file.id,
        "filename": file.filename,
        "original_filename": file.original_filename,
        "file_path": file.file_path,
        "file_type": file.file_type,
        "mime_type": file.mime_type,
        "file_size": file.file_size,
        "duration": file.duration,
        "sample_rate": file.sample_rate,
        "channels": file.channels,
        "is_lossless": file.is_lossless,
        "bitrate": file.bitrate,
        "folder_id": file.folder_id,
        "file_category": file.file_category,
        "content_hash": file.content_hash,
        "created_at": file.created_at,
        "metadata": file.metadata,
        "parent_id": parent.id if parent else None,
        "parent_filename": parent.original_filename if parent else None,
        "children_count": len(children),
        "video_width": file.video_width,
        "video_height": file.video_height,
        "video_codec": file.video_codec,
        "frame_rate": file.frame_rate,
        "video_bitrate": file.video_bitrate,
        "audio_codec": file.audio_codec,
        "audio_bitrate": file.audio_bitrate,
        "description": file.description,
    }


@router.patch("/{file_id}")
async def update_file(file_id: str, body: FileUpdateRequest):
    """Update file metadata (e.g. description)."""
    db = get_db()
    file = db.get_file(file_id)
    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")
    if body.description is not None:
        db.update_file_description(file_id, body.description)
    updated = db.get_file(file_id)
    if not updated:
        raise HTTPException(status_code=404, detail="文件不存在")
    return {
        "id": updated.id,
        "filename": updated.filename,
        "original_filename": updated.original_filename,
        "file_path": updated.file_path,
        "file_type": updated.file_type,
        "mime_type": updated.mime_type,
        "file_size": updated.file_size,
        "duration": updated.duration,
        "sample_rate": updated.sample_rate,
        "channels": updated.channels,
        "is_lossless": updated.is_lossless,
        "bitrate": updated.bitrate,
        "folder_id": updated.folder_id,
        "file_category": updated.file_category,
        "content_hash": updated.content_hash,
        "created_at": updated.created_at,
        "metadata": updated.metadata,
        "description": updated.description,
        "video_width": updated.video_width,
        "video_height": updated.video_height,
        "video_codec": updated.video_codec,
        "frame_rate": updated.frame_rate,
        "video_bitrate": updated.video_bitrate,
        "audio_codec": updated.audio_codec,
        "audio_bitrate": updated.audio_bitrate,
    }
