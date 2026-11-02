"""
离线合成记录（一条记录 + N 个片段任务）的读写。
"""

from __future__ import annotations

import logging
import json
import uuid
from datetime import datetime
from typing import List, Optional


logger = logging.getLogger(__name__)


class TtsRecordsMixin:
    """离线合成记录（一条记录 + N 个片段任务）的读写。（DatabaseManager 继承本 mixin）。"""

    @staticmethod
    def _tts_record_row_to_dict(row) -> dict:
        try:
            segments = json.loads(row["segments"] or "[]")
        except (TypeError, json.JSONDecodeError):
            segments = []
        if not isinstance(segments, list):
            segments = []
        return {
            "id": row["id"],
            "title": row["title"] or "",
            "text": row["text"] or "",
            "voice_id": row["voice_id"],
            "voice_name": row["voice_name"],
            "language": row["language"],
            "speed": float(row["speed"] or 1.0),
            "folder_id": row["folder_id"],
            "parent_id": row["parent_id"],
            "link_as_child": bool(row["link_as_child"]),
            "kind": row["kind"] or "text",
            "source_file_id": row["source_file_id"],
            "status": row["status"],
            "total": int(row["total"] or 0),
            "done": int(row["done"] or 0),
            "progress": float(row["progress"] or 0),
            "message": row["message"] or "",
            "error": row["error"],
            "result_file_id": row["result_file_id"],
            "segments": segments,
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def add_tts_synthesis_record(
        self,
        text: str,
        segments: List[dict],
        title: str = "",
        voice_id: Optional[str] = None,
        voice_name: Optional[str] = None,
        language: Optional[str] = None,
        speed: float = 1.0,
        folder_id: Optional[str] = None,
        parent_id: Optional[str] = None,
        link_as_child: bool = False,
        kind: str = "text",
        source_file_id: Optional[str] = None,
    ) -> dict:
        """Create a synthesis record; segments hold the per-chunk text and task ids."""
        record_id = uuid.uuid4().hex[:12]
        now = datetime.now().isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """INSERT INTO tts_synthesis_records
               (id, title, text, voice_id, voice_name, language, speed, folder_id,
                parent_id, link_as_child, kind, source_file_id, status, total, done,
                progress, message, result_file_id, segments, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, 0, 0, ?, NULL, ?, ?, ?)""",
            (
                record_id,
                title or "",
                text,
                voice_id,
                voice_name,
                language,
                float(speed or 1.0),
                folder_id,
                parent_id,
                1 if link_as_child else 0,
                kind or "text",
                source_file_id,
                len(segments),
                "等待提交合成任务",
                json.dumps(segments or [], ensure_ascii=False),
                now,
                now,
            ),
        )
        cursor.execute("SELECT * FROM tts_synthesis_records WHERE id = ?", (record_id,))
        row = cursor.fetchone()
        conn.commit()
        conn.close()
        return self._tts_record_row_to_dict(row)

    def get_tts_synthesis_record(self, record_id: str) -> Optional[dict]:
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM tts_synthesis_records WHERE id = ?", (record_id,))
        row = cursor.fetchone()
        conn.close()
        return self._tts_record_row_to_dict(row) if row else None

    @staticmethod
    def _tts_record_where(status: Optional[str] = None, search: Optional[str] = None):
        conditions: List[str] = []
        params: list = []
        if status:
            conditions.append("status = ?")
            params.append(status)
        if search and search.strip():
            keyword = f"%{search.strip()}%"
            conditions.append("(title LIKE ? OR text LIKE ? OR id LIKE ?)")
            params.extend([keyword, keyword, keyword])
        where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
        return where, params

    def list_tts_synthesis_records(
        self,
        status: Optional[str] = None,
        search: Optional[str] = None,
        limit: Optional[int] = None,
        offset: Optional[int] = None,
    ) -> List[dict]:
        where, params = self._tts_record_where(status, search)
        sql = f"SELECT * FROM tts_synthesis_records {where} ORDER BY created_at DESC, id DESC"
        if limit is not None:
            sql += " LIMIT ? OFFSET ?"
            params = [*params, limit, offset or 0]
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(sql, params)
        rows = cursor.fetchall()
        conn.close()
        return [self._tts_record_row_to_dict(r) for r in rows]

    def count_tts_synthesis_records(
        self, status: Optional[str] = None, search: Optional[str] = None
    ) -> int:
        where, params = self._tts_record_where(status, search)
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(f"SELECT COUNT(*) FROM tts_synthesis_records {where}", params)
        count = cursor.fetchone()[0]
        conn.close()
        return int(count or 0)

    def update_tts_synthesis_record(self, record_id: str, **fields) -> Optional[dict]:
        """Update record columns; ``segments`` accepts a list and is stored as JSON."""
        allowed = {
            "title",
            "text",
            "voice_id",
            "voice_name",
            "language",
            "speed",
            "folder_id",
            "parent_id",
            "link_as_child",
            "status",
            "total",
            "done",
            "progress",
            "message",
            "error",
            "result_file_id",
            "segments",
        }
        updates: List[str] = []
        params: list = []
        for key, value in fields.items():
            if key not in allowed:
                continue
            if key == "segments":
                value = json.dumps(value or [], ensure_ascii=False)
            elif key == "link_as_child":
                value = 1 if value else 0
            updates.append(f"{key} = ?")
            params.append(value)
        if not updates:
            return self.get_tts_synthesis_record(record_id)
        updates.append("updated_at = ?")
        params.append(datetime.now().isoformat())
        params.append(record_id)
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(f"UPDATE tts_synthesis_records SET {', '.join(updates)} WHERE id = ?", params)
        conn.commit()
        conn.close()
        return self.get_tts_synthesis_record(record_id)

    def delete_tts_synthesis_record(self, record_id: str) -> bool:
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("DELETE FROM tts_synthesis_records WHERE id = ?", (record_id,))
        deleted = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return deleted
