"""
目录表读写：增删改查、移动、按路径创建，删除时级联处理文件。
"""

from __future__ import annotations

import logging
import uuid
from datetime import datetime
from typing import List, Optional, Tuple

from .records import (
    FolderRecord,
    _ID_CHUNK_SIZE,
)


logger = logging.getLogger(__name__)


class FoldersMixin:
    """目录表读写：增删改查、移动、按路径创建，删除时级联处理文件。（DatabaseManager 继承本 mixin）。"""

    def create_folder(self, name: str, parent_id: Optional[str] = None) -> FolderRecord:
        """Create a new folder.

        Args:
            name: Folder name
            parent_id: Parent folder ID (None for root folder)
        """
        folder_id = str(uuid.uuid4())[:8]
        now = datetime.now().isoformat()

        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO folders (id, name, parent_id, created_at)
            VALUES (?, ?, ?, ?)
            """,
            (folder_id, name, parent_id, now),
        )
        conn.commit()
        conn.close()

        return FolderRecord(
            id=folder_id,
            name=name,
            parent_id=parent_id,
            created_at=now,
        )

    def get_folder(self, folder_id: str) -> Optional[FolderRecord]:
        """Get a folder by ID."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT * FROM folders WHERE id = ?
            """,
            (folder_id,),
        )
        row = cursor.fetchone()
        conn.close()

        if row:
            return FolderRecord(
                id=row["id"],
                name=row["name"],
                parent_id=row["parent_id"],
                created_at=row["created_at"],
            )
        return None

    def get_folder_by_name(self, name: str, parent_id: Optional[str] = None) -> Optional[FolderRecord]:
        """Get a folder by name and parent ID.

        Args:
            name: Folder name
            parent_id: Parent folder ID (None for root folders)
        """
        conn = self._get_conn()
        cursor = conn.cursor()

        if parent_id is not None:
            cursor.execute(
                """
                SELECT * FROM folders WHERE name = ? AND parent_id = ?
                """,
                (name, parent_id),
            )
        else:
            cursor.execute(
                """
                SELECT * FROM folders WHERE name = ? AND parent_id IS NULL
                """,
                (name,),
            )
        row = cursor.fetchone()
        conn.close()

        if row:
            return FolderRecord(
                id=row["id"],
                name=row["name"],
                parent_id=row["parent_id"],
                created_at=row["created_at"],
            )
        return None

    def get_or_create_folder_path(self, path: str, parent_id: Optional[str] = None) -> FolderRecord:
        """Get or create a folder path (supports nested paths like 'a/b/c').

        Args:
            path: Folder path (can contain / or \ as separators)
            parent_id: Starting parent folder ID (None for root)

        Returns:
            The last folder in the path
        """
        # Normalize path separators
        normalized_path = path.replace("\\", "/")
        parts = [p.strip() for p in normalized_path.split("/") if p.strip()]

        current_parent_id = parent_id
        current_folder = None

        for part in parts:
            # Try to find existing folder
            existing = self.get_folder_by_name(part, current_parent_id)
            if existing:
                current_folder = existing
                current_parent_id = existing.id
            else:
                # Create new folder
                new_folder = self.create_folder(part, current_parent_id)
                current_folder = new_folder
                current_parent_id = new_folder.id

        return current_folder

    def list_folders(self, parent_id: Optional[str] = None) -> List[FolderRecord]:
        """List folders.

        Args:
            parent_id: Parent folder ID (None for root folders)
        """
        conn = self._get_conn()
        cursor = conn.cursor()

        if parent_id is not None:
            cursor.execute(
                """
                SELECT * FROM folders WHERE parent_id = ?
                ORDER BY name
                """,
                (parent_id,),
            )
        else:
            cursor.execute(
                """
                SELECT * FROM folders WHERE parent_id IS NULL
                ORDER BY name
                """
            )
        folders = [
            FolderRecord(
                id=row["id"],
                name=row["name"],
                parent_id=row["parent_id"],
                created_at=row["created_at"],
            )
            for row in cursor.fetchall()
        ]
        conn.close()
        return folders

    def list_all_folders(self) -> List[FolderRecord]:
        """List all folders."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT * FROM folders ORDER BY name
            """
        )
        folders = [
            FolderRecord(
                id=row["id"],
                name=row["name"],
                parent_id=row["parent_id"],
                created_at=row["created_at"],
            )
            for row in cursor.fetchall()
        ]
        conn.close()
        return folders

    def update_folder(self, folder_id: str, name: str) -> bool:
        """Update folder name."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            UPDATE folders SET name = ? WHERE id = ?
            """,
            (name, folder_id),
        )
        conn.commit()
        updated = cursor.rowcount > 0
        conn.close()
        return updated

    def _get_folder_descendant_ids(self, cursor, folder_id: str) -> set:
        """Get all descendant folder IDs (children, grandchildren, ...) of a folder."""
        descendants = set()
        stack = [folder_id]
        while stack:
            fid = stack.pop()
            cursor.execute(
                "SELECT id FROM folders WHERE parent_id = ?",
                (fid,),
            )
            for row in cursor.fetchall():
                child_id = row["id"]
                if child_id not in descendants:
                    descendants.add(child_id)
                    stack.append(child_id)
        return descendants

    def move_folder(self, folder_id: str, new_parent_id: Optional[str]) -> bool:
        """Move a folder to a new parent. new_parent_id=None means root.
        Does not allow moving into self or any descendant (no cycles).
        """
        conn = self._get_conn()
        cursor = conn.cursor()

        folder = self.get_folder(folder_id)
        if not folder:
            conn.close()
            return False

        if new_parent_id is not None:
            parent = self.get_folder(new_parent_id)
            if not parent:
                conn.close()
                return False
            # Cannot move into self or any descendant
            descendants = self._get_folder_descendant_ids(cursor, folder_id)
            descendants.add(folder_id)
            if new_parent_id in descendants:
                conn.close()
                return False

        cursor.execute(
            "UPDATE folders SET parent_id = ? WHERE id = ?",
            (new_parent_id, folder_id),
        )
        conn.commit()
        updated = cursor.rowcount > 0
        conn.close()
        return updated

    def delete_folder(self, folder_id: str) -> Tuple[int, int, int, int]:
        """Delete a folder and all its contents (subfolders and files).

        This method recursively deletes:
        - All files in the folder and its subfolders (including physical files)
        - All subfolders
        - The folder itself

        Returns:
            Tuple of (deleted_folders_count, deleted_files_count, deleted_asr_history_count, deleted_children_count)
        """
        conn = self._get_conn()
        cursor = conn.cursor()

        deleted_folders = 0
        deleted_files = 0
        deleted_history = 0
        deleted_children = 0

        # Helper function to recursively delete folder contents
        def delete_folder_recursive(fid: str):
            nonlocal deleted_folders, deleted_files, deleted_history, deleted_children

            # Get all files in this folder
            cursor.execute(
                """
                SELECT id, file_path FROM files WHERE folder_id = ?
                """,
                (fid,),
            )
            files = cursor.fetchall()

            # Delete each file (including physical files)
            for file_row in files:
                file_id = file_row["id"]
                file_path = file_row["file_path"]

                # Delete ASR history for this file
                cursor.execute("DELETE FROM asr_history WHERE file_id = ?", (file_id,))
                deleted_history += cursor.rowcount

                # Delete physical file
                full_path = self.get_full_file_path(file_path)
                if full_path.exists():
                    try:
                        full_path.unlink()
                    except Exception:
                        pass  # Ignore file deletion errors

                # Delete child files (split/trim/convert results)
                cursor.execute(
                    "SELECT id, file_path FROM files WHERE file_category = 'child' and ref_id = ?", (file_id,)
                )
                child_files = cursor.fetchall()
                for child_row in child_files:
                    child_id = child_row["id"]
                    child_path = child_row["file_path"]

                    # Delete ASR history for child file
                    cursor.execute("DELETE FROM asr_history WHERE file_id = ?", (child_id,))
                    deleted_history += cursor.rowcount

                    # Delete physical child file
                    if child_path:
                        full_child_path = self.get_full_file_path(child_path)
                        if full_child_path.exists():
                            try:
                                full_child_path.unlink()
                            except Exception:
                                pass  # Ignore file deletion errors

                    # Delete child file reference
                    cursor.execute("DELETE FROM files WHERE id = ?", (child_id,))
                    deleted_children += 1

                # Delete file reference
                cursor.execute("DELETE FROM files WHERE id = ?", (file_id,))
                deleted_files += 1

            # Get all child folders
            cursor.execute(
                """
                SELECT id FROM folders WHERE parent_id = ?
                """,
                (fid,),
            )
            child_folders = cursor.fetchall()

            # Recursively delete child folders
            for folder_row in child_folders:
                delete_folder_recursive(folder_row["id"])

            # 目录被删除后解除课程绑定，避免课程指向不存在的目录
            cursor.execute("UPDATE courses SET folder_id = NULL WHERE folder_id = ?", (fid,))

            # Delete this folder (child folders will be deleted by CASCADE)
            cursor.execute(
                """
                DELETE FROM folders WHERE id = ?
                """,
                (fid,),
            )
            if cursor.rowcount > 0:
                deleted_folders += 1

        # Start recursive deletion
        delete_folder_recursive(folder_id)

        conn.commit()
        conn.close()

        return deleted_folders, deleted_files, deleted_history, deleted_children

    def move_file_to_folder(self, file_id: str, folder_id: Optional[str] = None) -> bool:
        """Move a file to a folder.

        Args:
            file_id: File ID to move
            folder_id: Target folder ID (None for root)
        """
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            UPDATE files SET folder_id = ? WHERE id = ?
            """,
            (folder_id, file_id),
        )
        conn.commit()
        updated = cursor.rowcount > 0
        conn.close()
        return updated

    def move_files_to_folder(self, file_ids: List[str], folder_id: Optional[str] = None) -> int:
        """Move many files into one folder in batches.

        Args:
            file_ids: File IDs to move; duplicates are ignored
            folder_id: Target folder ID (None for root)

        Returns:
            Number of files actually moved (already in the target folder not counted).
        """
        ids = [fid for fid in dict.fromkeys(file_ids) if fid]
        if not ids:
            return 0

        # 目标为根目录时只搬有目录的；指定目录时跳过已在该目录的文件
        if folder_id is None:
            where_extra = " AND folder_id IS NOT NULL"
            extra_param: Optional[str] = None
        else:
            where_extra = " AND (folder_id IS NULL OR folder_id != ?)"
            extra_param = folder_id

        moved = 0
        conn = self._get_conn()
        cursor = conn.cursor()
        for start in range(0, len(ids), _ID_CHUNK_SIZE):
            chunk = ids[start : start + _ID_CHUNK_SIZE]
            placeholders = ",".join("?" * len(chunk))
            params: List[Optional[str]] = [folder_id, *chunk]
            if extra_param is not None:
                params.append(extra_param)
            cursor.execute(
                f"UPDATE files SET folder_id = ? WHERE id IN ({placeholders}){where_extra}",
                params,
            )
            moved += cursor.rowcount
        conn.commit()
        conn.close()
        return moved
