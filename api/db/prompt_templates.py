"""
解读/提问提示词模板表与 DAO。

模板按 ``(key, language)`` 唯一：``key`` 区分用途（逐句解读 / 用户提问），
``language`` 决定这套模板本身用哪种语言书写，从而保证「中文版用中文解读、
英语版用英文解读」。内置文案的初始值在 ``api/prompts.py``，本文件只负责存取。
"""

from __future__ import annotations

import sqlite3
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import List, Optional


@dataclass
class PromptTemplateRecord:
    """一套提示词模板；``content`` 里用 ``{占位符}`` 引用课程/句子等上下文。"""

    id: str
    key: str
    language: str
    title: str
    content: str
    is_builtin: bool
    updated_at: str
    updated_by: Optional[str] = None


class PromptTemplatesMixin:
    """prompt_templates 表及其读写（由 DatabaseManager 继承）。"""

    def _init_prompt_templates(self, conn: sqlite3.Connection) -> None:
        cursor = conn.cursor()
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS prompt_templates (
                id TEXT PRIMARY KEY,
                key TEXT NOT NULL,
                language TEXT NOT NULL,
                title TEXT NOT NULL DEFAULT '',
                content TEXT NOT NULL DEFAULT '',
                is_builtin INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL,
                updated_by TEXT,
                UNIQUE (key, language)
            )
            """
        )

    _PROMPT_COLUMNS = "id, key, language, title, content, is_builtin, updated_at, updated_by"

    @staticmethod
    def _row_to_prompt(row: sqlite3.Row) -> PromptTemplateRecord:
        return PromptTemplateRecord(
            id=row["id"],
            key=row["key"],
            language=row["language"],
            title=row["title"] or "",
            content=row["content"] or "",
            is_builtin=bool(row["is_builtin"]),
            updated_at=row["updated_at"] or "",
            updated_by=row["updated_by"],
        )

    def list_prompt_templates(self) -> List[PromptTemplateRecord]:
        conn = self._get_conn()
        try:
            rows = conn.execute(
                f"SELECT {self._PROMPT_COLUMNS} FROM prompt_templates ORDER BY key, language"
            ).fetchall()
        finally:
            conn.close()
        return [self._row_to_prompt(r) for r in rows]

    def get_prompt_template(self, key: str, language: str) -> Optional[PromptTemplateRecord]:
        conn = self._get_conn()
        try:
            row = conn.execute(
                f"SELECT {self._PROMPT_COLUMNS} FROM prompt_templates WHERE key = ? AND language = ?",
                (key, language),
            ).fetchone()
        finally:
            conn.close()
        return self._row_to_prompt(row) if row else None

    def insert_prompt_template(
        self,
        key: str,
        language: str,
        title: str,
        content: str,
        is_builtin: bool = True,
    ) -> Optional[PromptTemplateRecord]:
        """Insert one template unless ``(key, language)`` already exists."""
        now = datetime.now(timezone.utc).isoformat()
        conn = self._get_conn()
        try:
            conn.execute(
                """INSERT OR IGNORE INTO prompt_templates
                   (id, key, language, title, content, is_builtin, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (
                    str(uuid.uuid4()),
                    key,
                    language,
                    title,
                    content,
                    1 if is_builtin else 0,
                    now,
                ),
            )
            conn.commit()
        finally:
            conn.close()
        return self.get_prompt_template(key, language)

    def save_prompt_template(
        self,
        key: str,
        language: str,
        title: str,
        content: str,
        updated_by: Optional[str] = None,
    ) -> PromptTemplateRecord:
        """Create or overwrite one template."""
        now = datetime.now(timezone.utc).isoformat()
        conn = self._get_conn()
        try:
            conn.execute(
                """INSERT INTO prompt_templates
                   (id, key, language, title, content, is_builtin, updated_at, updated_by)
                   VALUES (?, ?, ?, ?, ?, 1, ?, ?)
                   ON CONFLICT(key, language) DO UPDATE SET
                     title = excluded.title,
                     content = excluded.content,
                     updated_at = excluded.updated_at,
                     updated_by = excluded.updated_by""",
                (
                    str(uuid.uuid4()),
                    key,
                    language,
                    title,
                    content,
                    now,
                    updated_by,
                ),
            )
            conn.commit()
        finally:
            conn.close()
        record = self.get_prompt_template(key, language)
        assert record is not None
        return record
