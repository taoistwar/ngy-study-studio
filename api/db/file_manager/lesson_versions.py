"""
课节语言版本：字幕/歌词/配音组合及原始版本同步。
"""

from __future__ import annotations

import logging
import json
import uuid
from datetime import datetime, timezone
from typing import List, Optional

from .records import (
    CourseChapterRecord,
    LessonVersionRecord,
    _parse_file_id_list,
    _row_to_lesson_version_record,
)


logger = logging.getLogger(__name__)


class LessonVersionsMixin:
    """课节语言版本：字幕/歌词/配音组合及原始版本同步。（DatabaseManager 继承本 mixin）。"""

    @staticmethod
    def _file_metadata_map(cursor, file_ids: List[str]) -> dict:
        """批量取文件 metadata：转换产物靠 metadata.language 归到对应语言版本。"""
        ids = [fid for fid in file_ids if fid]
        if not ids:
            return {}
        placeholders = ",".join("?" * len(ids))
        rows = cursor.execute(
            f"SELECT id, metadata FROM files WHERE id IN ({placeholders})", ids
        ).fetchall()
        meta_map: dict = {}
        for row in rows:
            try:
                meta_map[row["id"]] = json.loads(row["metadata"]) if row["metadata"] else {}
            except (TypeError, json.JSONDecodeError):
                meta_map[row["id"]] = {}
        return meta_map

    def _upsert_version_row(
        self,
        cursor,
        lesson_id: str,
        language: str,
        subtitle_file_ids: Optional[List[str]] = None,
        lyrics_file_ids: Optional[List[str]] = None,
        dub_file_ids: Optional[List[str]] = None,
        replace: bool = False,
        created_at: Optional[str] = None,
    ) -> None:
        """写一行语言版本。传 None 保留原值；replace=True 覆盖而不是追加。"""
        row = cursor.execute(
            """SELECT id, subtitle_file_ids, lyrics_file_ids, dub_file_ids
               FROM lesson_language_versions WHERE lesson_id = ? AND language = ?""",
            (lesson_id, language),
        ).fetchone()

        def _merged(current: Optional[str], incoming: Optional[List[str]]) -> str:
            if incoming is None:
                return json.dumps(_parse_file_id_list(current))
            if replace:
                return json.dumps(list(dict.fromkeys(incoming)))
            return json.dumps(list(dict.fromkeys([*_parse_file_id_list(current), *incoming])))

        if row is None:
            cursor.execute(
                """INSERT INTO lesson_language_versions
                   (id, lesson_id, language, subtitle_file_ids, lyrics_file_ids, dub_file_ids, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (
                    uuid.uuid4().hex[:12],
                    lesson_id,
                    language,
                    json.dumps(list(dict.fromkeys(subtitle_file_ids or []))),
                    json.dumps(list(dict.fromkeys(lyrics_file_ids or []))),
                    json.dumps(list(dict.fromkeys(dub_file_ids or []))),
                    created_at or datetime.now(timezone.utc).isoformat(),
                ),
            )
            return
        cursor.execute(
            """UPDATE lesson_language_versions
               SET subtitle_file_ids = ?, lyrics_file_ids = ?, dub_file_ids = ?
               WHERE id = ?""",
            (
                _merged(row["subtitle_file_ids"], subtitle_file_ids),
                _merged(row["lyrics_file_ids"], lyrics_file_ids),
                _merged(row["dub_file_ids"], dub_file_ids),
                row["id"],
            ),
        )

    def _sync_original_version(self, cursor, lesson_id: str) -> None:
        """原始版本 = 课节当前关联的字幕/歌词（排除转换产物），语言取课节或课程语言。"""
        row = cursor.execute(
            """SELECT l.language, l.subtitle_file_ids, l.lyrics_file_ids, l.created_at,
                      c.language AS course_language
               FROM course_lessons l LEFT JOIN courses c ON c.id = l.course_id
               WHERE l.id = ?""",
            (lesson_id,),
        ).fetchone()
        if not row:
            return
        language = row["language"] or row["course_language"]
        if not language:
            return

        sub_ids = _parse_file_id_list(row["subtitle_file_ids"])
        lyr_ids = _parse_file_id_list(row["lyrics_file_ids"])
        meta = self._file_metadata_map(cursor, [*sub_ids, *lyr_ids])
        originals_sub = [fid for fid in sub_ids if not (meta.get(fid) or {}).get("converted")]
        originals_lyr = [fid for fid in lyr_ids if not (meta.get(fid) or {}).get("converted")]

        if not originals_sub and not originals_lyr:
            cursor.execute(
                "DELETE FROM lesson_language_versions WHERE lesson_id = ? AND language = ?",
                (lesson_id, language),
            )
            return
        self._upsert_version_row(
            cursor,
            lesson_id,
            language,
            originals_sub,
            originals_lyr,
            None,
            replace=True,
            created_at=row["created_at"],
        )

    def list_lesson_versions(self, lesson_id: str) -> List[LessonVersionRecord]:
        """List all 语言版本 of one lesson, oldest first."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """SELECT id, lesson_id, language, subtitle_file_ids, lyrics_file_ids,
                      dub_file_ids, created_at
               FROM lesson_language_versions WHERE lesson_id = ?
               ORDER BY created_at, language""",
            (lesson_id,),
        )
        rows = cursor.fetchall()
        conn.close()
        return [_row_to_lesson_version_record(r) for r in rows]

    def list_lesson_versions_for(self, lesson_ids: List[str]) -> dict:
        """List 语言版本 for many lessons at once, keyed by lesson id (for list pages)."""
        ids = [lid for lid in dict.fromkeys(lesson_ids) if lid]
        if not ids:
            return {}
        placeholders = ",".join("?" * len(ids))
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            f"""SELECT id, lesson_id, language, subtitle_file_ids, lyrics_file_ids,
                       dub_file_ids, created_at
                FROM lesson_language_versions WHERE lesson_id IN ({placeholders})
                ORDER BY created_at, language""",
            ids,
        )
        rows = cursor.fetchall()
        conn.close()
        grouped: dict = {}
        for row in rows:
            record = _row_to_lesson_version_record(row)
            grouped.setdefault(record.lesson_id, []).append(record)
        return grouped

    def get_lesson_version(self, lesson_id: str, language: str) -> Optional[LessonVersionRecord]:
        """Get one 语言版本 by (lesson, language)."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """SELECT id, lesson_id, language, subtitle_file_ids, lyrics_file_ids,
                      dub_file_ids, created_at
               FROM lesson_language_versions WHERE lesson_id = ? AND language = ?""",
            (lesson_id, language),
        )
        row = cursor.fetchone()
        conn.close()
        return _row_to_lesson_version_record(row) if row else None

    def upsert_lesson_version(
        self,
        lesson_id: str,
        language: str,
        subtitle_file_ids: Optional[List[str]] = None,
        lyrics_file_ids: Optional[List[str]] = None,
        dub_file_ids: Optional[List[str]] = None,
        replace: bool = False,
    ) -> LessonVersionRecord:
        """Create/update one 语言版本; ``replace`` overwrites file lists instead of appending."""
        conn = self._get_conn()
        cursor = conn.cursor()
        self._upsert_version_row(
            cursor,
            lesson_id,
            language,
            subtitle_file_ids,
            lyrics_file_ids,
            dub_file_ids,
            replace=replace,
        )
        conn.commit()
        cursor.execute(
            """SELECT id, lesson_id, language, subtitle_file_ids, lyrics_file_ids,
                      dub_file_ids, created_at
               FROM lesson_language_versions WHERE lesson_id = ? AND language = ?""",
            (lesson_id, language),
        )
        row = cursor.fetchone()
        conn.close()
        return _row_to_lesson_version_record(row)

    def delete_lesson_version(
        self, lesson_id: str, language: str
    ) -> Optional[LessonVersionRecord]:
        """删除某语言版本行并返回被删记录；不存在返回 None。

        只删版本行：关联文件由调用方按 metadata.converted 判断后清理，
        避免误删用户上传的原文件。
        """
        conn = self._get_conn()
        cursor = conn.cursor()
        row = cursor.execute(
            """SELECT id, lesson_id, language, subtitle_file_ids, lyrics_file_ids,
                      dub_file_ids, created_at
               FROM lesson_language_versions WHERE lesson_id = ? AND language = ?""",
            (lesson_id, language),
        ).fetchone()
        if row is None:
            conn.close()
            return None
        cursor.execute("DELETE FROM lesson_language_versions WHERE id = ?", (row["id"],))
        conn.commit()
        conn.close()
        return _row_to_lesson_version_record(row)

    def delete_interpretation_items_by_language(self, lesson_id: str, language: str) -> int:
        """删掉某语言版本下的全部解读条目（含追问），返回删除条数。"""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "DELETE FROM interpretation_items WHERE lesson_id = ? AND language = ?",
            (lesson_id, language or ""),
        )
        deleted = cursor.rowcount
        conn.commit()
        conn.close()
        return deleted

    def get_course_chapter_path(self, chapter_id: str) -> List[CourseChapterRecord]:
        """Get breadcrumb path from root to chapter (inclusive)."""
        path: List[CourseChapterRecord] = []
        current_id: Optional[str] = chapter_id
        while current_id:
            d = self.get_course_chapter(current_id)
            if not d:
                break
            path.insert(0, d)
            current_id = d.parent_id
        return path
