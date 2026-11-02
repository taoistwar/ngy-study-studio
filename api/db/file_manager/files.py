"""
文件表读写：入库、查询、删除、按目录/父文件分页列表。
"""

from __future__ import annotations

import logging
import json
import os
import shutil
import sqlite3
import uuid
from datetime import datetime
from pathlib import Path
from typing import List, Optional, Tuple

from .records import (
    FILES_DIR,
    FileRecord,
    calculate_file_sha1,
)

from .audio_info import (
    get_audio_bitrate,
    get_media_metadata,
    is_lossless_audio,
)


logger = logging.getLogger(__name__)


class FilesMixin:
    """文件表读写：入库、查询、删除、按目录/父文件分页列表。（DatabaseManager 继承本 mixin）。"""

    def delete_child_files(self, parent_file_id: str) -> Tuple[int, int]:
        """Delete all child files of a parent file and their ASR history.

        Returns:
            Tuple of (deleted_files_count, deleted_history_count)
        """
        children = self.get_child_files(parent_file_id)
        deleted_files = 0
        deleted_history = 0

        conn = self._get_conn()
        cursor = conn.cursor()

        for child in children:
            # Delete ASR history for this file
            cursor.execute("DELETE FROM asr_history WHERE file_id = ?", (child.id,))
            deleted_history += cursor.rowcount

            # Delete physical file (use full path)
            file_path = self.get_full_file_path(child.file_path)
            if file_path.exists():
                file_path.unlink()

            # Delete file reference
            cursor.execute("DELETE FROM files WHERE id = ?", (child.id,))
            deleted_files += 1

        conn.commit()
        conn.close()

        return deleted_files, deleted_history

    @staticmethod
    def get_full_file_path(relative_path: str) -> Path:
        """Get full absolute path from relative path stored in database.

        Args:
            relative_path: Relative path stored in database (e.g., "379dd345.wav")

        Returns:
            Absolute Path object
        """
        # If it's already an absolute path (legacy data), return it directly
        if os.path.isabs(relative_path):
            return Path(relative_path)
        # Otherwise, join with FILES_DIR
        return FILES_DIR / relative_path

    def _row_to_file(self, row: sqlite3.Row) -> FileRecord:
        """Convert database row to FileRecord."""
        # Convert SQLite BOOLEAN (0/1) to Python bool
        is_lossless_raw = row["is_lossless"]
        if is_lossless_raw is not None:
            is_lossless = bool(is_lossless_raw)
        else:
            is_lossless = None

        # Get stored file path (could be relative or absolute for legacy data)
        stored_file_path = row["file_path"]

        # Get full path for filename extraction
        full_path = self.get_full_file_path(stored_file_path)
        ext = full_path.suffix

        return FileRecord(
            id=row["id"],
            filename=full_path.name,
            original_filename=row["original_filename"],
            file_path=stored_file_path,  # Keep the stored path (relative)
            file_type=row["file_type"],
            mime_type=row["mime_type"],
            file_size=row["file_size"],
            file_category=row["file_category"] if "file_category" in row.keys() else "raw",
            ref_id=row["ref_id"] if "ref_id" in row.keys() else None,
            content_hash=row["content_hash"] if "content_hash" in row.keys() else None,
            folder_id=row["folder_id"] if "folder_id" in row.keys() else None,
            duration=row["duration"],
            sample_rate=row["sample_rate"],
            channels=row["channels"],
            is_lossless=is_lossless,
            bitrate=row["bitrate"],
            created_at=row["created_at"],
            metadata=json.loads(row["metadata"]) if row["metadata"] else {},
            video_width=row["video_width"] if "video_width" in row.keys() else None,
            video_height=row["video_height"] if "video_height" in row.keys() else None,
            video_codec=row["video_codec"] if "video_codec" in row.keys() else None,
            frame_rate=row["frame_rate"] if "frame_rate" in row.keys() else None,
            video_bitrate=row["video_bitrate"] if "video_bitrate" in row.keys() else None,
            audio_codec=row["audio_codec"] if "audio_codec" in row.keys() else None,
            audio_bitrate=row["audio_bitrate"] if "audio_bitrate" in row.keys() else None,
            description=row["description"] if "description" in row.keys() else None,
        )

    def add_file(
        self,
        source_path: str,
        original_filename: Optional[str] = None,
        file_type: Optional[str] = None,
        file_category: str = "raw",
        ref_id: Optional[str] = None,
        content_hash: Optional[str] = None,
        folder_id: Optional[str] = None,
        metadata: Optional[dict] = None,
        description: Optional[str] = None,
    ) -> FileRecord:
        """Add a file to the system.

        Args:
            source_path: Path to source file
            original_filename: Original filename (default: source filename)
            file_type: File type (default: auto-detect)
            file_category: File category - 'raw', 'child', 'convert' (default: 'raw')
            ref_id: Reference to original file ID (default: None)
            content_hash: SHA1 hash of file content (default: auto-calculate)
            folder_id: Reference to folder ID (default: None)
            metadata: Optional metadata dict (e.g. {"tts_voice_id": "..."}) (default: {})
        """
        src_path = Path(source_path)
        if not src_path.exists():
            raise FileNotFoundError(f"File not found: {src_path}")

        original_filename = original_filename or src_path.name
        file_id = str(uuid.uuid4())[:8]
        ext = src_path.suffix.lower()

        # Determine file type and mime type
        audio_exts = {".wav", ".mp3", ".flac", ".ogg", ".m4a", ".aac", ".wma"}
        video_exts = {".mp4", ".avi", ".mkv", ".mov", ".webm", ".flv", ".wmv"}
        if file_type is None:
            if ext in audio_exts:
                file_type = "audio"
            elif ext in video_exts:
                file_type = "video"
            elif ext == ".txt":
                file_type = "text"
            else:
                file_type = "other"

        mime_types = {
            ".wav": "audio/wav",
            ".mp3": "audio/mpeg",
            ".flac": "audio/flac",
            ".ogg": "audio/ogg",
            ".m4a": "audio/mp4",
            ".aac": "audio/aac",
            ".wma": "audio/x-ms-wma",
            ".txt": "text/plain",
            ".mp4": "video/mp4",
            ".avi": "video/x-msvideo",
            ".mkv": "video/x-matroska",
            ".mov": "video/quicktime",
            ".webm": "video/webm",
            ".flv": "video/x-flv",
            ".wmv": "video/x-ms-wmv",
        }
        mime_type = mime_types.get(ext, "application/octet-stream")

        now = datetime.now().isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()

        # Copy file to storage
        filename = f"{file_id}{ext}"
        dest_path = FILES_DIR / filename
        shutil.copy2(src_path, dest_path)
        file_size = dest_path.stat().st_size
        # Store relative path instead of absolute path
        file_path = filename

        # Calculate content hash if not provided
        if content_hash is None:
            content_hash = calculate_file_sha1(dest_path)

        # Get media metadata if applicable (for both audio and video files)
        duration = None
        sample_rate = None
        channels = None
        is_lossless = None
        bitrate = None
        video_width = None
        video_height = None
        video_codec = None
        frame_rate = None
        video_bitrate = None
        audio_codec = None
        audio_bitrate = None

        if file_type in ("audio", "video"):
            media_info = get_media_metadata(str(dest_path))
            duration = media_info.get("duration")
            sample_rate = media_info.get("sample_rate")
            channels = media_info.get("channels")
            video_width = media_info.get("video_width")
            video_height = media_info.get("video_height")
            video_codec = media_info.get("video_codec")
            frame_rate = media_info.get("frame_rate")
            video_bitrate = media_info.get("video_bitrate")
            audio_codec = media_info.get("audio_codec")
            audio_bitrate = media_info.get("audio_bitrate")

            # Only check lossless for pure audio files
            if file_type == "audio":
                is_lossless = is_lossless_audio(str(dest_path))
                bitrate = audio_bitrate or get_audio_bitrate(str(dest_path))

        # Insert into files table
        cursor.execute(
            """
            INSERT INTO files (id, file_path, file_type, mime_type, file_size,
                              duration, sample_rate, channels, is_lossless, bitrate,
                              original_filename, file_category, ref_id, content_hash, folder_id, created_at, metadata,
                              video_width, video_height, video_codec, frame_rate, video_bitrate, audio_codec, audio_bitrate, description)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                file_id,
                file_path,
                file_type,
                mime_type,
                file_size,
                duration,
                sample_rate,
                channels,
                is_lossless,
                bitrate,
                original_filename,
                file_category,
                ref_id,
                content_hash,
                folder_id,
                now,
                json.dumps(metadata or {}),
                video_width,
                video_height,
                video_codec,
                frame_rate,
                video_bitrate,
                audio_codec,
                audio_bitrate,
                description or None,
            ),
        )

        conn.commit()
        conn.close()

        return FileRecord(
            id=file_id,
            filename=filename,
            original_filename=original_filename,
            file_path=file_path,
            file_type=file_type,
            mime_type=mime_type,
            file_size=file_size,
            file_category=file_category,
            ref_id=ref_id,
            folder_id=folder_id,
            duration=duration,
            sample_rate=sample_rate,
            channels=channels,
            is_lossless=is_lossless,
            bitrate=bitrate,
            created_at=now,
            video_width=video_width,
            video_height=video_height,
            video_codec=video_codec,
            frame_rate=frame_rate,
            video_bitrate=video_bitrate,
            audio_codec=audio_codec,
            audio_bitrate=audio_bitrate,
            description=description,
        )

    def update_file_description(self, file_id: str, description: Optional[str]) -> bool:
        """Update the description of a file. Returns True if the file existed and was updated."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("UPDATE files SET description = ? WHERE id = ?", (description or None, file_id))
        updated = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return updated

    def get_file(self, file_id: str) -> Optional[FileRecord]:
        """Get a file by ID."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT * FROM files WHERE id = ?
            """,
            (file_id,),
        )
        row = cursor.fetchone()
        conn.close()

        if row:
            return self._row_to_file(row)
        return None

    def get_file_by_id(self, file_id: str) -> Optional[FileRecord]:
        """Get a file by ID (alias for get_file)."""
        return self.get_file(file_id)

    def get_file_by_content_hash(self, content_hash: str) -> Optional[FileRecord]:
        """Get a file by content hash.

        Args:
            content_hash: SHA1 hash of file content

        Returns:
            FileRecord if found, None otherwise
        """
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT * FROM files WHERE content_hash = ? LIMIT 1
            """,
            (content_hash,),
        )
        row = cursor.fetchone()
        conn.close()

        if row:
            return self._row_to_file(row)
        return None

    def delete_file(self, file_id: str, delete_children: bool = True) -> Tuple[int, int, int]:
        """Delete a file reference and optionally its children.

        Args:
            file_id: ID of the file reference to delete
            delete_children: Whether to delete child files (default True)

        Returns:
            Tuple of (deleted_files_count, deleted_asr_history_count, deleted_children_count)
        """
        file = self.get_file(file_id)
        if not file:
            return (0, 0, 0)

        conn = self._get_conn()
        cursor = conn.cursor()

        deleted_files = 0
        deleted_history = 0
        deleted_children = 0

        # Delete child files first if this is a parent file
        if delete_children:
            children = self.get_child_files(file_id)
            for child in children:
                # Delete ASR history for child file
                cursor.execute("DELETE FROM asr_history WHERE file_id = ?", (child.id,))
                deleted_history += cursor.rowcount

                # Delete physical file (use full path)
                child_path = self.get_full_file_path(child.file_path)
                if child_path.exists():
                    child_path.unlink()

                # Delete file reference
                cursor.execute("DELETE FROM files WHERE id = ?", (child.id,))
                deleted_children += 1

        # Delete ASR history for this file
        cursor.execute("DELETE FROM asr_history WHERE file_id = ?", (file_id,))
        deleted_history += cursor.rowcount

        # Delete physical file (use full path)
        file_path = self.get_full_file_path(file.file_path)
        if file_path.exists():
            file_path.unlink()

        # Delete file reference
        cursor.execute("DELETE FROM files WHERE id = ?", (file_id,))
        deleted_files = 1

        conn.commit()
        conn.close()

        return (deleted_files, deleted_history, deleted_children)

    def list_audio_files(self, limit: int = 100, offset: int = 0) -> List[FileRecord]:
        """List audio files with pagination."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT * FROM files WHERE file_type = 'audio'
            ORDER BY created_at DESC LIMIT ? OFFSET ?
            """,
            (limit, offset),
        )
        files = [self._row_to_file(row) for row in cursor.fetchall()]
        conn.close()
        return files

    def count_audio_files(self) -> int:
        """Count total audio files."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("SELECT COUNT(*) FROM files WHERE file_type = 'audio'")
        count = cursor.fetchone()[0]
        conn.close()
        return count

    def list_parent_files(
        self,
        limit: int = 100,
        offset: int = 0,
        folder_id: Optional[str] = None,
        search: Optional[str] = None,
        search_id: Optional[str] = None,
        file_type: Optional[str] = None,
        file_category: Optional[str] = None,
        media_type: Optional[str] = None,
        sort_by: Optional[str] = None,
        sort_order: str = "desc",
    ) -> List[FileRecord]:
        """List parent/original media files with pagination.

        This returns only files that are not children of other files.
        Includes both audio and video files.

        Args:
            limit: Maximum number of files to return
            offset: Offset for pagination
            folder_id: Filter by folder ID (None for root files without folder)
            search: Filter by original_filename (LIKE %search%)
            search_id: Filter by file id (LIKE %search_id%)
            file_type: Filter by file_type: audio, video, lyrics, subtitles
            file_category: Filter by file_category: raw, extract, convert
            media_type: 'audio' or 'video' to only list mergeable media; excludes .srt/.lrc
            sort_by: Sort field (created_at, original_filename, file_size, duration, file_type)
            sort_order: Sort order (asc or desc)
        """
        conn = self._get_conn()
        cursor = conn.cursor()

        base = "f.file_category != 'child' AND f.file_category != 'tts_preview'"
        if folder_id is not None:
            base += " AND f.folder_id = ?"
        else:
            base += " AND f.folder_id IS NULL"

        if search_id and search_id.strip():
            base += " AND f.id LIKE ?"
        if search and search.strip():
            base += " AND f.original_filename LIKE ?"
        if file_type in ("audio", "video", "lyrics", "subtitles"):
            base += " AND f.file_type = ?"
        elif media_type in ("audio", "video"):
            base += " AND f.file_type = ? AND LOWER(f.original_filename) NOT LIKE '%.srt' AND LOWER(f.original_filename) NOT LIKE '%.lrc'"
        if file_category in ("raw", "extract", "convert"):
            base += " AND f.file_category = ?"

        params: list = []
        if folder_id is not None:
            params.append(folder_id)
        if search_id and search_id.strip():
            params.append(f"%{search_id.strip()}%")
        if search and search.strip():
            params.append(f"%{search.strip()}%")
        if file_type in ("audio", "video", "lyrics", "subtitles"):
            params.append(file_type)
        elif media_type in ("audio", "video"):
            params.append(media_type)
        if file_category in ("raw", "extract", "convert"):
            params.append(file_category)
        params.extend([limit, offset])

        # Validate sort field to prevent SQL injection
        valid_sort_fields = {
            "created_at": "f.created_at",
            "original_filename": "f.original_filename",
            "file_size": "f.file_size",
            "duration": "f.duration",
            "file_type": "f.file_type",
            "id": "f.id",
        }
        sort_column = valid_sort_fields.get(sort_by, "f.created_at")
        sort_direction = "ASC" if sort_order.lower() == "asc" else "DESC"

        sql = f"""
            SELECT f.*,
                   (SELECT COUNT(*) FROM files child WHERE child.ref_id = f.id) as children_count
            FROM files f
            WHERE {base}
            ORDER BY {sort_column} {sort_direction}
            LIMIT ? OFFSET ?
        """
        cursor.execute(sql, params)
        files = []
        for row in cursor.fetchall():
            file_record = self._row_to_file(row)
            file_record.children_count = row["children_count"] if "children_count" in row.keys() else 0
            files.append(file_record)
        conn.close()
        return files

    def count_parent_files(
        self,
        folder_id: Optional[str] = None,
        search: Optional[str] = None,
        search_id: Optional[str] = None,
        file_type: Optional[str] = None,
        file_category: Optional[str] = None,
        media_type: Optional[str] = None,
    ) -> int:
        """Count parent/original media files.

        Args:
            folder_id: Filter by folder ID (None for root files without folder)
            search: Filter by original_filename (LIKE %search%)
            search_id: Filter by file id (LIKE %search_id%)
            file_type: Filter by file_type: audio, video, lyrics, subtitles
            file_category: Filter by file_category: raw, extract, convert
            media_type: 'audio' or 'video' to only count mergeable media; excludes .srt/.lrc
        """
        conn = self._get_conn()
        cursor = conn.cursor()

        base = "file_category != 'child' AND file_category != 'tts_preview'"
        if folder_id is not None:
            base += " AND folder_id = ?"
        else:
            base += " AND folder_id IS NULL"
        if search_id and search_id.strip():
            base += " AND id LIKE ?"
        if search and search.strip():
            base += " AND original_filename LIKE ?"
        if file_type in ("audio", "video", "lyrics", "subtitles"):
            base += " AND file_type = ?"
        elif media_type in ("audio", "video"):
            base += " AND file_type = ? AND LOWER(original_filename) NOT LIKE '%.srt' AND LOWER(original_filename) NOT LIKE '%.lrc'"
        if file_category in ("raw", "extract", "convert"):
            base += " AND file_category = ?"

        params: list = []
        if folder_id is not None:
            params.append(folder_id)
        if search_id and search_id.strip():
            params.append(f"%{search_id.strip()}%")
        if search and search.strip():
            params.append(f"%{search.strip()}%")
        if file_type in ("audio", "video", "lyrics", "subtitles"):
            params.append(file_type)
        elif media_type in ("audio", "video"):
            params.append(media_type)
        if file_category in ("raw", "extract", "convert"):
            params.append(file_category)

        cursor.execute(f"SELECT COUNT(*) FROM files WHERE {base}", params)
        count = cursor.fetchone()[0]
        conn.close()
        return count

    def list_all_parent_files(
        self,
        limit: int = 100,
        offset: int = 0,
        search: Optional[str] = None,
        media_type: Optional[str] = None,
    ) -> List[FileRecord]:
        """List all parent/original media files across all folders.

        This returns only files that are not children of other files.
        Includes both audio and video files from ALL folders.

        Args:
            limit: Maximum number of files to return
            offset: Offset for pagination
            search: Filter by original_filename (LIKE %search%)
            media_type: 'audio' or 'video' to only list mergeable media; excludes .srt/.lrc
        """
        conn = self._get_conn()
        cursor = conn.cursor()

        base = "f.file_category != 'child' AND f.file_category != 'tts_preview'"
        if search and search.strip():
            base += " AND f.original_filename LIKE ?"
        if media_type in ("audio", "video"):
            base += " AND f.file_type = ? AND LOWER(f.original_filename) NOT LIKE '%.srt' AND LOWER(f.original_filename) NOT LIKE '%.lrc'"

        params: list = []
        if search and search.strip():
            params.append(f"%{search.strip()}%")
        if media_type in ("audio", "video"):
            params.append(media_type)
        params.extend([limit, offset])

        sql = f"""
            SELECT f.*,
                   (SELECT COUNT(*) FROM files child WHERE child.ref_id = f.id) as children_count
            FROM files f
            WHERE {base}
            ORDER BY f.created_at DESC
            LIMIT ? OFFSET ?
        """
        cursor.execute(sql, params)
        files = []
        for row in cursor.fetchall():
            file_record = self._row_to_file(row)
            file_record.children_count = row["children_count"] if "children_count" in row.keys() else 0
            files.append(file_record)
        conn.close()
        return files

    def count_all_parent_files(
        self,
        search: Optional[str] = None,
        media_type: Optional[str] = None,
    ) -> int:
        """Count all parent/original media files across all folders.

        Args:
            search: Filter by original_filename (LIKE %search%)
            media_type: 'audio' or 'video' to only count mergeable media; excludes .srt/.lrc
        """
        conn = self._get_conn()
        cursor = conn.cursor()

        base = "file_category != 'child' AND file_category != 'tts_preview'"
        if search and search.strip():
            base += " AND original_filename LIKE ?"
        if media_type in ("audio", "video"):
            base += " AND file_type = ? AND LOWER(original_filename) NOT LIKE '%.srt' AND LOWER(original_filename) NOT LIKE '%.lrc'"

        params: list = []
        if search and search.strip():
            params.append(f"%{search.strip()}%")
        if media_type in ("audio", "video"):
            params.append(media_type)

        cursor.execute(f"SELECT COUNT(*) FROM files WHERE {base}", params)
        count = cursor.fetchone()[0]
        conn.close()
        return count
