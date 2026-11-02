"""
课节：媒体/字幕/歌词多选关联、按章节分页列表。
"""

from __future__ import annotations

import logging
import json
import uuid
from datetime import datetime, timezone
from typing import List, Optional, Tuple

from .records import (
    LessonRecord,
    _row_to_lesson_record,
)


logger = logging.getLogger(__name__)


class LessonsMixin:
    """课节：媒体/字幕/歌词多选关联、按章节分页列表。（DatabaseManager 继承本 mixin）。"""

    def add_course_lesson(
        self,
        course_id: str,
        chapter_id: str,
        name: str,
        introduction: str,
        media_file_ids: List[str],
        subtitle_file_ids: Optional[List[str]] = None,
        lyrics_file_ids: Optional[List[str]] = None,
        language: Optional[str] = None,
    ) -> LessonRecord:
        """Create a lesson under a course. At least one media_file_id required; subtitle_file_ids (video) or lyrics_file_ids (audio) optional."""
        if not media_file_ids:
            raise ValueError("media_file_ids must contain at least one file id")
        sub_ids = subtitle_file_ids or []
        lyr_ids = lyrics_file_ids or []
        uid = str(uuid.uuid4())
        created = datetime.now(timezone.utc).isoformat()
        media_id_first = media_file_ids[0]
        sub_id_first = sub_ids[0] if sub_ids else None
        lyr_id_first = lyr_ids[0] if lyr_ids else None
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """INSERT INTO course_lessons (id, course_id, chapter_id, name, introduction,
               media_file_id, subtitle_file_id, lyrics_file_id, language, created_at,
               media_file_ids, subtitle_file_ids, lyrics_file_ids)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                uid,
                course_id,
                chapter_id,
                name,
                introduction or "",
                media_id_first,
                sub_id_first,
                lyr_id_first,
                language or None,
                created,
                json.dumps(media_file_ids),
                json.dumps(sub_ids),
                json.dumps(lyr_ids),
            ),
        )
        self._sync_original_version(cursor, uid)
        conn.commit()
        conn.close()
        return LessonRecord(
            id=uid,
            course_id=course_id,
            chapter_id=chapter_id,
            name=name,
            introduction=introduction or "",
            media_file_id=media_id_first,
            subtitle_file_id=sub_id_first,
            lyrics_file_id=lyr_id_first,
            media_file_ids=media_file_ids,
            subtitle_file_ids=sub_ids,
            lyrics_file_ids=lyr_ids,
            created_at=created,
            language=language or None,
        )

    @staticmethod
    def _lesson_where(
        course_id: Optional[str] = None,
        chapter_id: Optional[str] = None,
        search: Optional[str] = None,
    ) -> Tuple[str, list]:
        """Build the WHERE clause shared by lesson list/count queries."""
        conditions: List[str] = []
        params: list = []
        if course_id:
            conditions.append("course_id = ?")
            params.append(course_id)
        if chapter_id:
            conditions.append("chapter_id = ?")
            params.append(chapter_id)
        if search and search.strip():
            keyword = f"%{search.strip()}%"
            conditions.append("(name LIKE ? OR introduction LIKE ?)")
            params.extend([keyword, keyword])
        where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
        return where, params

    def list_course_lessons(
        self,
        course_id: Optional[str] = None,
        chapter_id: Optional[str] = None,
        search: Optional[str] = None,
        limit: Optional[int] = None,
        offset: Optional[int] = None,
        sort_by: str = "created_at",
        sort_order: str = "desc",
    ) -> List[LessonRecord]:
        """List lessons, optionally filtered by course_id / chapter_id.

        Args:
            search: Keyword matched against name and introduction (LIKE %search%)
            limit: Max rows to return; None returns everything (picker use)
            offset: Row offset, only used together with limit
            sort_by: Sort field (created_at, name)
            sort_order: Sort order (asc or desc)
        """
        conn = self._get_conn()
        cursor = conn.cursor()
        cols = "id, course_id, chapter_id, name, introduction, media_file_id, subtitle_file_id, lyrics_file_id, language, created_at"
        extra = ", media_file_ids, subtitle_file_ids, lyrics_file_ids"

        where, params = self._lesson_where(course_id, chapter_id, search)

        # Validate sort field to prevent SQL injection
        valid_sort_fields = {"created_at": "created_at", "name": "name"}
        sort_column = valid_sort_fields.get(sort_by, "created_at")
        sort_direction = "ASC" if str(sort_order).lower() == "asc" else "DESC"

        # id 参与排序是为了让同秒创建/同名的记录顺序稳定，分页时不会重复或漏项
        sql = (
            f"SELECT {cols}{extra} FROM course_lessons {where} "
            f"ORDER BY {sort_column} {sort_direction}, id {sort_direction}"
        )
        if limit is not None:
            sql += " LIMIT ? OFFSET ?"
            params = [*params, limit, offset or 0]
        cursor.execute(sql, params)
        rows = cursor.fetchall()
        conn.close()
        return [_row_to_lesson_record(r) for r in rows]

    def count_course_lessons(
        self,
        course_id: Optional[str] = None,
        chapter_id: Optional[str] = None,
        search: Optional[str] = None,
    ) -> int:
        """Count lessons with the same filters as list_course_lessons."""
        conn = self._get_conn()
        cursor = conn.cursor()
        where, params = self._lesson_where(course_id, chapter_id, search)
        cursor.execute(f"SELECT COUNT(*) FROM course_lessons {where}", params)
        count = cursor.fetchone()[0]
        conn.close()
        return count

    def get_course_lesson(self, lesson_id: str) -> Optional[LessonRecord]:
        """Get lesson by id."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """SELECT id, course_id, chapter_id, name, introduction,
               media_file_id, subtitle_file_id, lyrics_file_id, language, created_at,
               media_file_ids, subtitle_file_ids, lyrics_file_ids
               FROM course_lessons WHERE id = ?""",
            (lesson_id,),
        )
        row = cursor.fetchone()
        conn.close()
        if not row:
            return None
        return _row_to_lesson_record(row)

    def update_course_lesson(
        self,
        lesson_id: str,
        name: Optional[str] = None,
        introduction: Optional[str] = None,
        chapter_id: Optional[str] = None,
        media_file_ids: Optional[List[str]] = None,
        subtitle_file_ids: Optional[List[str]] = None,
        lyrics_file_ids: Optional[List[str]] = None,
        language: Optional[str] = None,
    ) -> Optional[LessonRecord]:
        """Update lesson. Only non-None fields are updated. Pass lists to set media/subtitle/lyrics file ids."""
        conn = self._get_conn()
        cursor = conn.cursor()
        if name is not None:
            cursor.execute("UPDATE course_lessons SET name = ? WHERE id = ?", (name, lesson_id))
        if introduction is not None:
            cursor.execute(
                "UPDATE course_lessons SET introduction = ? WHERE id = ?", (introduction, lesson_id)
            )
        if chapter_id is not None:
            cursor.execute("UPDATE course_lessons SET chapter_id = ? WHERE id = ?", (chapter_id, lesson_id))
        if media_file_ids is not None:
            first = media_file_ids[0] if media_file_ids else ""
            cursor.execute(
                "UPDATE course_lessons SET media_file_id = ?, media_file_ids = ? WHERE id = ?",
                (first, json.dumps(media_file_ids), lesson_id),
            )
        if subtitle_file_ids is not None:
            first = subtitle_file_ids[0] if subtitle_file_ids else None
            cursor.execute(
                "UPDATE course_lessons SET subtitle_file_id = ?, subtitle_file_ids = ? WHERE id = ?",
                (first, json.dumps(subtitle_file_ids), lesson_id),
            )
        if lyrics_file_ids is not None:
            first = lyrics_file_ids[0] if lyrics_file_ids else None
            cursor.execute(
                "UPDATE course_lessons SET lyrics_file_id = ?, lyrics_file_ids = ? WHERE id = ?",
                (first, json.dumps(lyrics_file_ids), lesson_id),
            )
        if language is not None:
            cursor.execute("UPDATE course_lessons SET language = ? WHERE id = ?", (language, lesson_id))
        if subtitle_file_ids is not None or lyrics_file_ids is not None or language is not None:
            # 课节的字幕/歌词/语言变了，原始版本跟着同步（转换产物不计入原文）
            self._sync_original_version(cursor, lesson_id)
        conn.commit()
        cursor.execute(
            """SELECT id, course_id, chapter_id, name, introduction,
               media_file_id, subtitle_file_id, lyrics_file_id, language, created_at,
               media_file_ids, subtitle_file_ids, lyrics_file_ids
               FROM course_lessons WHERE id = ?""",
            (lesson_id,),
        )
        row = cursor.fetchone()
        conn.close()
        if not row:
            return None
        return _row_to_lesson_record(row)

    def delete_course_lesson(self, lesson_id: str) -> bool:
        """Delete lesson. Returns True if deleted."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("DELETE FROM course_lessons WHERE id = ?", (lesson_id,))
        deleted = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return deleted
