"""
File management API routes.
"""

import hashlib
import json
import re
import shutil
import tempfile
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field

from api.db.file_manager import (
    AUDIO_FORMATS,
    FILES_DIR,
    convert_audio_format,
    get_db,
    split_audio_by_silence,
    trim_audio,
)
from api.llm.client import chat_completion
from api.utils import format_duration
from api.utils.subtitle_parser import parse_lrc, parse_srt

router = APIRouter(prefix="/api/files", tags=["files"])


# ============== Pydantic Models ==============


class SplitRequest(BaseModel):
    max_duration: float = 300.0
    snap_search_sec: float = Field(
        2.5,
        ge=0,
        le=15,
        description="达到单段上限时，向前最多回搜该秒数以对齐较低能量（停顿）；0 表示在上限处硬切",
    )


class ConvertRequest(BaseModel):
    target_format: str
    bitrate: str = "192k"


class TrimRequest(BaseModel):
    start_time: float  # Start time in seconds
    end_time: float  # End time in seconds


class PaginatedResponse(BaseModel):
    items: list
    total: int
    page: int
    page_size: int
    total_pages: int


class FolderCreateRequest(BaseModel):
    name: str
    parent_id: Optional[str] = None


class FolderUpdateRequest(BaseModel):
    name: str


class FolderMoveParentRequest(BaseModel):
    parent_id: Optional[str] = None  # None for root


class FolderMoveRequest(BaseModel):
    folder_id: Optional[str] = None  # None for root


class TranslateRequest(BaseModel):
    provider_id: str
    model_id: str
    source_language: str  # 源语言代码，如 zh、en
    target_languages: List[str]  # 单元素列表，即仅一个目标语言
    bilingual: bool = False  # 是否生成双语字幕（源语言 + 目标语言）


class FolderResponse(BaseModel):
    id: str
    name: str
    parent_id: Optional[str] = None
    created_at: str


# ============== Routes ==============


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


class FileUpdateRequest(BaseModel):
    """Request body for updating file metadata (e.g. description)."""

    description: Optional[str] = None


class BatchDeleteRequest(BaseModel):
    file_ids: list[str]


class BatchMoveRequest(BaseModel):
    file_ids: list[str]
    folder_id: Optional[str] = None  # None for root


class SetParentRequest(BaseModel):
    """把文件挂到某个文件下面（成为它的子文件）；parent_id 为 None 表示解除子文件关系。"""

    parent_id: Optional[str] = None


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


def _load_lyrics_or_subtitle_content(db, file_id: str):
    """Load file and parse to lines. Raises HTTPException if not lyrics/subtitles."""
    file = db.get_file(file_id)
    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")
    if file.file_type not in ("lyrics", "subtitles"):
        raise HTTPException(status_code=400, detail="仅支持歌词(lyrics)或字幕(subtitles)类型文件")
    path = db.get_full_file_path(file.file_path)
    if not path.exists():
        raise HTTPException(status_code=404, detail="文件内容不存在")
    content = path.read_text(encoding="utf-8", errors="replace")
    if not content:
        return file, [], "lrc", content
    ext = (path.suffix or "").lower()
    is_srt = ext == ".srt"
    parsed = parse_srt(content) if is_srt else parse_lrc(content)
    lines = [{"time": p["time"], "text": p["text"]} for p in parsed]
    fmt = "srt" if is_srt else "lrc"
    return file, lines, fmt, content


# Target language code -> display name for prompts
TRANSLATE_LANG_NAMES = {
    "en": "英语",
    "zh": "简体中文",
    "ja": "日语",
    "ko": "韩语",
    "fr": "法语",
    "es": "西班牙语",
    "de": "德语",
}

TRANSLATE_BATCH_SIZE = 12


def _translate_batch(
    provider, model_id: str, lang_code: str, lang_name: str, line_texts: List[str], is_last_batch: bool
) -> List[str]:
    """Call LLM to translate a batch of lines. Returns list of translated lines."""
    lang_label = TRANSLATE_LANG_NAMES.get(lang_code, lang_code)
    input_block = "\n".join(line_texts)
    user_content = f"""你是一名专业翻译。将以下歌词/字幕句子翻译成{lang_label}。
要求：只输出翻译结果，每句一行，与输入顺序严格一致；不要输出序号、时间戳或任何解释。

输入（每行一句）：
{input_block}"""
    result = chat_completion(
        base_url=provider.base_url,
        api_key=provider.api_key,
        model=model_id,
        messages=[{"role": "user", "content": user_content}],
        max_tokens=4096,
        temperature=0.3,
        timeout=300.0,
    )
    # 去除大模型可能返回的 <think>...</think> 块
    result = re.sub(r"<think>.*?</think>", "", result, flags=re.DOTALL)
    out_lines = [s.strip() for s in result.strip().split("\n") if s.strip()]
    if len(out_lines) != len(line_texts) and not is_last_batch:
        # Retry with single line if batch count mismatch (optional: could also retry whole batch)
        pass
    # If still mismatch, pad or truncate to match input count
    while len(out_lines) < len(line_texts):
        out_lines.append("")
    return out_lines[: len(line_texts)]


def _write_lrc_from_lines(lines: List[dict], output_path: Path) -> None:
    """Write LRC file from list of {time, text}."""
    with open(output_path, "w", encoding="utf-8") as f:
        for seg in lines:
            t = seg["time"]
            minutes = int(t // 60)
            secs = t % 60
            ts = f"{minutes:02d}:{secs:05.2f}"
            text = (seg.get("text") or "").strip()
            f.write(f"[{ts}]{text}\n")


def _write_srt_from_lines(lines: List[dict], output_path: Path) -> None:
    """Write SRT from list of {time, text}. Use time as start, next time - 0.001 as end."""

    def fmt_ts(seconds: float) -> str:
        h = int(seconds // 3600)
        m = int((seconds % 3600) // 60)
        s = int(seconds % 60)
        ms = int((seconds % 1) * 1000)
        return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"

    with open(output_path, "w", encoding="utf-8") as f:
        for idx, seg in enumerate(lines):
            start = seg["time"]
            if idx + 1 < len(lines):
                end = max(start + 0.01, lines[idx + 1]["time"] - 0.001)
            else:
                end = start + 5.0
            text = (seg.get("text") or "").strip()
            f.write(f"{idx + 1}\n")
            f.write(f"{fmt_ts(start)} --> {fmt_ts(end)}\n")
            f.write(f"{text}\n\n")


@router.get("/{file_id}/content")
async def get_file_content(file_id: str):
    """Get parsed content for lyrics/subtitles file. Returns content, lines, format."""
    db = get_db()
    file, lines, fmt, content = _load_lyrics_or_subtitle_content(db, file_id)
    return {"content": content, "lines": lines, "format": fmt}


@router.post("/{file_id}/translate")
async def translate_file(file_id: str, req: TranslateRequest):
    """Translate lyrics/subtitles to target languages using LLM. Returns new file ids and names."""
    db = get_db()
    file, lines, fmt, _ = _load_lyrics_or_subtitle_content(db, file_id)
    if not lines:
        raise HTTPException(status_code=400, detail="文件无有效句子")

    provider = db.get_llm_provider(req.provider_id)
    if not provider:
        raise HTTPException(status_code=404, detail="大模型提供方不存在")
    models = []
    try:
        models = json.loads(provider.models_json) if provider.models_json else []
    except Exception:
        pass
    model_obj = next((m for m in models if m.get("id") == req.model_id), None)
    if not model_obj:
        raise HTTPException(status_code=400, detail="未找到指定模型")

    if not req.target_languages:
        raise HTTPException(status_code=400, detail="请至少选择一种目标语言")

    for lang in req.target_languages:
        if lang == req.source_language:
            raise HTTPException(
                status_code=400,
                detail="目标语言不能与源语言相同，请更换目标语言或源语言",
            )

    stem = Path(file.original_filename).stem
    ext = ".lrc" if fmt == "lrc" else ".srt"
    folder_id = getattr(file, "folder_id", None)
    created = []

    for lang in req.target_languages:
        lines_target_only = []
        lines_bilingual = []  # 仅当 req.bilingual 时使用
        for i in range(0, len(lines), TRANSLATE_BATCH_SIZE):
            batch = lines[i : i + TRANSLATE_BATCH_SIZE]
            line_texts = [b["text"] for b in batch]
            lang_name = TRANSLATE_LANG_NAMES.get(lang, lang)
            is_last = i + TRANSLATE_BATCH_SIZE >= len(lines)
            out_texts = _translate_batch(provider, req.model_id, lang, lang_name, line_texts, is_last)
            for j, orig in enumerate(batch):
                trans = out_texts[j] if j < len(out_texts) else ""
                lines_target_only.append({"time": orig["time"], "text": trans})
                if req.bilingual:
                    src = orig.get("text") or ""
                    line_text = f"{src} / {trans}" if (src and trans) else (trans or src)
                    lines_bilingual.append({"time": orig["time"], "text": line_text})

        # 1) 仅目标语言
        out_filename_target = f"{stem}_{lang}{ext}"
        out_path_target = FILES_DIR / out_filename_target
        if fmt == "lrc":
            _write_lrc_from_lines(lines_target_only, out_path_target)
        else:
            _write_srt_from_lines(lines_target_only, out_path_target)
        new_file = db.add_file(
            source_path=str(out_path_target),
            original_filename=out_filename_target,
            file_type=file.file_type,
            file_category="convert",
            folder_id=folder_id,
        )
        created.append({"id": new_file.id, "original_filename": new_file.original_filename})

        # 2) 双语（源 + 目标），仅当勾选双语时
        if req.bilingual:
            out_filename_bilingual = f"{stem}_{lang}_bilingual{ext}"
            out_path_bilingual = FILES_DIR / out_filename_bilingual
            if fmt == "lrc":
                _write_lrc_from_lines(lines_bilingual, out_path_bilingual)
            else:
                _write_srt_from_lines(lines_bilingual, out_path_bilingual)
            new_file_b = db.add_file(
                source_path=str(out_path_bilingual),
                original_filename=out_filename_bilingual,
                file_type=file.file_type,
                file_category="convert",
                folder_id=folder_id,
            )
            created.append({"id": new_file_b.id, "original_filename": new_file_b.original_filename})

    return {"files": created}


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
        return {
            "success": False,
            "message": f"文件时长 ({format_duration(file.duration)}) 已在限制范围内，无需拆分",
        }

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
        output_files = split_audio_by_silence(
            str(full_file_path),
            min_segment_duration=min_seg,
            max_segment_duration=request.max_duration,
            output_dir=str(full_file_path.parent),
            output_format=original_ext.lstrip(".") if original_ext else None,
            snap_search_sec=request.snap_search_sec,
        )

        if len(output_files) < 1:
            return {"success": False, "message": "拆分失败：未生成任何文件"}

        if len(output_files) == 1:
            return {"success": False, "message": "文件已足够短，无需拆分"}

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

    except Exception as e:
        return {"success": False, "message": f"拆分失败: {str(e)}"}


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
        output_path, error = trim_audio(
            file_path=str(full_file_path),
            start_time=request.start_time,
            end_time=request.end_time,
            output_format=original_ext.lstrip(".") if original_ext else "wav",
        )

        if error:
            return {"success": False, "message": f"剪切失败：{error}"}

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

    except Exception as e:
        return {"success": False, "message": f"剪切失败：{str(e)}"}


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
        output_path, error = convert_audio_format(
            file_path=str(full_file_path),
            target_format=request.target_format,
            bitrate=request.bitrate,
            custom_filename=Path(file.original_filename).stem,
        )

        if error:
            return {"success": False, "message": f"转换失败：{error}"}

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

    except Exception as e:
        return {"success": False, "message": f"转换失败：{str(e)}"}


# ============== Folder Routes ==============


@router.get("/folders/tree")
async def get_folder_tree():
    """Get all folders as a tree structure."""
    db = get_db()
    folders = db.list_all_folders()

    # Build tree structure
    folder_map = {}
    root_folders = []

    for folder in folders:
        folder_data = {
            "id": folder.id,
            "name": folder.name,
            "parent_id": folder.parent_id,
            "created_at": folder.created_at,
            "children": [],
        }
        folder_map[folder.id] = folder_data

    for folder in folders:
        if folder.parent_id is None:
            root_folders.append(folder_map[folder.id])
        else:
            parent = folder_map.get(folder.parent_id)
            if parent:
                parent["children"].append(folder_map[folder.id])

    return {
        "folders": root_folders,
        "all_folders": [
            {"id": f.id, "name": f.name, "parent_id": f.parent_id, "created_at": f.created_at} for f in folders
        ],
    }


@router.get("/folders/list")
async def list_folders(parent_id: Optional[str] = Query(None, description="Parent folder ID (null for root)")):
    """List folders by parent ID."""
    db = get_db()

    # Handle special values
    actual_parent_id = None
    if parent_id and parent_id not in ("null", "root", ""):
        actual_parent_id = parent_id

    folders = db.list_folders(parent_id=actual_parent_id)

    return [{"id": f.id, "name": f.name, "parent_id": f.parent_id, "created_at": f.created_at} for f in folders]


@router.post("/folders")
async def create_folder(request: FolderCreateRequest):
    """Create a new folder. Supports nested paths like 'a/b/c' or 'a\\b\\c'.
    If the path already exists, returns the existing folder.
    """
    db = get_db()

    if not request.name or not request.name.strip():
        raise HTTPException(status_code=400, detail="文件夹名称不能为空")

    # Support nested paths - get or create the entire path
    folder = db.get_or_create_folder_path(request.name.strip(), parent_id=request.parent_id)

    return {"id": folder.id, "name": folder.name, "parent_id": folder.parent_id, "created_at": folder.created_at}


@router.get("/folders/{folder_id}")
async def get_folder(folder_id: str):
    """Get folder details."""
    db = get_db()
    folder = db.get_folder(folder_id)

    if not folder:
        raise HTTPException(status_code=404, detail="文件夹不存在")

    return {"id": folder.id, "name": folder.name, "parent_id": folder.parent_id, "created_at": folder.created_at}


@router.put("/folders/{folder_id}")
async def update_folder(folder_id: str, request: FolderUpdateRequest):
    """Update folder name."""
    db = get_db()

    folder = db.get_folder(folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="文件夹不存在")

    if not request.name or not request.name.strip():
        raise HTTPException(status_code=400, detail="文件夹名称不能为空")

    success = db.update_folder(folder_id, request.name.strip())

    if success:
        return {"success": True, "message": "更新成功"}
    else:
        raise HTTPException(status_code=500, detail="更新失败")


@router.delete("/folders/{folder_id}")
async def delete_folder(folder_id: str):
    """Delete a folder and all its contents (subfolders and files)."""
    db = get_db()

    folder = db.get_folder(folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="文件夹不存在")

    deleted_folders, deleted_files, deleted_history, deleted_children = db.delete_folder(folder_id)

    total_deleted = deleted_files + deleted_children

    return {
        "success": True,
        "message": f"已删除 {deleted_folders} 个文件夹，{total_deleted} 个文件",
        "deleted_folders": deleted_folders,
        "deleted_files": deleted_files,
        "deleted_children": deleted_children,
        "deleted_history": deleted_history,
    }


@router.put("/folders/{folder_id}/move")
async def move_folder(folder_id: str, request: FolderMoveParentRequest):
    """Move a folder to a new parent. parent_id=None means root. Cannot move into self or descendants."""
    db = get_db()

    folder = db.get_folder(folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="文件夹不存在")

    if request.parent_id is not None:
        parent = db.get_folder(request.parent_id)
        if not parent:
            raise HTTPException(status_code=404, detail="目标文件夹不存在")

    success = db.move_folder(folder_id, request.parent_id)

    if success:
        return {"success": True, "message": "移动成功"}
    raise HTTPException(status_code=400, detail="无法移动到此位置（不能移动到自身或子目录下）")


@router.post("/{file_id}/move")
async def move_file(file_id: str, request: FolderMoveRequest):
    """Move a file to a folder."""
    db = get_db()

    file = db.get_file(file_id)
    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")

    # Validate folder_id if provided
    if request.folder_id is not None:
        folder = db.get_folder(request.folder_id)
        if not folder:
            raise HTTPException(status_code=404, detail="目标文件夹不存在")

    success = db.move_file_to_folder(file_id, request.folder_id)

    if success:
        return {"success": True, "message": "移动成功"}
    else:
        raise HTTPException(status_code=500, detail="移动失败")


@router.post("/{file_id}/set-parent")
async def set_file_parent(file_id: str, request: SetParentRequest):
    """把文件挂到另一个文件下面（成为它的子文件），或解除子文件关系。

    子文件不会再出现在文件列表里，只在父文件的「子文件列表」中，随父文件一起删除。
    """
    db = get_db()

    file = db.get_file(file_id)
    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")

    parent_id = (request.parent_id or "").strip() or None

    if parent_id is None:
        # 解除子文件关系，回到顶层文件列表
        if not db.set_file_parent(file_id, None, "raw"):
            raise HTTPException(status_code=500, detail="解除子文件失败")
        return {"success": True, "message": f"{file.original_filename} 已移出子文件", "parent_id": None}

    if parent_id == file_id:
        raise HTTPException(status_code=400, detail="不能把文件设置为自己的子文件")

    parent = db.get_file(parent_id)
    if not parent:
        raise HTTPException(status_code=404, detail="父文件不存在")

    # 顺着 ref_id 往上找，避免把文件挂到它自己的子文件下面形成环
    seen = set()
    cursor_id: Optional[str] = parent_id
    while cursor_id and cursor_id not in seen:
        if cursor_id == file_id:
            raise HTTPException(status_code=400, detail="不能把文件挂到它自己的子文件下面")
        seen.add(cursor_id)
        cursor_record = db.get_file(cursor_id)
        cursor_id = cursor_record.ref_id if cursor_record else None

    children = db.get_child_files(file_id)
    if not db.set_file_parent(file_id, parent_id, "child"):
        raise HTTPException(status_code=500, detail="设置为子文件失败")

    message = f"{file.original_filename} 已设为 {parent.original_filename} 的子文件"
    if children:
        message += f"（它自己的 {len(children)} 个子文件仍挂在它下面）"
    return {
        "success": True,
        "message": message,
        "parent_id": parent_id,
        "parent_filename": parent.original_filename,
    }
