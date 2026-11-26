"""
离线任务队列：入队、抢占、状态回写、优先级与暂停。
"""

from __future__ import annotations

import logging
import json
import uuid
from datetime import datetime, timezone
from typing import List, Optional, Tuple


logger = logging.getLogger(__name__)


class OfflineTasksMixin:
    """离线任务队列：入队、抢占、状态回写、优先级与暂停。（DatabaseManager 继承本 mixin）。"""

    @staticmethod
    def _offline_task_row_to_dict(row) -> dict:
        def _loads(raw, default):
            if not raw:
                return default
            try:
                return json.loads(raw)
            except (TypeError, json.JSONDecodeError):
                return default

        return {
            "id": row["id"],
            "type": row["type"],
            "title": row["title"],
            "status": row["status"],
            "priority": int(row["priority"] or 0),
            "progress": float(row["progress"] or 0),
            "message": row["message"] or "",
            "total": int(row["total"] or 0),
            "done": int(row["done"] or 0),
            "payload": _loads(row["payload"], {}),
            "result": _loads(row["result"], None) if row["result"] else None,
            "error": row["error"],
            "state": _loads(row["state"], {}),
            "cancel_requested": bool(row["cancel_requested"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "started_at": row["started_at"],
            "finished_at": row["finished_at"],
        }

    def add_offline_task(
        self,
        task_type: str,
        title: str,
        payload: Optional[dict] = None,
        priority: int = 0,
    ) -> dict:
        """Create a pending offline task and return it."""
        task_id = uuid.uuid4().hex[:12]
        now = datetime.now(timezone.utc).isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """INSERT INTO offline_tasks
               (id, type, title, status, priority, progress, message, total, done,
                payload, state, created_at, updated_at)
               VALUES (?, ?, ?, 'pending', ?, 0, '等待开始…', 0, 0, ?, '{}', ?, ?)""",
            (
                task_id,
                task_type,
                title,
                int(priority or 0),
                json.dumps(payload or {}, ensure_ascii=False),
                now,
                now,
            ),
        )
        cursor.execute("SELECT * FROM offline_tasks WHERE id = ?", (task_id,))
        row = cursor.fetchone()
        conn.commit()
        conn.close()
        return self._offline_task_row_to_dict(row)

    def get_offline_task(self, task_id: str) -> Optional[dict]:
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM offline_tasks WHERE id = ?", (task_id,))
        row = cursor.fetchone()
        conn.close()
        return self._offline_task_row_to_dict(row) if row else None

    @staticmethod
    def _offline_task_conditions(
        statuses: Optional[List[str]] = None,
        task_type: Optional[str] = None,
        search: Optional[str] = None,
    ) -> Tuple[List[str], list]:
        """Build the WHERE conditions shared by list / count / batch operations."""
        conditions: List[str] = []
        params: list = []
        if statuses:
            placeholders = ", ".join("?" for _ in statuses)
            conditions.append(f"status IN ({placeholders})")
            params.extend(statuses)
        if task_type:
            conditions.append("type = ?")
            params.append(task_type)
        if search and search.strip():
            keyword = f"%{search.strip()}%"
            conditions.append("(title LIKE ? OR message LIKE ? OR id LIKE ?)")
            params.extend([keyword, keyword, keyword])
        return conditions, params

    @classmethod
    def _offline_task_where(
        cls,
        statuses: Optional[List[str]] = None,
        task_type: Optional[str] = None,
        search: Optional[str] = None,
    ) -> Tuple[str, list]:
        conditions, params = cls._offline_task_conditions(statuses, task_type, search)
        where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
        return where, params

    def list_offline_tasks(
        self,
        statuses: Optional[List[str]] = None,
        task_type: Optional[str] = None,
        search: Optional[str] = None,
        limit: Optional[int] = None,
        offset: Optional[int] = None,
    ) -> List[dict]:
        where, params = self._offline_task_where(statuses, task_type, search)
        sql = f"SELECT * FROM offline_tasks {where} ORDER BY created_at DESC, id DESC"
        if limit is not None:
            sql += " LIMIT ? OFFSET ?"
            params = [*params, limit, offset or 0]
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(sql, params)
        rows = cursor.fetchall()
        conn.close()
        return [self._offline_task_row_to_dict(r) for r in rows]

    def count_offline_tasks(
        self,
        statuses: Optional[List[str]] = None,
        task_type: Optional[str] = None,
        search: Optional[str] = None,
    ) -> int:
        where, params = self._offline_task_where(statuses, task_type, search)
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(f"SELECT COUNT(*) FROM offline_tasks {where}", params)
        count = cursor.fetchone()[0]
        conn.close()
        return int(count or 0)

    def claim_next_offline_task(self) -> Optional[dict]:
        """Atomically move the highest-priority pending task to processing."""
        conn = self._get_conn()
        cursor = conn.cursor()
        try:
            cursor.execute("BEGIN IMMEDIATE")
            cursor.execute(
                """SELECT * FROM offline_tasks
                   WHERE status = 'pending'
                   ORDER BY priority DESC, created_at ASC, id ASC
                   LIMIT 1"""
            )
            row = cursor.fetchone()
            if not row:
                conn.commit()
                return None
            now = datetime.now(timezone.utc).isoformat()
            cursor.execute(
                """UPDATE offline_tasks
                   SET status = 'processing', message = ?, started_at = ?, updated_at = ?
                   WHERE id = ?""",
                ("开始执行…", now, now, row["id"]),
            )
            cursor.execute("SELECT * FROM offline_tasks WHERE id = ?", (row["id"],))
            claimed = cursor.fetchone()
            conn.commit()
            return self._offline_task_row_to_dict(claimed)
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def save_offline_task_state(self, task_id: str, state: dict) -> None:
        """Persist progress/result and any task-specific extra fields."""
        now = datetime.now(timezone.utc).isoformat()
        base_keys = {
            "id",
            "type",
            "title",
            "status",
            "priority",
            "progress",
            "message",
            "total",
            "done",
            "payload",
            "result",
            "error",
            "state",
            "cancel_requested",
            "created_at",
            "updated_at",
            "started_at",
            "finished_at",
        }
        status = state.get("status") or "processing"
        terminal = status in ("completed", "failed", "canceled")
        extra = {k: v for k, v in state.items() if k not in base_keys}
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """UPDATE offline_tasks SET
                 status = ?, progress = ?, message = ?, total = ?, done = ?,
                 result = ?, error = ?, state = ?, updated_at = ?,
                 finished_at = CASE WHEN ? = 1 THEN ? ELSE finished_at END
               WHERE id = ?""",
            (
                status,
                float(state.get("progress") or 0),
                state.get("message") or "",
                int(state.get("total") or 0),
                int(state.get("done") or 0),
                json.dumps(state.get("result"), ensure_ascii=False)
                if state.get("result") is not None
                else None,
                state.get("error"),
                json.dumps(extra, ensure_ascii=False, default=str),
                now,
                1 if terminal else 0,
                now,
                task_id,
            ),
        )
        conn.commit()
        conn.close()

    def update_offline_task_priority(self, task_id: str, priority: int) -> Optional[dict]:
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "UPDATE offline_tasks SET priority = ?, updated_at = ? WHERE id = ?",
            (int(priority), datetime.now(timezone.utc).isoformat(), task_id),
        )
        conn.commit()
        cursor.execute("SELECT * FROM offline_tasks WHERE id = ?", (task_id,))
        row = cursor.fetchone()
        conn.close()
        return self._offline_task_row_to_dict(row) if row else None

    def cancel_offline_task(self, task_id: str) -> Optional[dict]:
        """Cancel a pending task, or request cancellation of a running one."""
        task = self.get_offline_task(task_id)
        if not task:
            return None
        now = datetime.now(timezone.utc).isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        if task["status"] == "pending":
            cursor.execute(
                """UPDATE offline_tasks
                   SET status = 'canceled', message = '已取消', updated_at = ?, finished_at = ?
                   WHERE id = ?""",
                (now, now, task_id),
            )
        elif task["status"] == "processing":
            cursor.execute(
                """UPDATE offline_tasks
                   SET cancel_requested = 1, message = '取消请求已提交，等待当前步骤结束…', updated_at = ?
                   WHERE id = ?""",
                (now, task_id),
            )
        conn.commit()
        conn.close()
        return self.get_offline_task(task_id)

    def cancel_offline_tasks(
        self,
        task_ids: Optional[List[str]] = None,
        statuses: Optional[List[str]] = None,
        task_type: Optional[str] = None,
        search: Optional[str] = None,
    ) -> dict:
        """Batch cancel: pending tasks turn canceled, running ones get a cancel request.

        `task_ids` narrows the batch to explicit rows; the filter arguments reuse the
        list page conditions so the UI can cancel everything matching the current
        filters without shipping thousands of ids from the browser.
        """
        if task_ids is not None and not task_ids:
            return {"canceled": 0, "requested": 0, "total": 0}
        conditions, params = self._offline_task_conditions(statuses, task_type, search)
        if task_ids is not None:
            placeholders = ", ".join("?" for _ in task_ids)
            conditions.append(f"id IN ({placeholders})")
            params.extend(task_ids)

        now = datetime.now(timezone.utc).isoformat()
        pending_where = " AND ".join([*conditions, "status = 'pending'"])
        processing_where = " AND ".join([*conditions, "status = 'processing'"])
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            f"""UPDATE offline_tasks
                SET status = 'canceled', message = '已取消', updated_at = ?, finished_at = ?
                WHERE {pending_where}""",
            [now, now, *params],
        )
        canceled = cursor.rowcount
        cursor.execute(
            f"""UPDATE offline_tasks
                SET cancel_requested = 1, message = '取消请求已提交，等待当前步骤结束…',
                    updated_at = ?
                WHERE {processing_where}""",
            [now, *params],
        )
        requested = cursor.rowcount
        conn.commit()
        conn.close()
        return {
            "canceled": int(canceled or 0),
            "requested": int(requested or 0),
            "total": int(canceled or 0) + int(requested or 0),
        }

    def delete_offline_tasks(
        self,
        task_ids: Optional[List[str]] = None,
        statuses: Optional[List[str]] = None,
        task_type: Optional[str] = None,
        search: Optional[str] = None,
    ) -> dict:
        """Batch delete finished tasks; queued/running rows are always kept.

        Returns the deleted ids so the caller can clean up their derived data
        (逐句工程、配音片段缓存).
        """
        if task_ids is not None and not task_ids:
            return {"deleted": 0, "ids": []}
        conditions, params = self._offline_task_conditions(statuses, task_type, search)
        if task_ids is not None:
            placeholders = ", ".join("?" for _ in task_ids)
            conditions.append(f"id IN ({placeholders})")
            params.extend(task_ids)
        conditions.append("status IN ('completed', 'failed', 'canceled')")
        where = " AND ".join(conditions)

        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(f"SELECT id FROM offline_tasks WHERE {where}", params)
        ids = [row["id"] for row in cursor.fetchall()]
        if ids:
            cursor.execute(f"DELETE FROM offline_tasks WHERE {where}", params)
        conn.commit()
        conn.close()
        return {"deleted": len(ids), "ids": ids}

    def retry_offline_task(self, task_id: str) -> Optional[dict]:
        """Requeue a failed/canceled task (or a task whose worker died)."""
        task = self.get_offline_task(task_id)
        if not task:
            return None
        if task["status"] not in ("failed", "canceled"):
            return task
        now = datetime.now(timezone.utc).isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """UPDATE offline_tasks SET
                 status = 'pending', progress = 0, message = '等待重试…',
                 done = 0, result = NULL, error = NULL, state = '{}',
                 cancel_requested = 0, started_at = NULL, finished_at = NULL, updated_at = ?
               WHERE id = ?""",
            (now, task_id),
        )
        conn.commit()
        conn.close()
        return self.get_offline_task(task_id)

    def reset_running_offline_tasks(self) -> int:
        """Requeue tasks left running by a previous process."""
        now = datetime.now(timezone.utc).isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """UPDATE offline_tasks SET
                 status = 'pending', progress = 0, message = '服务重启，已重新排队',
                 done = 0, state = '{}', cancel_requested = 0,
                 started_at = NULL, finished_at = NULL, updated_at = ?
               WHERE status = 'processing'""",
            (now,),
        )
        count = cursor.rowcount
        conn.commit()
        conn.close()
        return int(count or 0)

    def is_offline_task_cancel_requested(self, task_id: str) -> bool:
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("SELECT cancel_requested FROM offline_tasks WHERE id = ?", (task_id,))
        row = cursor.fetchone()
        conn.close()
        return bool(row and row[0])

    def delete_offline_task(self, task_id: str) -> bool:
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "DELETE FROM offline_tasks WHERE id = ? AND status IN ('completed', 'failed', 'canceled')",
            (task_id,),
        )
        deleted = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return deleted

    def get_offline_task_settings(self) -> dict:
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("SELECT settings FROM offline_task_settings WHERE id = 1")
        row = cursor.fetchone()
        conn.close()
        if not row or not row[0]:
            return {}
        try:
            data = json.loads(row[0])
            return data if isinstance(data, dict) else {}
        except (TypeError, json.JSONDecodeError):
            return {}

    def save_offline_task_settings(self, settings: dict) -> dict:
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "UPDATE offline_task_settings SET settings = ? WHERE id = 1",
            (json.dumps(settings, ensure_ascii=False),),
        )
        conn.commit()
        conn.close()
        return settings
