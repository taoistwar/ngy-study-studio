"""
父子文件关联：识别拆分产物与源文件之间的引用关系。
"""

from __future__ import annotations

import logging
from typing import List, Optional

from .records import (
    FileRecord,
    _ID_CHUNK_SIZE,
)


logger = logging.getLogger(__name__)


class FileLinksMixin:
    """父子文件关联：识别拆分产物与源文件之间的引用关系。（DatabaseManager 继承本 mixin）。"""

    def get_child_files(self, parent_file_id: str) -> List[FileRecord]:
        """Get all child files of a parent file.

        Args:
            parent_file_id: Parent file ID
        """
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT * FROM files WHERE ref_id = ? AND file_category = 'child'
            ORDER BY created_at
            """,
            (parent_file_id,),
        )
        files = [self._row_to_file(row) for row in cursor.fetchall()]
        conn.close()
        return files

    def get_related_files_by_parent(self, parent_file_id: str) -> List[FileRecord]:
        """Get all related files of a parent file (file_category != 'child').

        This includes files like extracted audio, converted files, trimmed files, etc.

        Args:
            parent_file_id: Parent file ID
        """
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT * FROM files WHERE ref_id = ? AND file_category != 'child'
            ORDER BY created_at
            """,
            (parent_file_id,),
        )
        files = [self._row_to_file(row) for row in cursor.fetchall()]
        conn.close()
        return files

    def list_child_file_ids(self, parent_file_ids: List[str]) -> List[str]:
        """List ids of files derived from the given parents (any file_category).

        Args:
            parent_file_ids: Parent file IDs to look up
        """
        parents = [fid for fid in dict.fromkeys(parent_file_ids) if fid]
        if not parents:
            return []

        found: List[str] = []
        conn = self._get_conn()
        cursor = conn.cursor()
        for start in range(0, len(parents), _ID_CHUNK_SIZE):
            chunk = parents[start : start + _ID_CHUNK_SIZE]
            placeholders = ",".join("?" * len(chunk))
            cursor.execute(
                f"SELECT id FROM files WHERE ref_id IN ({placeholders})", chunk
            )
            found.extend(row["id"] for row in cursor.fetchall())
        conn.close()
        return found

    def set_file_parent(
        self,
        file_id: str,
        ref_id: Optional[str],
        file_category: Optional[str] = None,
    ) -> bool:
        """把文件挂到另一个文件下面（如把片段音频登记成整段音频的子文件）。

        Args:
            file_id: 要调整的文件
            ref_id: 新的上级文件 ID
            file_category: 需要同时改类别时传入（如 'child'）

        Returns:
            True 表示记录存在且已更新。
        """
        conn = self._get_conn()
        cursor = conn.cursor()
        if file_category is None:
            cursor.execute("UPDATE files SET ref_id = ? WHERE id = ?", (ref_id, file_id))
        else:
            cursor.execute(
                "UPDATE files SET ref_id = ?, file_category = ? WHERE id = ?",
                (ref_id, file_category, file_id),
            )
        updated = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return updated

    def get_parent_file(self, child_file_id: str) -> Optional[FileRecord]:
        """Get parent file of a child file.

        Args:
            child_file_id: Child file ID
        """
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT * FROM files WHERE id = (
                SELECT ref_id FROM files WHERE id = ?
            )
            """,
            (child_file_id,),
        )
        row = cursor.fetchone()
        conn.close()

        if row:
            return self._row_to_file(row)
        return None
