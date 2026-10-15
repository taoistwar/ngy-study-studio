"""
History API routes.
"""

import json
from pathlib import Path
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, HTTPException, Query, Body
from fastapi.responses import FileResponse
from pydantic import BaseModel

from api.db.file_manager import get_db

router = APIRouter(prefix="/api/history", tags=["history"])


class HistoryFilters(BaseModel):
    start_date: Optional[str] = None
    end_date: Optional[str] = None
    search_text: Optional[str] = None


@router.get("")
async def list_history(
    page: int = 1,
    page_size: int = 20,
    start_date: Optional[str] = Query(None, description="开始日期 (YYYY-MM-DD)"),
    end_date: Optional[str] = Query(None, description="结束日期 (YYYY-MM-DD)"),
    search_text: Optional[str] = Query(None, description="搜索文本（匹配文件名和识别文本）"),
):
    """Get list of ASR history with pagination and search."""
    db = get_db()
    offset = (page - 1) * page_size

    filters = HistoryFilters()
    if start_date:
        try:
            filters.start_date = datetime.strptime(start_date, "%Y-%m-%d").isoformat()
        except ValueError:
            pass
    if end_date:
        try:
            filters.end_date = datetime.strptime(end_date, "%Y-%m-%d").replace(
                hour=23, minute=59, second=59
            ).isoformat()
        except ValueError:
            pass
    if search_text:
        filters.search_text = search_text

    total = db.count_asr_history(filters)
    histories = db.list_asr_history(limit=page_size, offset=offset, filters=filters)
    total_pages = (total + page_size - 1) // page_size if total > 0 else 1

    items = []
    for h in histories:
        text = h.get("text")
        # 只返回文本的前100个字符作为预览
        text_preview = text[:100] + ("..." if len(text) > 100 else "") if text else ""
        items.append(
            {
                "id": h.get("id"),
                "file_id": h.get("file_id"),
                "text_preview": text_preview,
                "model_name": h.get("model_name"),
                "language": h.get("language"),
                "source_type": h.get("source_type"),
                "created_at": h.get("created_at"),
                "original_filename": h.get("original_filename"),
            }
        )

    return {
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_pages": total_pages,
    }


@router.get("/{history_id}")
async def get_history(history_id: str):
    """Get ASR history details."""
    db = get_db()
    history = db.get_asr_history(history_id)

    if not history:
        raise HTTPException(status_code=404, detail="历史记录不存在")

    metadata = {}
    if history.get("metadata"):
        try:
            metadata = json.loads(history.get("metadata"))
        except:
            pass

    result = {
        "id": history.get("id"),
        "file_id": history.get("file_id"),
        "text": history.get("text"),
        "model_name": history.get("model_name"),
        "language": history.get("language"),
        "source_type": history.get("source_type"),
        "created_at": history.get("created_at"),
        "original_filename": history.get("original_filename"),
        "metadata": metadata,
    }

    # Get file info
    file_record = db.get_file(history.get("file_id"))
    if file_record:
        result["file"] = {
            "id": file_record.id,
            "filename": file_record.filename,
            "original_filename": file_record.original_filename,
            "file_path": file_record.file_path,
            "file_type": file_record.file_type,
            "mime_type": file_record.mime_type,
            "file_size": file_record.file_size,
            "duration": file_record.duration,
            "sample_rate": file_record.sample_rate,
            "channels": file_record.channels,
            "is_lossless": file_record.is_lossless,
            "bitrate": file_record.bitrate,
            "created_at": file_record.created_at,
        }

    return result


@router.delete("/{history_id}")
async def delete_history(history_id: str):
    """Delete an ASR history record."""
    db = get_db()

    history = db.get_asr_history(history_id)
    if not history:
        raise HTTPException(status_code=404, detail="历史记录不存在")

    db.delete_asr_history(history_id)

    return {"success": True, "message": "删除成功"}


@router.get("/file/{file_id}")
async def get_file_history(file_id: str):
    """Get ASR history for a specific file (includes full text for detail view)."""
    db = get_db()
    histories = db.get_asr_history_by_file(file_id)

    items = []
    for h in histories:
        text = h.get("text") or ""
        text_preview = (text[:100] + ("..." if len(text) > 100 else "")) if text else ""
        items.append(
            {
                "id": h.get("id"),
                "file_id": h.get("file_id"),
                "text": text,
                "text_preview": text_preview,
                "model_name": h.get("model_name"),
                "language": h.get("language"),
                "source_type": h.get("source_type"),
                "created_at": h.get("created_at"),
                "original_filename": h.get("original_filename"),
            }
        )
    return items


@router.get("/{history_id}/download/lyrics")
async def download_lyrics(history_id: str):
    """Download LRC lyrics file for a history record."""
    db = get_db()
    history = db.get_asr_history(history_id)

    if not history:
        raise HTTPException(status_code=404, detail="历史记录不存在")

    metadata = {}
    if history.get("metadata"):
        try:
            metadata = json.loads(history.get("metadata"))
        except:
            pass

    lyrics_file = metadata.get("lyrics_file")
    if not lyrics_file:
        raise HTTPException(status_code=404, detail="该记录没有歌词文件")

    file_record = db.get_file(history.get("file_id"))
    if not file_record:
        raise HTTPException(status_code=404, detail="关联文件不存在")

    lyrics_path = db.get_full_file_path(file_record.file_path).parent / lyrics_file
    if not lyrics_path.exists():
        raise HTTPException(status_code=404, detail="歌词文件不存在")

    return FileResponse(
        path=str(lyrics_path),
        filename=lyrics_file,
        media_type="text/plain",
    )


@router.get("/{history_id}/download/subtitle")
async def download_subtitle(history_id: str):
    """Download SRT subtitle file for a history record."""
    db = get_db()
    history = db.get_asr_history(history_id)

    if not history:
        raise HTTPException(status_code=404, detail="历史记录不存在")

    metadata = {}
    if history.get("metadata"):
        try:
            metadata = json.loads(history.get("metadata"))
        except:
            pass

    subtitle_file = metadata.get("subtitle_file")
    if not subtitle_file:
        raise HTTPException(status_code=404, detail="该记录没有字幕文件")

    file_record = db.get_file(history.get("file_id"))
    if not file_record:
        raise HTTPException(status_code=404, detail="关联文件不存在")

    subtitle_path = db.get_full_file_path(file_record.file_path).parent / subtitle_file
    if not subtitle_path.exists():
        raise HTTPException(status_code=404, detail="字幕文件不存在")

    return FileResponse(
        path=str(subtitle_path),
        filename=subtitle_file,
        media_type="text/plain",
    )


class UpdateHistoryRequest(BaseModel):
    text: Optional[str] = None


@router.put("/{history_id}")
async def update_history(history_id: str, request: UpdateHistoryRequest):
    """Update ASR history text."""
    db = get_db()
    history = db.get_asr_history(history_id)

    if not history:
        raise HTTPException(status_code=404, detail="历史记录不存在")

    if request.text is not None:
        db.update_asr_history(history_id, text=request.text)

    return {"success": True, "message": "更新成功"}


@router.put("/{history_id}/lyrics")
async def update_lyrics(history_id: str, content: str = Body(..., embed=False)):
    """Update lyrics for a history record and regenerate the lyrics file."""
    db = get_db()
    history = db.get_asr_history(history_id)

    if not history:
        raise HTTPException(status_code=404, detail="历史记录不存在")

    file_record = db.get_file(history.get("file_id"))
    if not file_record:
        raise HTTPException(status_code=404, detail="关联文件不存在")

    metadata = {}
    if history.get("metadata"):
        try:
            metadata = json.loads(history.get("metadata"))
        except:
            pass

    original_filename = file_record.original_filename
    lrc_filename = Path(original_filename).stem + ".lrc"
    lrc_path = db.get_full_file_path(file_record.file_path).parent / lrc_filename

    with open(lrc_path, "w", encoding="utf-8") as f:
        f.write(content)

    lyrics_file_id = metadata.get("lyrics_file_id")
    if lyrics_file_id:
        old_file = db.get_file(lyrics_file_id)
        if old_file:
            try:
                db.get_full_file_path(old_file.file_path).unlink(missing_ok=True)
            except Exception:
                pass

    new_file_record = db.add_file(
        source_path=str(lrc_path),
        original_filename=lrc_filename,
        file_type="text",
        file_category="convert",
        ref_id=file_record.id,
    )

    metadata["lyrics_file_id"] = new_file_record.id
    metadata["lyrics_file"] = lrc_filename

    db.update_asr_history(history_id, metadata=metadata)

    return {"success": True, "lyrics_file_id": new_file_record.id, "lyrics_file": lrc_filename}


@router.put("/{history_id}/subtitle")
async def update_subtitle(history_id: str, content: str = Body(..., embed=False)):
    """Update subtitle for a history record and regenerate the subtitle file."""
    db = get_db()
    history = db.get_asr_history(history_id)

    if not history:
        raise HTTPException(status_code=404, detail="历史记录不存在")

    file_record = db.get_file(history.get("file_id"))
    if not file_record:
        raise HTTPException(status_code=404, detail="关联文件不存在")

    metadata = {}
    if history.get("metadata"):
        try:
            metadata = json.loads(history.get("metadata"))
        except:
            pass

    original_filename = file_record.original_filename
    srt_filename = Path(original_filename).stem + ".srt"
    srt_path = db.get_full_file_path(file_record.file_path).parent / srt_filename

    with open(srt_path, "w", encoding="utf-8") as f:
        f.write(content)

    subtitle_file_id = metadata.get("subtitle_file_id")
    if subtitle_file_id:
        old_file = db.get_file(subtitle_file_id)
        if old_file:
            try:
                db.get_full_file_path(old_file.file_path).unlink(missing_ok=True)
            except Exception:
                pass

    new_file_record = db.add_file(
        source_path=str(srt_path),
        original_filename=srt_filename,
        file_type="text",
        file_category="convert",
        ref_id=file_record.id,
    )

    metadata["subtitle_file_id"] = new_file_record.id
    metadata["subtitle_file"] = srt_filename

    db.update_asr_history(history_id, metadata=metadata)

    return {"success": True, "subtitle_file_id": new_file_record.id, "subtitle_file": srt_filename}
