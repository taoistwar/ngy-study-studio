"""
DatabaseManager：把各表 mixin 组合成一个数据库门面，并持有全局单例。
"""

from __future__ import annotations

import logging
import sqlite3
from pathlib import Path
from typing import Optional

from api.db.accounts import AccountsMixin
from api.db.prompt_templates import PromptTemplatesMixin
from api.telemetry import sql_logging_enabled

from .records import DB_PATH, ensure_dirs

from .schema import SchemaMixin
from .migrations import MigrationsMixin
from .files import FilesMixin
from .folders import FoldersMixin
from .file_links import FileLinksMixin
from .tts_records import TtsRecordsMixin
from .asr_history import AsrHistoryMixin
from .tts_voices import TtsVoicesMixin
from .llm import LlmMixin
from .interpretation import InterpretationMixin
from .courses import CoursesMixin
from .lessons import LessonsMixin
from .lesson_versions import LessonVersionsMixin
from .offline_tasks import OfflineTasksMixin
from .settings import SettingsMixin

logger = logging.getLogger(__name__)


class DatabaseManager(
    SchemaMixin,
    MigrationsMixin,
    FilesMixin,
    FoldersMixin,
    FileLinksMixin,
    TtsRecordsMixin,
    AsrHistoryMixin,
    TtsVoicesMixin,
    LlmMixin,
    InterpretationMixin,
    CoursesMixin,
    LessonsMixin,
    LessonVersionsMixin,
    OfflineTasksMixin,
    SettingsMixin,
    AccountsMixin,
    PromptTemplatesMixin,
):
    """SQLite 数据库门面：文件、目录、课程、TTS、LLM、离线任务等读写入口。

    表按职责拆到 ``api.db.file_manager`` 包内的多个 mixin：
    ``schema`` / ``migrations`` / ``files`` / ``folders`` / ``courses`` ……
    账号与提示词模板在 ``api.db.accounts`` / ``api.db.prompt_templates``。
    SQL 仍全部落在 db 层，不引入 ORM。
    """

    def __init__(self, db_path: Path = DB_PATH):
        ensure_dirs()
        self.db_path = db_path
        self._init_db()

    def _get_conn(self) -> sqlite3.Connection:
        """Get database connection."""
        conn = sqlite3.connect(str(self.db_path))
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        # SQL 明细默认关闭（LOG_SQL=1 时以 DEBUG 输出），避免每条查询都刷一行日志
        if sql_logging_enabled():
            conn.set_trace_callback(lambda sql: logger.debug("SQL: %s", (sql or "").strip()))
        return conn


# ============== Global Instance ==============

db: Optional[DatabaseManager] = None


def get_db() -> DatabaseManager:
    """Get or create database manager instance."""
    global db
    if db is None:
        db = DatabaseManager()
    return db
