"""文件上传（单个/批量）。"""

import hashlib
import json
import shutil
import tempfile
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile

from api.db.file_manager import get_db

router = APIRouter()


def _process_one_upload(db, file: UploadFile, actual_folder_id: Optional[str], desc: Optional[str]) -> dict:
    """Process a single file upload: save temp, hash, dedupe or add_file. Returns result dict."""
    temp_dir = Path(tempfile.gettempdir())
    temp_path = temp_dir / (file.filename or "unnamed")

    with open(temp_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    hasher = hashlib.sha1()
    with open(temp_path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            hasher.update(chunk)
    content_hash = hasher.hexdigest()

    existing_file = db.get_file_by_content_hash(content_hash)
    if existing_file:
        temp_path.unlink(missing_ok=True)
        if desc:
            db.update_file_description(existing_file.id, desc)
            existing_file = db.get_file(existing_file.id)
        return {
            "id": existing_file.id,
            "original_filename": existing_file.original_filename,
            "file_size": existing_file.file_size,
            "duration": existing_file.duration,
            "description": existing_file.description,
            "already_exists": True,
            "message": f"文件已存在: {existing_file.original_filename} (ID: {existing_file.id})",
        }

    ext = Path(file.filename).suffix.lower() if file.filename else ""
    if ext in [".mp3", ".wav", ".flac", ".aac", ".ogg", ".m4a", ".wma", ".opus"]:
        file_type = "audio"
    elif ext in [".mp4", ".avi", ".mkv", ".mov", ".wmv", ".flv", ".webm", ".m4v", ".mpg", ".mpeg"]:
        file_type = "video"
    elif ext in [".srt"]:
        file_type = "subtitle"
    elif ext in [".lrc"]:
        file_type = "lyrics"
    elif ext == ".docx":
        file_type = "docx"
    elif ext == ".txt":
        file_type = "text"
    elif ext == ".pdf":
        file_type = "pdf"
    elif ext == ".xlsx":
        file_type = "xlsx"
    elif ext == ".pptx":
        file_type = "pptx"
    elif ext in [
        ".7z",
        ".rar",
        ".zip.tar",
        ".tar.gz",
        ".tar.bz2",
        ".tar.xz",
        ".tar.zstd",
        ".tar.zlib",
        ".gz",
        ".bz2",
        ".xz",
        ".zstd",
        ".zlib",
    ]:
        file_type = "Compressed "
    else:
        file_type = "unknown"

    new_file = db.add_file(
        source_path=str(temp_path),
        file_type=file_type,
        content_hash=content_hash,
        folder_id=actual_folder_id,
        description=desc,
    )

    return {
        "id": new_file.id,
        "original_filename": new_file.original_filename,
        "file_size": new_file.file_size,
        "duration": new_file.duration,
        "description": new_file.description,
    }


@router.post("/upload")
async def upload_file(
    file: UploadFile = File(...),
    folder_id: Optional[str] = Query(None, description="Target folder ID for the uploaded file"),
    description: Optional[str] = Form(None, description="Optional user description for the file"),
):
    """Upload a file; optional description is stored with the file record."""
    db = get_db()
    desc = (description or "").strip() or None

    actual_folder_id = None
    if folder_id and folder_id not in ("null", "root", ""):
        folder = db.get_folder(folder_id)
        if not folder:
            raise HTTPException(status_code=404, detail="目标文件夹不存在")
        actual_folder_id = folder_id

    return _process_one_upload(db, file, actual_folder_id, desc)


@router.post("/upload-batch")
async def upload_batch(
    files: List[UploadFile] = File(...),
    folder_id: Optional[str] = Query(None, description="Target folder ID for the uploaded files"),
    descriptions: Optional[str] = Form(None, description="JSON array of descriptions, one per file in order"),
):
    """Upload multiple files; each may have its own description (same order as files)."""
    db = get_db()

    actual_folder_id = None
    if folder_id and folder_id not in ("null", "root", ""):
        folder = db.get_folder(folder_id)
        if not folder:
            raise HTTPException(status_code=404, detail="目标文件夹不存在")
        actual_folder_id = folder_id

    desc_list: List[Optional[str]] = []
    if descriptions:
        try:
            raw = json.loads(descriptions)
            if isinstance(raw, list):
                desc_list = [(x or "").strip() or None for x in raw]
        except (json.JSONDecodeError, TypeError):
            pass

    results = []
    for i, file in enumerate(files):
        desc = desc_list[i] if i < len(desc_list) else None
        try:
            result = _process_one_upload(db, file, actual_folder_id, desc)
            results.append(result)
        except Exception as e:
            results.append(
                {
                    "original_filename": file.filename or "unnamed",
                    "error": str(e),
                    "message": f"上传失败: {e}",
                }
            )

    return {"results": results}

