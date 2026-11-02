"""
课程与章节：课程默认语言、章节树、章节排序。
"""

from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone
from typing import List, Optional

from .records import (
    CourseChapterRecord,
    CourseRecord,
    _row_to_chapter_record,
)


logger = logging.getLogger(__name__)


class CoursesMixin:
    """课程与章节：课程默认语言、章节树、章节排序。（DatabaseManager 继承本 mixin）。"""

    def add_course(
        self,
        name: str,
        introduction: str = "",
        language: Optional[str] = None,
        folder_id: Optional[str] = None,
    ) -> CourseRecord:
        """Create a course (一门课)."""
        uid = str(uuid.uuid4())
        created = datetime.now(timezone.utc).isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "INSERT INTO courses (id, name, introduction, language, folder_id, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (uid, name, introduction or "", language or None, folder_id or None, created),
        )
        conn.commit()
        conn.close()
        return CourseRecord(
            id=uid,
            name=name,
            introduction=introduction or "",
            created_at=created,
            language=language or None,
            folder_id=folder_id or None,
        )

    def list_courses(
        self,
        search: Optional[str] = None,
        limit: Optional[int] = None,
        offset: Optional[int] = None,
        sort_by: str = "created_at",
        sort_order: str = "desc",
    ) -> List[CourseRecord]:
        """List courses with optional keyword search and pagination.

        Args:
            search: Keyword matched against name and introduction (LIKE %search%)
            limit: Max rows to return; None returns everything (picker use)
            offset: Row offset, only used together with limit
            sort_by: Sort field (created_at, name)
            sort_order: Sort order (asc or desc)
        """
        conn = self._get_conn()
        cursor = conn.cursor()

        where = ""
        params: list = []
        if search and search.strip():
            keyword = f"%{search.strip()}%"
            where = "WHERE name LIKE ? OR introduction LIKE ?"
            params.extend([keyword, keyword])

        # Validate sort field to prevent SQL injection
        valid_sort_fields = {"created_at": "created_at", "name": "name"}
        sort_column = valid_sort_fields.get(sort_by, "created_at")
        sort_direction = "ASC" if str(sort_order).lower() == "asc" else "DESC"

        # id 参与排序是为了让同名字/同秒创建的记录顺序稳定，分页时不会重复或漏项
        sql = (
            f"SELECT id, name, introduction, language, folder_id, created_at FROM courses {where} "
            f"ORDER BY {sort_column} {sort_direction}, id {sort_direction}"
        )
        if limit is not None:
            sql += " LIMIT ? OFFSET ?"
            params.extend([limit, offset or 0])
        cursor.execute(sql, params)
        rows = cursor.fetchall()
        conn.close()
        return [
            CourseRecord(
                id=r["id"],
                name=r["name"],
                introduction=r["introduction"] or "",
                language=r["language"],
                created_at=r["created_at"] or "",
                folder_id=r["folder_id"],
            )
            for r in rows
        ]

    def count_courses(self, search: Optional[str] = None) -> int:
        """Count courses, with the same keyword filter as list_courses."""
        conn = self._get_conn()
        cursor = conn.cursor()
        if search and search.strip():
            keyword = f"%{search.strip()}%"
            cursor.execute(
                "SELECT COUNT(*) FROM courses WHERE name LIKE ? OR introduction LIKE ?",
                (keyword, keyword),
            )
        else:
            cursor.execute("SELECT COUNT(*) FROM courses")
        count = cursor.fetchone()[0]
        conn.close()
        return count

    def get_course(self, course_id: str) -> Optional[CourseRecord]:
        """Get course by id."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id, name, introduction, language, folder_id, created_at FROM courses WHERE id = ?",
            (course_id,),
        )
        row = cursor.fetchone()
        conn.close()
        if not row:
            return None
        return CourseRecord(
            id=row["id"],
            name=row["name"],
            introduction=row["introduction"] or "",
            language=row["language"],
            created_at=row["created_at"] or "",
            folder_id=row["folder_id"],
        )

    def update_course(
        self,
        course_id: str,
        name: Optional[str] = None,
        introduction: Optional[str] = None,
        language: Optional[str] = None,
        folder_id: Optional[str] = None,
    ) -> Optional[CourseRecord]:
        """Update course. Only non-None fields are updated."""
        conn = self._get_conn()
        cursor = conn.cursor()
        if name is not None:
            cursor.execute("UPDATE courses SET name = ? WHERE id = ?", (name, course_id))
        if introduction is not None:
            cursor.execute(
                "UPDATE courses SET introduction = ? WHERE id = ?",
                (introduction, course_id),
            )
        if language is not None:
            cursor.execute("UPDATE courses SET language = ? WHERE id = ?", (language, course_id))
        if folder_id is not None:
            cursor.execute("UPDATE courses SET folder_id = ? WHERE id = ?", (folder_id, course_id))
        conn.commit()
        cursor.execute(
            "SELECT id, name, introduction, language, folder_id, created_at FROM courses WHERE id = ?",
            (course_id,),
        )
        row = cursor.fetchone()
        conn.close()
        if not row:
            return None
        return CourseRecord(
            id=row["id"],
            name=row["name"],
            introduction=row["introduction"] or "",
            language=row["language"],
            created_at=row["created_at"] or "",
            folder_id=row["folder_id"],
        )

    def delete_course(self, course_id: str) -> bool:
        """Delete course. Returns True if deleted."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("DELETE FROM courses WHERE id = ?", (course_id,))
        deleted = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return deleted

    def add_course_chapter(
        self, course_id: str, name: str, parent_id: Optional[str] = None
    ) -> CourseChapterRecord:
        """Create a chapter under a course (root if parent_id is None), appended after its siblings."""
        uid = str(uuid.uuid4())
        created = datetime.now(timezone.utc).isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """SELECT COALESCE(MAX(sort_order), -1) + 1 FROM course_chapters
               WHERE course_id = ? AND parent_id IS ?""",
            (course_id, parent_id),
        )
        sort_order = cursor.fetchone()[0]
        cursor.execute(
            """INSERT INTO course_chapters (id, course_id, parent_id, name, created_at, sort_order)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (uid, course_id, parent_id, name, created, sort_order),
        )
        conn.commit()
        conn.close()
        return CourseChapterRecord(
            id=uid,
            course_id=course_id,
            parent_id=parent_id,
            name=name,
            created_at=created,
            sort_order=sort_order,
        )

    def list_course_chapters(
        self, course_id: str, parent_id: Optional[str] = None
    ) -> List[CourseChapterRecord]:
        """List direct children of a chapter (or roots if parent_id is None), in display order."""
        conn = self._get_conn()
        cursor = conn.cursor()
        if parent_id is None:
            cursor.execute(
                """SELECT id, course_id, parent_id, name, created_at, sort_order
                   FROM course_chapters WHERE course_id = ? AND parent_id IS NULL
                   ORDER BY sort_order, created_at, id""",
                (course_id,),
            )
        else:
            cursor.execute(
                """SELECT id, course_id, parent_id, name, created_at, sort_order
                   FROM course_chapters WHERE course_id = ? AND parent_id = ?
                   ORDER BY sort_order, created_at, id""",
                (course_id, parent_id),
            )
        rows = cursor.fetchall()
        conn.close()
        return [
            CourseChapterRecord(
                id=r["id"],
                course_id=r["course_id"],
                parent_id=r["parent_id"],
                name=r["name"],
                created_at=r["created_at"] or "",
                sort_order=r["sort_order"] or 0,
            )
            for r in rows
        ]

    def get_course_chapter_tree(self, course_id: str) -> List[dict]:
        """Get the chapter tree for a course, in display order.

        Each node carries ``lesson_count`` (direct lessons only, matching how the
        lesson list filters by chapter) so the UI knows whether a chapter can be
        deleted without an extra round-trip.
        """
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """SELECT id, course_id, parent_id, name, created_at, sort_order
               FROM course_chapters WHERE course_id = ?
               ORDER BY sort_order, created_at, id""",
            (course_id,),
        )
        rows = cursor.fetchall()
        cursor.execute(
            "SELECT chapter_id, COUNT(*) FROM course_lessons WHERE course_id = ? GROUP BY chapter_id",
            (course_id,),
        )
        lesson_counts = {r[0]: r[1] for r in cursor.fetchall()}
        conn.close()
        by_parent: dict = {}
        for r in rows:
            pid = r["parent_id"]
            node = {
                "id": r["id"],
                "course_id": r["course_id"],
                "parent_id": pid,
                "name": r["name"],
                "created_at": r["created_at"] or "",
                "sort_order": r["sort_order"] or 0,
                "lesson_count": lesson_counts.get(r["id"], 0),
                "children": [],
            }
            by_parent.setdefault(pid, []).append(node)

        def build(pid: Optional[str]) -> List[dict]:
            nodes = by_parent.get(pid, [])
            for n in nodes:
                n["children"] = build(n["id"])
            return nodes

        return build(None)

    def get_course_chapter(self, chapter_id: str) -> Optional[CourseChapterRecord]:
        """Get course chapter by id."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """SELECT id, course_id, parent_id, name, created_at, sort_order
               FROM course_chapters WHERE id = ?""",
            (chapter_id,),
        )
        row = cursor.fetchone()
        conn.close()
        return _row_to_chapter_record(row) if row else None

    def update_course_chapter(
        self,
        chapter_id: str,
        name: Optional[str] = None,
        parent_id: Optional[str] = None,
        set_parent: bool = False,
    ) -> Optional[CourseChapterRecord]:
        """Rename and/or re-parent a chapter.

        ``set_parent`` distinguishes "keep current parent" from "move to root":
        ``parent_id=None, set_parent=True`` moves the chapter to root. A moved
        chapter is appended after its new siblings; cycle checks live in the router.
        """
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT course_id, parent_id FROM course_chapters WHERE id = ?", (chapter_id,)
        )
        current = cursor.fetchone()
        if not current:
            conn.close()
            return None
        if name is not None:
            cursor.execute("UPDATE course_chapters SET name = ? WHERE id = ?", (name, chapter_id))
        if set_parent and current["parent_id"] != parent_id:
            cursor.execute(
                """SELECT COALESCE(MAX(sort_order), -1) + 1 FROM course_chapters
                   WHERE course_id = ? AND parent_id IS ?""",
                (current["course_id"], parent_id),
            )
            next_order = cursor.fetchone()[0]
            cursor.execute(
                "UPDATE course_chapters SET parent_id = ?, sort_order = ? WHERE id = ?",
                (parent_id, next_order, chapter_id),
            )
        conn.commit()
        cursor.execute(
            """SELECT id, course_id, parent_id, name, created_at, sort_order
               FROM course_chapters WHERE id = ?""",
            (chapter_id,),
        )
        row = cursor.fetchone()
        conn.close()
        return _row_to_chapter_record(row) if row else None

    def list_all_course_chapters(self, course_id: str) -> List[CourseChapterRecord]:
        """All chapters of a course (flat list), in display order."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """SELECT id, course_id, parent_id, name, created_at, sort_order
               FROM course_chapters WHERE course_id = ?
               ORDER BY sort_order, created_at, id""",
            (course_id,),
        )
        rows = cursor.fetchall()
        conn.close()
        return [_row_to_chapter_record(r) for r in rows]

    def reorder_course_chapters(self, items: List[dict]) -> None:
        """Persist a whole chapter order in one transaction.

        Each item is ``{"id": ..., "parent_id": ..., "sort_order": ...}``; the
        router validates ownership, parents and cycles before calling this.
        """
        conn = self._get_conn()
        cursor = conn.cursor()
        try:
            for item in items:
                cursor.execute(
                    "UPDATE course_chapters SET parent_id = ?, sort_order = ? WHERE id = ?",
                    (item.get("parent_id"), item.get("sort_order", 0), item["id"]),
                )
            conn.commit()
        finally:
            conn.close()

    def delete_course_chapter(self, chapter_id: str) -> bool:
        """Delete course chapter. Fails if it still has lessons or child chapters."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("SELECT 1 FROM course_lessons WHERE chapter_id = ? LIMIT 1", (chapter_id,))
        if cursor.fetchone():
            conn.close()
            return False  # has lessons
        cursor.execute("SELECT 1 FROM course_chapters WHERE parent_id = ? LIMIT 1", (chapter_id,))
        if cursor.fetchone():
            conn.close()
            return False  # has children
        cursor.execute("DELETE FROM course_chapters WHERE id = ?", (chapter_id,))
        deleted = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return deleted
