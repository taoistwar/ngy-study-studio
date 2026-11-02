"""
识别记录（asr_history）的读写与有效性判断。
"""

from __future__ import annotations

import logging
import json
import uuid
from datetime import datetime
from typing import List, Optional


logger = logging.getLogger(__name__)


class AsrHistoryMixin:
    """识别记录（asr_history）的读写与有效性判断。（DatabaseManager 继承本 mixin）。"""

    def add_asr_history(
        self,
        file_id: str,
        text: str,
        language: str = None,
        model_name: str = None,
        source_type: str = None,
        metadata: dict = None,
    ) -> str:
        """Add ASR recognition history."""
        history_id = str(uuid.uuid4())[:8]
        now = datetime.now().isoformat()

        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO asr_history (id, file_id, text, language,
                                    model_name, source_type, created_at, metadata)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                history_id,
                file_id,
                text,
                language,
                model_name,
                source_type,
                now,
                json.dumps(metadata or {}),
            ),
        )
        conn.commit()
        conn.close()

        return history_id

    def get_asr_history(self, history_id: str) -> Optional[dict]:
        """Get ASR history by ID."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT h.*, f.file_path, f.original_filename
            FROM asr_history h
            LEFT JOIN files f ON h.file_id = f.id
            WHERE h.id = ?
            """,
            (history_id,),
        )
        row = cursor.fetchone()
        conn.close()

        if row:
            return dict(row)
        return None

    def list_asr_history(self, limit: int = 100, offset: int = 0, filters=None) -> List[dict]:
        """List ASR history with optional filters."""
        conn = self._get_conn()
        cursor = conn.cursor()

        where_clauses = []
        params = []

        if filters:
            start_date = getattr(filters, "start_date", None) or (
                filters.get("start_date") if isinstance(filters, dict) else None
            )
            end_date = getattr(filters, "end_date", None) or (
                filters.get("end_date") if isinstance(filters, dict) else None
            )
            search_text = getattr(filters, "search_text", None) or (
                filters.get("search_text") if isinstance(filters, dict) else None
            )

            if start_date:
                where_clauses.append("h.created_at >= ?")
                params.append(start_date)

            if end_date:
                where_clauses.append("h.created_at <= ?")
                params.append(end_date)

            if search_text:
                search_pattern = f"%{search_text}%"
                where_clauses.append("(f.original_filename LIKE ? OR h.text LIKE ?)")
                params.extend([search_pattern, search_pattern])

        where_clause = " AND ".join(where_clauses) if where_clauses else "1=1"

        query = f"""
            SELECT h.*, f.file_path, f.original_filename
            FROM asr_history h
            LEFT JOIN files f ON h.file_id = f.id
            WHERE {where_clause}
            ORDER BY h.created_at DESC LIMIT ? OFFSET ?
        """

        params.extend([limit, offset])
        cursor.execute(query, params)
        results = [dict(row) for row in cursor.fetchall()]
        conn.close()
        return results

    def count_asr_history(self, filters) -> int:
        """Count total ASR history records with optional filters."""
        conn = self._get_conn()
        cursor = conn.cursor()

        where_clauses = []
        params = []

        if filters:
            start_date = getattr(filters, "start_date", None) or (
                filters.get("start_date") if isinstance(filters, dict) else None
            )
            end_date = getattr(filters, "end_date", None) or (
                filters.get("end_date") if isinstance(filters, dict) else None
            )
            search_text = getattr(filters, "search_text", None) or (
                filters.get("search_text") if isinstance(filters, dict) else None
            )

            if start_date:
                where_clauses.append("h.created_at >= ?")
                params.append(start_date)

            if end_date:
                where_clauses.append("h.created_at <= ?")
                params.append(end_date)

            if search_text:
                search_pattern = f"%{search_text}%"
                where_clauses.append("(f.original_filename LIKE ? OR h.text LIKE ?)")
                params.extend([search_pattern, search_pattern])

        where_clause = " AND ".join(where_clauses) if where_clauses else "1=1"

        query = f"""
            SELECT COUNT(*)
            FROM asr_history h
            LEFT JOIN files f ON h.file_id = f.id
            WHERE {where_clause}
        """

        cursor.execute(query, params)
        count = cursor.fetchone()[0]
        conn.close()
        return count

    def delete_asr_history(self, history_id: str) -> bool:
        """Delete ASR history."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("DELETE FROM asr_history WHERE id = ?", (history_id,))
        conn.commit()
        conn.close()
        return True

    def update_asr_history(self, history_id: str, text: str = None, metadata: dict = None) -> bool:
        """Update ASR history text and/or metadata."""
        conn = self._get_conn()
        cursor = conn.cursor()

        updates = []
        params = []

        if text is not None:
            updates.append("text = ?")
            params.append(text)

        if metadata is not None:
            updates.append("metadata = ?")
            params.append(json.dumps(metadata))

        if not updates:
            return False

        params.append(history_id)
        cursor.execute(f"UPDATE asr_history SET {', '.join(updates)} WHERE id = ?", params)
        conn.commit()
        conn.close()
        return True

    def get_asr_history_by_file(self, file_id: str) -> List[dict]:
        """Get ASR history for a specific file."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT h.*, f.file_path, f.original_filename
            FROM asr_history h
            LEFT JOIN files f ON h.file_id = f.id
            WHERE h.file_id = ?
            ORDER BY h.created_at DESC
            """,
            (file_id,),
        )
        results = [dict(row) for row in cursor.fetchall()]
        conn.close()
        return results

    def get_latest_valid_asr_history(self, file_id: str) -> Optional[dict]:
        """Get the latest valid (non-empty text) ASR history for a specific file.

        Args:
            file_id: The file ID to check

        Returns:
            The latest valid ASR history dict, or None if no valid history exists
        """
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT h.*, f.file_path, f.original_filename
            FROM asr_history h
            LEFT JOIN files f ON h.file_id = f.id
            WHERE h.file_id = ? AND h.text IS NOT NULL AND h.text != ''
            ORDER BY h.created_at DESC
            LIMIT 1
            """,
            (file_id,),
        )
        row = cursor.fetchone()
        conn.close()

        if row:
            return dict(row)
        return None
