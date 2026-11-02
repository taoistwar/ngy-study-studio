"""
用户与登录会话的建表与 DAO。

``file_manager.py`` 已经很长，用户/会话这类与课程无关的表用 mixin 挂在
``DatabaseManager`` 上：SQL 仍然集中在 db 层，不引入 ORM，也不和其它表混在一起。
"""

from __future__ import annotations

import sqlite3
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import List, Optional


@dataclass
class UserRecord:
    """一个本地账号；口令只存 PBKDF2 散列，会话只存 token 散列。"""

    id: str
    username: str
    display_name: str
    role: str
    default_language: str
    enabled: bool
    password_hash: str
    password_salt: str
    created_at: str
    last_login_at: Optional[str] = None


class AccountsMixin:
    """users / user_sessions 两张表及其读写（由 DatabaseManager 继承）。"""

    def _init_accounts(self, conn: sqlite3.Connection) -> None:
        cursor = conn.cursor()
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                username TEXT NOT NULL UNIQUE,
                display_name TEXT NOT NULL DEFAULT '',
                role TEXT NOT NULL DEFAULT 'user',
                default_language TEXT NOT NULL DEFAULT 'zh',
                enabled INTEGER NOT NULL DEFAULT 1,
                password_hash TEXT NOT NULL,
                password_salt TEXT NOT NULL,
                created_at TEXT NOT NULL,
                last_login_at TEXT
            )
            """
        )
        cursor.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username)"
        )
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS user_sessions (
                token_hash TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
            """
        )
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id)"
        )

    @staticmethod
    def _row_to_user(row: sqlite3.Row) -> UserRecord:
        return UserRecord(
            id=row["id"],
            username=row["username"],
            display_name=row["display_name"] or "",
            role=row["role"] or "user",
            default_language=row["default_language"] or "zh",
            enabled=bool(row["enabled"]),
            password_hash=row["password_hash"] or "",
            password_salt=row["password_salt"] or "",
            created_at=row["created_at"] or "",
            last_login_at=row["last_login_at"],
        )

    _USER_COLUMNS = (
        "id, username, display_name, role, default_language, enabled, "
        "password_hash, password_salt, created_at, last_login_at"
    )

    def count_users(self) -> int:
        conn = self._get_conn()
        try:
            row = conn.execute("SELECT COUNT(*) AS n FROM users").fetchone()
            return int(row["n"]) if row else 0
        finally:
            conn.close()

    def create_user(
        self,
        username: str,
        password_hash: str,
        password_salt: str,
        role: str = "user",
        display_name: str = "",
        default_language: str = "zh",
        enabled: bool = True,
    ) -> UserRecord:
        """Insert one account; ``username`` is unique."""
        uid = str(uuid.uuid4())
        created = datetime.now(timezone.utc).isoformat()
        conn = self._get_conn()
        try:
            conn.execute(
                """INSERT INTO users
                   (id, username, display_name, role, default_language, enabled,
                    password_hash, password_salt, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    uid,
                    username,
                    display_name or username,
                    role,
                    default_language,
                    1 if enabled else 0,
                    password_hash,
                    password_salt,
                    created,
                ),
            )
            conn.commit()
        finally:
            conn.close()
        return UserRecord(
            id=uid,
            username=username,
            display_name=display_name or username,
            role=role,
            default_language=default_language,
            enabled=enabled,
            password_hash=password_hash,
            password_salt=password_salt,
            created_at=created,
        )

    def get_user(self, user_id: str) -> Optional[UserRecord]:
        conn = self._get_conn()
        try:
            row = conn.execute(
                f"SELECT {self._USER_COLUMNS} FROM users WHERE id = ?", (user_id,)
            ).fetchone()
        finally:
            conn.close()
        return self._row_to_user(row) if row else None

    def get_user_by_username(self, username: str) -> Optional[UserRecord]:
        conn = self._get_conn()
        try:
            row = conn.execute(
                f"SELECT {self._USER_COLUMNS} FROM users WHERE username = ?", (username,)
            ).fetchone()
        finally:
            conn.close()
        return self._row_to_user(row) if row else None

    def list_users(self) -> List[UserRecord]:
        conn = self._get_conn()
        try:
            rows = conn.execute(
                f"SELECT {self._USER_COLUMNS} FROM users ORDER BY created_at"
            ).fetchall()
        finally:
            conn.close()
        return [self._row_to_user(r) for r in rows]

    def update_user(self, user_id: str, **fields) -> Optional[UserRecord]:
        """Update whitelisted columns; unknown keys are ignored."""
        allowed = {
            "display_name",
            "role",
            "default_language",
            "enabled",
            "password_hash",
            "password_salt",
        }
        changes = {k: v for k, v in fields.items() if k in allowed and v is not None}
        if changes:
            if "enabled" in changes:
                changes["enabled"] = 1 if changes["enabled"] else 0
            assignments = ", ".join(f"{k} = ?" for k in changes)
            conn = self._get_conn()
            try:
                conn.execute(
                    f"UPDATE users SET {assignments} WHERE id = ?",
                    (*changes.values(), user_id),
                )
                conn.commit()
            finally:
                conn.close()
        return self.get_user(user_id)

    def delete_user(self, user_id: str) -> bool:
        conn = self._get_conn()
        try:
            cursor = conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
            deleted = cursor.rowcount > 0
            conn.commit()
        finally:
            conn.close()
        return deleted

    def touch_user_login(self, user_id: str) -> None:
        now = datetime.now(timezone.utc).isoformat()
        conn = self._get_conn()
        try:
            conn.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (now, user_id))
            conn.commit()
        finally:
            conn.close()

    # ---------- 登录会话 ----------

    def create_user_session(self, user_id: str, token_hash: str, expires_at: str) -> None:
        now = datetime.now(timezone.utc).isoformat()
        conn = self._get_conn()
        try:
            conn.execute(
                """INSERT OR REPLACE INTO user_sessions
                   (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)""",
                (token_hash, user_id, now, expires_at),
            )
            conn.commit()
        finally:
            conn.close()

    def get_user_by_session(self, token_hash: str) -> Optional[UserRecord]:
        """Resolve a session token to an enabled user; expired sessions are ignored."""
        now = datetime.now(timezone.utc).isoformat()
        conn = self._get_conn()
        try:
            row = conn.execute(
                f"""SELECT u.id, u.username, u.display_name, u.role, u.default_language,
                           u.enabled, u.password_hash, u.password_salt, u.created_at,
                           u.last_login_at
                    FROM user_sessions s JOIN users u ON u.id = s.user_id
                    WHERE s.token_hash = ? AND s.expires_at > ? AND u.enabled = 1""",
                (token_hash, now),
            ).fetchone()
        finally:
            conn.close()
        return self._row_to_user(row) if row else None

    def delete_user_session(self, token_hash: str) -> None:
        conn = self._get_conn()
        try:
            conn.execute("DELETE FROM user_sessions WHERE token_hash = ?", (token_hash,))
            conn.commit()
        finally:
            conn.close()

    def delete_user_sessions(self, user_id: str) -> None:
        """Revoke every session of one user (改密/禁用后的强制下线）。"""
        conn = self._get_conn()
        try:
            conn.execute("DELETE FROM user_sessions WHERE user_id = ?", (user_id,))
            conn.commit()
        finally:
            conn.close()

    def purge_expired_sessions(self) -> None:
        now = datetime.now(timezone.utc).isoformat()
        conn = self._get_conn()
        try:
            conn.execute("DELETE FROM user_sessions WHERE expires_at <= ?", (now,))
            conn.commit()
        finally:
            conn.close()
