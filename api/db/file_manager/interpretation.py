"""
逐句解读与问答条目（按课节 + 语言版本）。
"""

from __future__ import annotations

import logging
import sqlite3
import uuid
from datetime import datetime, timezone
from typing import List, Optional

from .records import InterpretationItemRecord


logger = logging.getLogger(__name__)


class InterpretationMixin:
    """逐句解读与问答条目（按课节 + 语言版本）。（DatabaseManager 继承本 mixin）。"""

    _INTERPRETATION_COLUMNS = (
        "id, lesson_id, category, sentence_index, sentence_text, start_time, "
        "question, answer, created_at, language, user_id"
    )

    @staticmethod
    def _row_to_interpretation_item(row: sqlite3.Row) -> InterpretationItemRecord:
        return InterpretationItemRecord(
            id=row["id"],
            lesson_id=row["lesson_id"],
            category=row["category"],
            sentence_index=row["sentence_index"],
            sentence_text=row["sentence_text"] or "",
            start_time=float(row["start_time"]) if row["start_time"] is not None else None,
            question=row["question"] or "",
            answer=row["answer"] or "",
            created_at=row["created_at"] or "",
            language=row["language"] or "",
            user_id=row["user_id"],
        )

    def add_interpretation_item(
        self,
        lesson_id: str,
        category: str,
        question: str,
        answer: str,
        sentence_index: Optional[int] = None,
        sentence_text: Optional[str] = None,
        start_time: Optional[float] = None,
        language: str = "",
        user_id: Optional[str] = None,
    ) -> InterpretationItemRecord:
        """Add one interpretation or Q&A item (category 'interpretation' or 'qa')."""
        uid = str(uuid.uuid4())
        created = datetime.now(timezone.utc).isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """INSERT INTO interpretation_items
               (id, lesson_id, category, sentence_index, sentence_text, start_time,
                question, answer, created_at, language, user_id)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                uid,
                lesson_id,
                category,
                sentence_index,
                sentence_text or "",
                start_time if start_time is not None else 0.0,
                question or "",
                answer or "",
                created,
                language or "",
                user_id,
            ),
        )
        conn.commit()
        conn.close()
        return InterpretationItemRecord(
            id=uid,
            lesson_id=lesson_id,
            category=category,
            sentence_index=sentence_index,
            sentence_text=sentence_text or "",
            start_time=start_time if start_time is not None else 0.0,
            question=question or "",
            answer=answer or "",
            created_at=created,
            language=language or "",
            user_id=user_id,
        )

    def get_interpretation_item(
        self, lesson_id: str, item_id: str
    ) -> Optional[InterpretationItemRecord]:
        """Load one item of a lesson; None when it does not exist."""
        conn = self._get_conn()
        try:
            row = conn.execute(
                f"""SELECT {self._INTERPRETATION_COLUMNS}
                   FROM interpretation_items WHERE id = ? AND lesson_id = ?""",
                (item_id, lesson_id),
            ).fetchone()
        finally:
            conn.close()
        return self._row_to_interpretation_item(row) if row else None

    def list_interpretation_items(
        self, lesson_id: str, language: Optional[str] = None
    ) -> List[InterpretationItemRecord]:
        """List items of a lesson, ordered by sentence_index, start_time, created_at.

        ``language`` limits per-sentence interpretations to one 语言版本; 用户提问
        (category='qa') 不受版本限制，切换版本后仍能看到之前的问答。
        """
        sql = (
            f"SELECT {self._INTERPRETATION_COLUMNS} FROM interpretation_items WHERE lesson_id = ?"
        )
        params: List[object] = [lesson_id]
        if language is not None:
            sql += " AND (category = 'qa' OR language = ?)"
            params.append(language)
        sql += " ORDER BY COALESCE(sentence_index, 999999), COALESCE(start_time, 0), created_at"
        conn = self._get_conn()
        try:
            rows = conn.execute(sql, params).fetchall()
        finally:
            conn.close()
        return [self._row_to_interpretation_item(r) for r in rows]

    def update_interpretation_item(
        self,
        lesson_id: str,
        item_id: str,
        question: Optional[str] = None,
        answer: Optional[str] = None,
    ) -> Optional[InterpretationItemRecord]:
        """Update interpretation item by id. Only non-None fields are updated."""
        conn = self._get_conn()
        cursor = conn.cursor()
        if question is not None:
            cursor.execute(
                "UPDATE interpretation_items SET question = ? WHERE id = ? AND lesson_id = ?",
                (question, item_id, lesson_id),
            )
        if answer is not None:
            cursor.execute(
                "UPDATE interpretation_items SET answer = ? WHERE id = ? AND lesson_id = ?",
                (answer, item_id, lesson_id),
            )
        conn.commit()
        cursor.execute(
            f"""SELECT {self._INTERPRETATION_COLUMNS}
               FROM interpretation_items WHERE id = ? AND lesson_id = ?""",
            (item_id, lesson_id),
        )
        row = cursor.fetchone()
        conn.close()
        if not row:
            return None
        return self._row_to_interpretation_item(row)

    def delete_interpretation_item(self, lesson_id: str, item_id: str) -> bool:
        """Delete interpretation item by id. Returns True if deleted."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "DELETE FROM interpretation_items WHERE id = ? AND lesson_id = ?", (item_id, lesson_id)
        )
        deleted = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return deleted

    def delete_interpretation_items_by_sentence(
        self, lesson_id: str, sentence_index: int, language: str = ""
    ) -> None:
        """Drop the 逐句解读 of one sentence so it can be regenerated.

        只删 ``category='interpretation'`` 且同语言版本的条目：用户提问必须保留，
        否则「重新生成」会顺手删掉该句下所有追问。
        """
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """DELETE FROM interpretation_items
               WHERE lesson_id = ? AND sentence_index = ?
                 AND category = 'interpretation' AND language = ?""",
            (lesson_id, sentence_index, language or ""),
        )
        conn.commit()
        conn.close()
