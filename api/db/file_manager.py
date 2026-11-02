"""
File Management Subsystem for ASR Application.

Features:
- SQLite database for metadata storage
- Audio file splitting with silence detection
- Parent-child file relationships
"""

import hashlib
import json
import logging
import os
import shutil
import sqlite3
import uuid
import wave
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import List, Optional, Tuple

import numpy as np

from api.db.accounts import AccountsMixin
from api.db.prompt_templates import PromptTemplatesMixin
from api.languages import LANGUAGES
from api.telemetry import sql_logging_enabled

logger = logging.getLogger(__name__)

# Storage directories (project root is two levels up from api/db/)
DATA_DIR = Path(__file__).parent.parent.parent / "data"
FILES_DIR = DATA_DIR / "files"
DB_PATH = DATA_DIR / "asr_app.db"

# 批量按 id 查询/更新时单条 SQL 最多绑定的 id 数（老版本 SQLite 变量上限 999）
_ID_CHUNK_SIZE = 500


def ensure_dirs():
    """Ensure data directories exist."""
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    FILES_DIR.mkdir(parents=True, exist_ok=True)


def calculate_file_sha1(file_path: Path, chunk_size: int = 1024 * 1024) -> str:
    """Calculate SHA1 hash for a file."""
    hasher = hashlib.sha1()
    with open(file_path, "rb") as f:
        while True:
            chunk = f.read(chunk_size)
            if not chunk:
                break
            hasher.update(chunk)
    return hasher.hexdigest()


# ============== Database Models ==============


@dataclass
class FileRecord:
    """Represents a file in the system."""

    id: str
    filename: str
    original_filename: str
    file_path: str
    file_type: str  # 'audio', 'text', etc.
    mime_type: str
    file_size: int
    file_category: str = "raw"  # 'raw', 'child', 'convert'
    ref_id: Optional[str] = None  # Reference to original file ID
    content_hash: Optional[str] = None  # SHA1 hash of file content
    duration: Optional[float] = None  # For audio files
    sample_rate: Optional[int] = None  # For audio files
    channels: Optional[int] = None  # For audio files
    is_lossless: Optional[bool] = None  # For audio files (True=lossless, False=lossy)
    bitrate: Optional[str] = None  # For audio files (e.g., "128k", "320k")
    folder_id: Optional[str] = None  # Reference to folder ID
    created_at: str = field(default_factory=lambda: datetime.now().isoformat())
    metadata: dict = field(default_factory=dict)
    video_width: Optional[int] = None
    video_height: Optional[int] = None
    video_codec: Optional[str] = None
    frame_rate: Optional[float] = None
    video_bitrate: Optional[str] = None
    audio_codec: Optional[str] = None
    audio_bitrate: Optional[str] = None
    description: Optional[str] = None  # 用户对该文件的描述


@dataclass
class FolderRecord:
    """Represents a folder in the system."""

    id: str
    name: str
    parent_id: Optional[str] = None  # Reference to parent folder ID
    created_at: str = field(default_factory=lambda: datetime.now().isoformat())


@dataclass
class TtsVoiceRecord:
    """Represents a TTS voice (builtin, cloned, or designed)."""

    id: str
    name: str
    type: str  # 'builtin' | 'cloned' | 'designed'
    ref_audio_file_id: Optional[str] = None
    ref_text: Optional[str] = None
    instruct: Optional[str] = None  # for type='designed': natural language voice description
    created_at: str = ""


@dataclass
class TtsPreviewTextRecord:
    """One preview text used for TTS voice preview audio generation."""

    id: str
    text: str
    sort_order: int = 0
    created_at: str = ""


@dataclass
class LlmProviderRecord:
    """OpenAI-compatible LLM provider config."""

    id: str
    name: str
    base_url: str
    api_key: str
    api_type: str
    models_json: str  # JSON array of model objects
    created_at: str = ""
    # 提供方级限流：同一 provider + base_url 共享的每分钟请求上限，0 表示不限
    rpm: int = 0


@dataclass
class InterpretationItemRecord:
    """One interpretation or Q&A item; tied to lesson (no longer to session)."""

    id: str
    lesson_id: str
    category: str  # 'interpretation' | 'qa'
    sentence_index: Optional[int] = None
    sentence_text: Optional[str] = None
    start_time: Optional[float] = None
    question: str = ""
    answer: str = ""
    created_at: str = ""
    # 条目所属的语言版本（解读所依据 / 提问时正在看的字幕版本）
    language: str = ""
    user_id: Optional[str] = None


@dataclass
class CourseRecord:
    """课程：一门具体的课（如「新概念英语第二册」），有且仅有一个默认语言。"""

    id: str
    name: str
    introduction: str
    created_at: str = ""
    language: Optional[str] = None  # 默认语言：课程唯一的语言属性，存语言代码
    folder_id: Optional[str] = None  # 课程文件目录（文件管理中的目录）


@dataclass
class CourseChapterRecord:
    """章节：一门课下的目录树节点，课节挂在章节下。"""

    id: str
    course_id: str
    parent_id: Optional[str]
    name: str
    created_at: str = ""
    sort_order: int = 0


def _parse_file_id_list(raw: Optional[str]) -> List[str]:
    """Parse JSON array of file ids; return empty list if null/empty/invalid."""
    if not raw or not raw.strip():
        return []
    try:
        out = json.loads(raw)
        return [str(x) for x in out] if isinstance(out, list) else []
    except (json.JSONDecodeError, TypeError):
        return []


@dataclass
class LessonRecord:
    """课节：一门课下的一节课；媒体 + 字幕或歌词（均可多选）。"""

    id: str
    course_id: str
    chapter_id: str
    name: str
    introduction: str
    media_file_id: str  # legacy: first of media_file_ids
    subtitle_file_id: Optional[str]  # legacy: first of subtitle_file_ids
    lyrics_file_id: Optional[str]  # legacy: first of lyrics_file_ids
    media_file_ids: List[str] = field(default_factory=list)  # 媒体文件：课节引用的视频/音频
    subtitle_file_ids: List[str] = field(default_factory=list)
    lyrics_file_ids: List[str] = field(default_factory=list)
    created_at: str = ""
    language: Optional[str] = None  # 媒体（视频/音频）语言，缺省跟随课程的默认语言


@dataclass
class LessonVersionRecord:
    """语言版本：课节在某一语言下的字幕/歌词/配音组合；语言 = 课程默认语言的那条即原始版本。"""

    id: str
    lesson_id: str
    language: str
    subtitle_file_ids: List[str] = field(default_factory=list)
    lyrics_file_ids: List[str] = field(default_factory=list)
    dub_file_ids: List[str] = field(default_factory=list)
    created_at: str = ""


def _row_get(r, key: str, default=None):
    """Get value from sqlite3.Row by key (Row has no .get method)."""
    return r[key] if key in r.keys() else default


def _row_to_chapter_record(r) -> CourseChapterRecord:
    """Build CourseChapterRecord from DB row (sort_order defaults to 0 on legacy rows)."""
    return CourseChapterRecord(
        id=r["id"],
        course_id=r["course_id"],
        parent_id=r["parent_id"],
        name=r["name"],
        created_at=r["created_at"] or "",
        sort_order=_row_get(r, "sort_order") or 0,
    )


def _row_to_lesson_version_record(r) -> LessonVersionRecord:
    """Build LessonVersionRecord from DB row (file ids stored as JSON arrays)."""
    return LessonVersionRecord(
        id=r["id"],
        lesson_id=r["lesson_id"],
        language=r["language"],
        subtitle_file_ids=_parse_file_id_list(_row_get(r, "subtitle_file_ids")),
        lyrics_file_ids=_parse_file_id_list(_row_get(r, "lyrics_file_ids")),
        dub_file_ids=_parse_file_id_list(_row_get(r, "dub_file_ids")),
        created_at=r["created_at"] or "",
    )


def _row_to_lesson_record(r) -> LessonRecord:
    """Build LessonRecord from DB row; support both legacy single-id and new JSON array columns."""
    media_ids = _parse_file_id_list(_row_get(r, "media_file_ids"))
    sub_ids = _parse_file_id_list(_row_get(r, "subtitle_file_ids"))
    lyr_ids = _parse_file_id_list(_row_get(r, "lyrics_file_ids"))
    if not media_ids and _row_get(r, "media_file_id"):
        media_ids = [r["media_file_id"]]
    if not sub_ids and _row_get(r, "subtitle_file_id"):
        sub_ids = [r["subtitle_file_id"]]
    if not lyr_ids and _row_get(r, "lyrics_file_id"):
        lyr_ids = [r["lyrics_file_id"]]
    return LessonRecord(
        id=r["id"],
        course_id=r["course_id"],
        chapter_id=r["chapter_id"],
        name=r["name"],
        introduction=r["introduction"] or "",
        media_file_id=media_ids[0] if media_ids else (_row_get(r, "media_file_id") or ""),
        subtitle_file_id=sub_ids[0] if sub_ids else _row_get(r, "subtitle_file_id"),
        lyrics_file_id=lyr_ids[0] if lyr_ids else _row_get(r, "lyrics_file_id"),
        media_file_ids=media_ids,
        subtitle_file_ids=sub_ids,
        lyrics_file_ids=lyr_ids,
        created_at=r["created_at"] or "",
        language=_row_get(r, "language"),
    )


# ============== Database Manager ==============


class DatabaseManager(AccountsMixin, PromptTemplatesMixin):
    """SQLite database manager for file metadata.

    账号/会话与提示词模板拆在 ``api.db.accounts`` / ``api.db.prompt_templates``
    两个 mixin 里，SQL 仍全部落在 db 层。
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

    def _init_db(self):
        """Initialize database tables."""
        conn = self._get_conn()
        cursor = conn.cursor()

        # Folders table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS folders (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                parent_id TEXT,
                created_at TEXT NOT NULL,
                FOREIGN KEY (parent_id) REFERENCES folders(id) ON DELETE CASCADE
            )
        """)

        # Files table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS files (
                id TEXT PRIMARY KEY,
                file_path TEXT NOT NULL,
                file_type TEXT NOT NULL,
                mime_type TEXT,
                file_size INTEGER DEFAULT 0,
                duration REAL,
                sample_rate INTEGER,
                channels INTEGER,
                is_lossless BOOLEAN,
                bitrate TEXT,
                original_filename TEXT NOT NULL,
                file_category TEXT DEFAULT 'raw',
                ref_id TEXT,
                content_hash TEXT,
                folder_id TEXT,
                created_at TEXT NOT NULL,
                metadata TEXT DEFAULT '{}',
                FOREIGN KEY (ref_id) REFERENCES files(id) ON DELETE SET NULL,
                FOREIGN KEY (folder_id) REFERENCES folders(id) ON DELETE SET NULL
            )
        """)

        # ASR history table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS asr_history (
                id TEXT PRIMARY KEY,
                file_id TEXT,
                text TEXT NOT NULL,
                language TEXT,
                model_name TEXT,
                source_type TEXT,
                created_at TEXT NOT NULL,
                metadata TEXT DEFAULT '{}',
                FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE SET NULL
            )
        """)

        # TTS voices table (builtin + cloned)
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS tts_voices (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                type TEXT NOT NULL,
                ref_audio_file_id TEXT,
                ref_text TEXT,
                created_at TEXT NOT NULL,
                FOREIGN KEY (ref_audio_file_id) REFERENCES files(id) ON DELETE SET NULL
            )
        """)
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_tts_voices_type ON tts_voices(type)")

        # TTS voice preview: preview texts and voice+text -> file mapping
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS tts_preview_texts (
                id TEXT PRIMARY KEY,
                text TEXT NOT NULL,
                sort_order INTEGER DEFAULT 0,
                created_at TEXT NOT NULL
            )
        """)
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS tts_voice_preview_files (
                voice_id TEXT NOT NULL,
                preview_text_id TEXT NOT NULL,
                file_id TEXT NOT NULL,
                PRIMARY KEY (voice_id, preview_text_id),
                FOREIGN KEY (voice_id) REFERENCES tts_voices(id) ON DELETE CASCADE,
                FOREIGN KEY (preview_text_id) REFERENCES tts_preview_texts(id) ON DELETE CASCADE,
                FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE
            )
        """)
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_tts_voice_preview_voice ON tts_voice_preview_files(voice_id)")

        # LLM providers (OpenAI-compatible)；rpm 为提供方级限流（provider + base_url）
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS llm_providers (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                base_url TEXT NOT NULL,
                api_key TEXT NOT NULL,
                api_type TEXT NOT NULL,
                models_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                rpm INTEGER NOT NULL DEFAULT 0
            )
        """)

        # Interpretation: old session-based tables (only for pre-migration DBs; migration replaces with course-based)
        cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='interpretation_items'")
        if not cursor.fetchone():
            cursor.execute("""
                CREATE TABLE IF NOT EXISTS interpretation_sessions (
                    id TEXT PRIMARY KEY,
                    media_file_id TEXT NOT NULL,
                    subtitle_file_id TEXT,
                    lyrics_file_id TEXT,
                    background_text TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (media_file_id) REFERENCES files(id) ON DELETE CASCADE,
                    FOREIGN KEY (subtitle_file_id) REFERENCES files(id) ON DELETE SET NULL,
                    FOREIGN KEY (lyrics_file_id) REFERENCES files(id) ON DELETE SET NULL
                )
            """)
            cursor.execute("""
                CREATE TABLE IF NOT EXISTS interpretation_items (
                    id TEXT PRIMARY KEY,
                    session_id TEXT NOT NULL,
                    sentence_index INTEGER NOT NULL,
                    sentence_text TEXT NOT NULL,
                    start_time REAL NOT NULL,
                    interpretation_text TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (session_id) REFERENCES interpretation_sessions(id) ON DELETE CASCADE
                )
            """)
            cursor.execute("""
                CREATE TABLE IF NOT EXISTS interpretation_qa (
                    id TEXT PRIMARY KEY,
                    session_id TEXT NOT NULL,
                    sentence_index INTEGER,
                    question TEXT NOT NULL,
                    answer TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (session_id) REFERENCES interpretation_sessions(id) ON DELETE CASCADE
                )
            """)
            cursor.execute(
                "CREATE INDEX IF NOT EXISTS idx_interpretation_items_session ON interpretation_items(session_id)"
            )
            cursor.execute("CREATE INDEX IF NOT EXISTS idx_interpretation_qa_session ON interpretation_qa(session_id)")

        # 离线任务队列：识别、合成、预览等长任务统一排队，由后台 worker 按优先级执行
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS offline_tasks (
                id TEXT PRIMARY KEY,
                type TEXT NOT NULL,
                title TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                priority INTEGER NOT NULL DEFAULT 0,
                progress REAL NOT NULL DEFAULT 0,
                message TEXT DEFAULT '',
                total INTEGER NOT NULL DEFAULT 0,
                done INTEGER NOT NULL DEFAULT 0,
                payload TEXT DEFAULT '{}',
                result TEXT,
                error TEXT,
                state TEXT DEFAULT '{}',
                cancel_requested INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                started_at TEXT,
                finished_at TEXT
            )
        """)
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_offline_tasks_status ON offline_tasks(status)")
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_offline_tasks_queue ON offline_tasks(status, priority, created_at)"
        )
        # 单行配置：工作时间段（可多段）、临时暂停截止时间
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS offline_task_settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                settings TEXT NOT NULL
            )
        """)
        cursor.execute(
            "INSERT OR IGNORE INTO offline_task_settings (id, settings) VALUES (1, '{}')"
        )

        # 全局配置（单行）：GPU 模型驻留策略等应用级开关，见 api/app_settings.py
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS app_settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                settings TEXT NOT NULL
            )
        """)
        cursor.execute(
            "INSERT OR IGNORE INTO app_settings (id, settings) VALUES (1, '{}')"
        )

        # 离线合成记录：一次「生成语音」= 一条记录 + N 个片段任务（每段一个离线任务），
        # 记录与片段状态都落库，刷新页面、重启服务后仍可继续查看与续跑。
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS tts_synthesis_records (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL DEFAULT '',
                text TEXT NOT NULL DEFAULT '',
                voice_id TEXT,
                voice_name TEXT,
                language TEXT,
                speed REAL NOT NULL DEFAULT 1.0,
                folder_id TEXT,
                parent_id TEXT,
                link_as_child INTEGER NOT NULL DEFAULT 0,
                kind TEXT NOT NULL DEFAULT 'text',
                source_file_id TEXT,
                status TEXT NOT NULL DEFAULT 'pending',
                total INTEGER NOT NULL DEFAULT 0,
                done INTEGER NOT NULL DEFAULT 0,
                progress REAL NOT NULL DEFAULT 0,
                message TEXT DEFAULT '',
                error TEXT,
                result_file_id TEXT,
                segments TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        """)
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_tts_records_status ON tts_synthesis_records(status)"
        )
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_tts_records_created ON tts_synthesis_records(created_at)"
        )

        # 记录类型（单句合成 / 字幕歌词配音）与配音源文件：老库补列，默认按单句合成处理
        self._migrate_tts_record_kind(conn)

        # 课程系统：courses（课程/一门课）、course_chapters（章节）、course_lessons（课节）
        # 含旧表改名迁移（course_sets/course_directories/courses -> 新三表，保留数据）
        self._migrate_course_schema(conn)

        # 章节支持拖拽排序：补 sort_order 列并按创建顺序回填一次
        self._migrate_course_chapter_sort_order(conn)

        # 课节的语言版本：一门课节在某一语言下的字幕/歌词/配音组合
        self._migrate_lesson_language_versions(conn)

        # 语言取值统一成语言代码（Chinese → zh），语言名只留在 TTS 边界
        self._migrate_language_codes(conn)

        # Migrate interpretation from session-based to course-based (merge items+qa, drop sessions)
        self._migrate_interpretation_to_course(conn)

        # 解读条目区分语言版本：补 language / user_id 列，老数据回填课节原语言
        self._migrate_interpretation_language(conn)

        # 账号/登录会话与可编辑的提示词模板
        self._init_accounts(conn)
        self._init_prompt_templates(conn)

        # 大模型限流口径由「按模型」改为「按 provider + base_url」：给 llm_providers 补 rpm 列
        self._migrate_llm_provider_rpm(conn)

        # Add prompt_sent column to interpretation_items (legacy; no-op if table already migrated)
        cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='interpretation_items'")
        if cursor.fetchone():
            cursor.execute("PRAGMA table_info(interpretation_items)")
            interp_columns = {row[1] for row in cursor.fetchall()}
            if "prompt_sent" in interp_columns:
                pass  # old table still has it; migration may have run or not
            # if table has course_id, we're on new schema - no prompt_sent column

        # Add instruct column for voice design (type=designed)
        cursor.execute("PRAGMA table_info(tts_voices)")
        tts_columns = {row[1] for row in cursor.fetchall()}
        if "instruct" not in tts_columns:
            cursor.execute("ALTER TABLE tts_voices ADD COLUMN instruct TEXT")
            logger.info("Added instruct column to tts_voices table")

        # Migrate old schema if needed
        self._migrate_from_old_schema(conn)

        # Add content_hash column if it doesn't exist
        cursor.execute("PRAGMA table_info(files)")
        columns = {row[1] for row in cursor.fetchall()}
        if "content_hash" not in columns:
            cursor.execute("ALTER TABLE files ADD COLUMN content_hash TEXT")
            logger.info("Added content_hash column to files table")

        # Add folder_id column if it doesn't exist
        if "folder_id" not in columns:
            cursor.execute("ALTER TABLE files ADD COLUMN folder_id TEXT")
            logger.info("Added folder_id column to files table")

        video_columns = {
            "video_width": "INTEGER",
            "video_height": "INTEGER",
            "video_codec": "TEXT",
            "frame_rate": "REAL",
            "video_bitrate": "TEXT",
            "audio_codec": "TEXT",
            "audio_bitrate": "TEXT",
        }
        for col_name, col_type in video_columns.items():
            if col_name not in columns:
                cursor.execute(f"ALTER TABLE files ADD COLUMN {col_name} {col_type}")
                logger.info("Added %s column to files table", col_name)

        if "description" not in columns:
            cursor.execute("ALTER TABLE files ADD COLUMN description TEXT")
            logger.info("Added description column to files table")

        # Create indexes (after ensuring all columns exist)
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_files_ref_id ON files(ref_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_files_file_category ON files(file_category)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_files_file_type ON files(file_type)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_files_folder_id ON files(folder_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_folders_parent_id ON folders(parent_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_asr_history_file_id ON asr_history(file_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_files_content_hash ON files(content_hash)")

        self._seed_tts_voices_if_empty(conn)

        conn.commit()
        conn.close()

    def _migrate_course_schema(self, conn: sqlite3.Connection):
        """Ensure the course schema (courses/course_chapters/course_lessons) exists, then
        migrate legacy tables if present, preserving data.

        Legacy (旧语义): course_sets=课程集, course_directories=目录, courses=课程.
        New (当前语义):   courses=课程(一门课), course_chapters=章节, course_lessons=课节.
        旧库可能缺 language / media_file_ids 等列，逐列判断后拷贝。
        """
        cursor = conn.cursor()

        def table_exists(name: str) -> bool:
            cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name=?", (name,))
            return cursor.fetchone() is not None

        def table_columns(name: str) -> set:
            cursor.execute(f"PRAGMA table_info({name})")
            return {row[1] for row in cursor.fetchall()}

        # 旧 courses 表带 course_set_id 列，新 courses 表不带——据此区分新旧，避免重复迁移
        has_legacy = (
            table_exists("course_sets")
            or table_exists("course_directories")
            or (table_exists("courses") and "course_set_id" in table_columns("courses"))
        )

        if has_legacy:
            # 1) 旧表改名为临时名，腾出新表名（SQLite 会把别处指向旧表的 FK 一并改写，
            #    所以新表必须在改名之后创建，否则外键会错指到 legacy_* 表）
            if table_exists("courses"):
                cursor.execute("ALTER TABLE courses RENAME TO legacy_lessons")
            if table_exists("course_sets"):
                cursor.execute("ALTER TABLE course_sets RENAME TO legacy_courses")
            if table_exists("course_directories"):
                cursor.execute("ALTER TABLE course_directories RENAME TO legacy_chapters")

        # 2) 创建新表（新库首次走到这里；旧库此时名字已腾出）
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS courses (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                introduction TEXT NOT NULL DEFAULT '',
                language TEXT,
                folder_id TEXT,
                created_at TEXT NOT NULL
            )
        """)
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS course_chapters (
                id TEXT PRIMARY KEY,
                course_id TEXT NOT NULL,
                parent_id TEXT,
                name TEXT NOT NULL,
                created_at TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0,
                FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE,
                FOREIGN KEY (parent_id) REFERENCES course_chapters(id) ON DELETE CASCADE
            )
        """)
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS course_lessons (
                id TEXT PRIMARY KEY,
                course_id TEXT NOT NULL,
                chapter_id TEXT NOT NULL,
                name TEXT NOT NULL,
                introduction TEXT NOT NULL DEFAULT '',
                media_file_id TEXT NOT NULL,
                subtitle_file_id TEXT,
                lyrics_file_id TEXT,
                language TEXT,
                created_at TEXT NOT NULL,
                media_file_ids TEXT,
                subtitle_file_ids TEXT,
                lyrics_file_ids TEXT,
                FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE,
                FOREIGN KEY (chapter_id) REFERENCES course_chapters(id) ON DELETE CASCADE,
                FOREIGN KEY (media_file_id) REFERENCES files(id) ON DELETE CASCADE,
                FOREIGN KEY (subtitle_file_id) REFERENCES files(id) ON DELETE SET NULL,
                FOREIGN KEY (lyrics_file_id) REFERENCES files(id) ON DELETE SET NULL
            )
        """)
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_course_chapters_course ON course_chapters(course_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_course_chapters_parent ON course_chapters(parent_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_course_lessons_course ON course_lessons(course_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_course_lessons_chapter ON course_lessons(chapter_id)")

        # 课程可绑定文件管理中的一个目录：课程下上传的视频/音频/字幕/歌词都归到该目录
        if "folder_id" not in table_columns("courses"):
            cursor.execute("ALTER TABLE courses ADD COLUMN folder_id TEXT")
            logger.info("Added folder_id column to courses table")

        if not has_legacy:
            return

        # 3) 拷贝数据（id 原样保留，外键关系不变）
        legacy_course_cols = table_columns("legacy_courses")
        for row in cursor.execute("SELECT * FROM legacy_courses").fetchall():
            lang = row["language"] if "language" in legacy_course_cols else None
            cursor.execute(
                "INSERT INTO courses (id, name, introduction, language, created_at) VALUES (?, ?, ?, ?, ?)",
                (row["id"], row["name"], row["introduction"] or "", lang, row["created_at"]),
            )
        for row in cursor.execute("SELECT * FROM legacy_chapters").fetchall():
            cursor.execute(
                "INSERT INTO course_chapters (id, course_id, parent_id, name, created_at) VALUES (?, ?, ?, ?, ?)",
                (row["id"], row["course_set_id"], row["parent_id"], row["name"], row["created_at"]),
            )
        legacy_lesson_cols = table_columns("legacy_lessons")
        for row in cursor.execute("SELECT * FROM legacy_lessons").fetchall():
            lang = row["language"] if "language" in legacy_lesson_cols else None
            media_ids = _parse_file_id_list(
                row["media_file_ids"] if "media_file_ids" in legacy_lesson_cols else None
            )
            if not media_ids and row["media_file_id"]:
                media_ids = [row["media_file_id"]]
            sub_ids = _parse_file_id_list(
                row["subtitle_file_ids"] if "subtitle_file_ids" in legacy_lesson_cols else None
            )
            if not sub_ids and row["subtitle_file_id"]:
                sub_ids = [row["subtitle_file_id"]]
            lyr_ids = _parse_file_id_list(
                row["lyrics_file_ids"] if "lyrics_file_ids" in legacy_lesson_cols else None
            )
            if not lyr_ids and row["lyrics_file_id"]:
                lyr_ids = [row["lyrics_file_id"]]
            cursor.execute(
                """INSERT INTO course_lessons (id, course_id, chapter_id, name, introduction,
                   media_file_id, subtitle_file_id, lyrics_file_id, language, created_at,
                   media_file_ids, subtitle_file_ids, lyrics_file_ids)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    row["id"],
                    row["course_set_id"],
                    row["directory_id"],
                    row["name"],
                    row["introduction"] or "",
                    row["media_file_id"],
                    row["subtitle_file_id"],
                    row["lyrics_file_id"],
                    lang,
                    row["created_at"],
                    json.dumps(media_ids),
                    json.dumps(sub_ids),
                    json.dumps(lyr_ids),
                ),
            )

        # 4) interpretation_items: course_id -> lesson_id（id 原样拷贝，外键继续有效）
        if table_exists("interpretation_items") and "course_id" in table_columns("interpretation_items"):
            cursor.execute("""
                CREATE TABLE interpretation_items_new (
                    id TEXT PRIMARY KEY,
                    lesson_id TEXT NOT NULL,
                    category TEXT NOT NULL,
                    sentence_index INTEGER,
                    sentence_text TEXT,
                    start_time REAL,
                    question TEXT NOT NULL DEFAULT '',
                    answer TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (lesson_id) REFERENCES course_lessons(id) ON DELETE CASCADE
                )
            """)
            cursor.execute("""
                INSERT INTO interpretation_items_new (id, lesson_id, category, sentence_index, sentence_text, start_time, question, answer, created_at)
                SELECT id, course_id, category, sentence_index, sentence_text, start_time, question, answer, created_at
                FROM interpretation_items WHERE course_id IS NOT NULL AND course_id != ''
            """)
            cursor.execute("DROP TABLE interpretation_items")
            cursor.execute("ALTER TABLE interpretation_items_new RENAME TO interpretation_items")
            cursor.execute(
                "CREATE INDEX IF NOT EXISTS idx_interpretation_items_lesson ON interpretation_items(lesson_id)"
            )
            logger.info("Renamed interpretation_items.course_id to lesson_id")

        # 5) 清理旧表（先子后父：legacy_lessons/legacy_chapters 的外键指向 legacy_courses，
        #    父表先删会让后续 DROP 触发外键动作时找不到目标表）
        for legacy in ("legacy_lessons", "legacy_chapters", "legacy_courses"):
            if table_exists(legacy):
                cursor.execute(f"DROP TABLE {legacy}")
        logger.info(
            "Renamed course tables: course_sets/course_directories/courses -> "
            "courses/course_chapters/course_lessons"
        )

    def _migrate_course_chapter_sort_order(self, conn: sqlite3.Connection):
        """Add sort_order to course_chapters, backfilled by creation order once.

        老库章节按名字排序，中文按码点排没有语义。升级时按 created_at 回填一次，
        之后顺序完全由界面拖拽维护。
        """
        cursor = conn.cursor()
        cursor.execute("PRAGMA table_info(course_chapters)")
        columns = {row[1] for row in cursor.fetchall()}
        if "sort_order" in columns:
            return
        cursor.execute(
            "ALTER TABLE course_chapters ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0"
        )
        rows = cursor.execute(
            """SELECT id, course_id, parent_id FROM course_chapters
               ORDER BY course_id, parent_id, created_at, id"""
        ).fetchall()
        next_order: dict = {}
        for row in rows:
            key = (row["course_id"], row["parent_id"])
            order = next_order.get(key, 0)
            cursor.execute(
                "UPDATE course_chapters SET sort_order = ? WHERE id = ?", (order, row["id"])
            )
            next_order[key] = order + 1
        logger.info("Added sort_order column to course_chapters, backfilled %d rows", len(rows))

    def _migrate_tts_record_kind(self, conn: sqlite3.Connection):
        """合成记录补 kind / source_file_id：区分单句文本合成与字幕歌词配音。

        老记录没有类型信息，一律按单句文本合成（``text``）处理，拼接方式不变。
        """
        cursor = conn.cursor()
        cursor.execute("PRAGMA table_info(tts_synthesis_records)")
        columns = {row[1] for row in cursor.fetchall()}
        if "kind" not in columns:
            cursor.execute(
                "ALTER TABLE tts_synthesis_records ADD COLUMN kind TEXT NOT NULL DEFAULT 'text'"
            )
            logger.info("Added kind column to tts_synthesis_records")
        if "source_file_id" not in columns:
            cursor.execute("ALTER TABLE tts_synthesis_records ADD COLUMN source_file_id TEXT")
            logger.info("Added source_file_id column to tts_synthesis_records")

    def _migrate_llm_provider_rpm(self, conn: sqlite3.Connection):
        """Add rpm column to llm_providers for provider-level rate limiting.

        Key is provider + base_url, so one provider shares a single quota across all its models.
        Legacy per-model "rpm" values inside models_json are no longer read (left as-is).
        """
        cursor = conn.cursor()
        cursor.execute("PRAGMA table_info(llm_providers)")
        columns = {row[1] for row in cursor.fetchall()}
        if "rpm" in columns:
            return
        cursor.execute("ALTER TABLE llm_providers ADD COLUMN rpm INTEGER NOT NULL DEFAULT 0")
        logger.info("Added rpm column to llm_providers")

    def _migrate_lesson_language_versions(self, conn: sqlite3.Connection):
        """Create lesson_language_versions and backfill existing subtitles/lyrics once.

        原始版本 = 课节语言（缺省取课程默认语言）那一行，内容取课节已关联、且未标记
        ``converted`` 的字幕/歌词；升级前已转换的文件按文件 metadata.language 归到各自版本。
        """
        cursor = conn.cursor()
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS lesson_language_versions (
                id TEXT PRIMARY KEY,
                lesson_id TEXT NOT NULL,
                language TEXT NOT NULL,
                subtitle_file_ids TEXT NOT NULL DEFAULT '[]',
                lyrics_file_ids TEXT NOT NULL DEFAULT '[]',
                dub_file_ids TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL,
                FOREIGN KEY (lesson_id) REFERENCES course_lessons(id) ON DELETE CASCADE,
                UNIQUE (lesson_id, language)
            )
        """)
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_lesson_versions_lesson ON lesson_language_versions(lesson_id)"
        )

        # 已有版本行的课节直接跳过，迁移可重复执行
        migrated = {
            row["lesson_id"]
            for row in cursor.execute(
                "SELECT DISTINCT lesson_id FROM lesson_language_versions"
            ).fetchall()
        }
        rows = cursor.execute(
            """SELECT l.id, l.language, l.subtitle_file_ids, l.lyrics_file_ids, l.created_at,
                      c.language AS course_language
               FROM course_lessons l LEFT JOIN courses c ON c.id = l.course_id"""
        ).fetchall()

        created = 0
        for row in rows:
            if row["id"] in migrated:
                continue
            original_language = row["language"] or row["course_language"]
            sub_ids = _parse_file_id_list(row["subtitle_file_ids"])
            lyr_ids = _parse_file_id_list(row["lyrics_file_ids"])
            meta = self._file_metadata_map(cursor, [*sub_ids, *lyr_ids])

            originals = {"subtitle": [], "lyrics": []}
            converted: dict = {}
            for kind, ids in (("subtitle", sub_ids), ("lyrics", lyr_ids)):
                for fid in ids:
                    file_meta = meta.get(fid) or {}
                    language = file_meta.get("language")
                    if file_meta.get("converted") and language:
                        converted.setdefault(language, {"subtitle": [], "lyrics": []})[kind].append(fid)
                    else:
                        originals[kind].append(fid)

            if original_language and (originals["subtitle"] or originals["lyrics"]):
                self._upsert_version_row(
                    cursor,
                    row["id"],
                    original_language,
                    originals["subtitle"],
                    originals["lyrics"],
                    None,
                    replace=True,
                    created_at=row["created_at"],
                )
                created += 1
            for language, files in converted.items():
                if language == original_language:
                    continue
                self._upsert_version_row(
                    cursor,
                    row["id"],
                    language,
                    files["subtitle"],
                    files["lyrics"],
                    None,
                    created_at=row["created_at"],
                )
                created += 1
        if created:
            logger.info("Backfilled %d lesson language version(s)", created)

    def _migrate_language_codes(self, conn: sqlite3.Connection):
        """Rewrite 语言字段 from names (Chinese) to codes (zh). Idempotent by nature."""
        cursor = conn.cursor()
        mapping = {lang.name: lang.code for lang in LANGUAGES}
        updated = 0
        for table in ("courses", "course_lessons", "lesson_language_versions"):
            for name, code in mapping.items():
                cursor.execute(
                    f"UPDATE {table} SET language = ? WHERE language = ?", (code, name)
                )
                updated += cursor.rowcount or 0
        if updated:
            logger.info("Migrated %d language value(s) to codes", updated)

    def _migrate_interpretation_to_course(self, conn: sqlite3.Connection):
        """Migrate interpretation from session-based to lesson-based: one interpretation_items with lesson_id, question, category, answer; drop sessions and qa table."""
        cursor = conn.cursor()
        cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='interpretation_sessions'")
        if not cursor.fetchone():
            # No old tables; ensure interpretation_items exists with new schema
            cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='interpretation_items'")
            if not cursor.fetchone():
                cursor.execute("""
                    CREATE TABLE interpretation_items (
                        id TEXT PRIMARY KEY,
                        lesson_id TEXT NOT NULL,
                        category TEXT NOT NULL,
                        sentence_index INTEGER,
                        sentence_text TEXT,
                        start_time REAL,
                        question TEXT NOT NULL DEFAULT '',
                        answer TEXT NOT NULL DEFAULT '',
                        created_at TEXT NOT NULL,
                        FOREIGN KEY (lesson_id) REFERENCES course_lessons(id) ON DELETE CASCADE
                    )
                """)
                cursor.execute(
                    "CREATE INDEX IF NOT EXISTS idx_interpretation_items_lesson ON interpretation_items(lesson_id)"
                )
            return
        cursor.execute("PRAGMA table_info(interpretation_items)")
        interp_cols = {row[1] for row in cursor.fetchall()}
        if "lesson_id" in interp_cols:
            return  # already migrated
        for col in ("lesson_id", "question", "category", "answer"):
            if col not in interp_cols:
                cursor.execute(f"ALTER TABLE interpretation_items ADD COLUMN {col} TEXT DEFAULT ''")
        # 旧库的列名不统一：有 prompt_sent/interpretation_text，也有只有 session_id 的空壳表，
        # 缺列时按空串回填，避免全新库首次启动就因引用不存在的列而失败。
        question_src = "COALESCE(prompt_sent, '')" if "prompt_sent" in interp_cols else "''"
        answer_src = "COALESCE(interpretation_text, '')" if "interpretation_text" in interp_cols else "''"
        cursor.execute(
            f"UPDATE interpretation_items SET question = {question_src}, category = 'interpretation', answer = {answer_src}"
        )
        import uuid as _uuid
        from datetime import datetime
        from datetime import timezone as _tz

        now = datetime.now(_tz.utc).isoformat()
        session_to_course: dict = {}
        cursor.execute(
            "SELECT id, media_file_id, subtitle_file_id, lyrics_file_id, background_text FROM interpretation_sessions"
        )
        sessions_rows = cursor.fetchall()
        if not sessions_rows:
            # No sessions: just recreate interpretation_items with new schema (no data)
            cursor.execute("""
                CREATE TABLE interpretation_items_new (
                    id TEXT PRIMARY KEY,
                    lesson_id TEXT NOT NULL,
                    category TEXT NOT NULL,
                    sentence_index INTEGER,
                    sentence_text TEXT,
                    start_time REAL,
                    question TEXT NOT NULL DEFAULT '',
                    answer TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (lesson_id) REFERENCES course_lessons(id) ON DELETE CASCADE
                )
            """)
            cursor.execute("DROP TABLE interpretation_items")
            cursor.execute("ALTER TABLE interpretation_items_new RENAME TO interpretation_items")
            cursor.execute(
                "CREATE INDEX IF NOT EXISTS idx_interpretation_items_lesson ON interpretation_items(lesson_id)"
            )
            cursor.execute("DROP TABLE IF EXISTS interpretation_qa")
            cursor.execute("DROP TABLE IF EXISTS interpretation_sessions")
            logger.info("Migrated interpretation to lesson-based schema (no sessions)")
            return
        cs_id = str(_uuid.uuid4())
        cursor.execute(
            "INSERT INTO courses (id, name, introduction, language, created_at) VALUES (?, ?, ?, ?, ?)",
            (cs_id, "导入课程", "", None, now),
        )
        dir_id = str(_uuid.uuid4())
        cursor.execute(
            "INSERT INTO course_chapters (id, course_id, parent_id, name, created_at) VALUES (?, ?, NULL, ?, ?)",
            (dir_id, cs_id, "默认章节", now),
        )
        for row in sessions_rows:
            sid, media_id, sub_id, lyr_id, bg = (
                row["id"],
                row["media_file_id"],
                row["subtitle_file_id"],
                row["lyrics_file_id"],
                row["background_text"] or "",
            )
            cid = str(_uid.uuid4())
            cursor.execute(
                """INSERT INTO course_lessons (id, course_id, chapter_id, name, introduction,
                   media_file_id, subtitle_file_id, lyrics_file_id, language, created_at,
                   media_file_ids, subtitle_file_ids, lyrics_file_ids)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    cid,
                    cs_id,
                    dir_id,
                    "导入课节",
                    bg,
                    media_id,
                    sub_id,
                    lyr_id,
                    None,
                    now,
                    json.dumps([media_id] if media_id else []),
                    json.dumps([sub_id] if sub_id else []),
                    json.dumps([lyr_id] if lyr_id else []),
                ),
            )
            session_to_course[sid] = cid
        for sid, cid in session_to_course.items():
            cursor.execute(
                "UPDATE interpretation_items SET lesson_id = ?, question = COALESCE(prompt_sent, ''), category = 'interpretation', answer = COALESCE(interpretation_text, '') WHERE session_id = ?",
                (cid, sid),
            )
        cursor.execute("SELECT id, session_id, sentence_index, question, answer, created_at FROM interpretation_qa")
        for row in cursor.fetchall():
            qid, sess_id, sent_idx, q, a, created = (
                row["id"],
                row["session_id"],
                row["sentence_index"],
                row["question"],
                row["answer"],
                row["created_at"] or now,
            )
            cid = session_to_course.get(sess_id)
            if not cid:
                continue
            new_id = str(_uuid.uuid4())
            cursor.execute(
                """INSERT INTO interpretation_items (id, session_id, sentence_index, sentence_text, start_time, interpretation_text, prompt_sent, created_at, lesson_id, question, category, answer)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (new_id, sess_id, sent_idx, "", 0.0, "", "", created, cid, q or "", "qa", a or ""),
            )
        cursor.execute("""
            CREATE TABLE interpretation_items_new (
                id TEXT PRIMARY KEY,
                lesson_id TEXT NOT NULL,
                category TEXT NOT NULL,
                sentence_index INTEGER,
                sentence_text TEXT,
                start_time REAL,
                question TEXT NOT NULL DEFAULT '',
                answer TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                FOREIGN KEY (lesson_id) REFERENCES course_lessons(id) ON DELETE CASCADE
            )
        """)
        cursor.execute("""
            INSERT INTO interpretation_items_new (id, lesson_id, category, sentence_index, sentence_text, start_time, question, answer, created_at)
            SELECT id, lesson_id, category, sentence_index, sentence_text, start_time, question, answer, created_at
            FROM interpretation_items WHERE lesson_id IS NOT NULL AND lesson_id != ''
        """)
        cursor.execute("DROP TABLE interpretation_items")
        cursor.execute("ALTER TABLE interpretation_items_new RENAME TO interpretation_items")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_interpretation_items_lesson ON interpretation_items(lesson_id)")
        cursor.execute("DROP TABLE IF EXISTS interpretation_qa")
        cursor.execute("DROP TABLE IF EXISTS interpretation_sessions")
        logger.info("Migrated interpretation to lesson-based schema")

    def _migrate_interpretation_language(self, conn: sqlite3.Connection):
        """给 interpretation_items 补 language / user_id 列，老数据回填课节原语言。"""
        cursor = conn.cursor()
        cursor.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='interpretation_items'"
        )
        if not cursor.fetchone():
            return
        cursor.execute("PRAGMA table_info(interpretation_items)")
        columns = {row[1] for row in cursor.fetchall()}
        if "language" not in columns:
            cursor.execute(
                "ALTER TABLE interpretation_items ADD COLUMN language TEXT NOT NULL DEFAULT ''"
            )
            logger.info("Added language column to interpretation_items")
        if "user_id" not in columns:
            cursor.execute("ALTER TABLE interpretation_items ADD COLUMN user_id TEXT")
            logger.info("Added user_id column to interpretation_items")
        # 老条目没有语言信息：按所属课节的语言回填，保证切换语言版本后不会串味
        cursor.execute(
            """UPDATE interpretation_items SET language = COALESCE(
                   (SELECT language FROM course_lessons WHERE id = interpretation_items.lesson_id), ''
               )
               WHERE language IS NULL OR language = ''"""
        )

    def _migrate_from_old_schema(self, conn: sqlite3.Connection):
        """Migrate from old schema with records table."""
        cursor = conn.cursor()

        # Check if records table exists
        cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='records'")
        if cursor.fetchone():
            logger.info("Migrating from old schema (removing records table)...")

            # Drop records table (files will be kept, record_id column will be ignored)
            cursor.execute("DROP TABLE IF EXISTS records")
            logger.info("Dropped records table")

        # Check if file_contents table exists (very old schema)
        cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='file_contents'")
        if cursor.fetchone():
            logger.info("Dropping old file_contents table...")
            cursor.execute("DROP TABLE IF EXISTS file_contents")

        # Remove record_id column from asr_history if it exists
        cursor.execute("PRAGMA table_info(asr_history)")
        columns = {row[1] for row in cursor.fetchall()}
        if "record_id" in columns:
            # SQLite doesn't support DROP COLUMN directly, need to recreate table
            cursor.execute("""
                CREATE TABLE asr_history_new (
                    id TEXT PRIMARY KEY,
                    file_id TEXT,
                    text TEXT NOT NULL,
                    language TEXT,
                    model_name TEXT,
                    source_type TEXT,
                    created_at TEXT NOT NULL,
                    metadata TEXT DEFAULT '{}',
                    FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE SET NULL
                )
            """)
            cursor.execute("""
                INSERT INTO asr_history_new (id, file_id, text, language, model_name, source_type, created_at, metadata)
                SELECT id, file_id, text, language, model_name, source_type, created_at, metadata
                FROM asr_history
            """)
            cursor.execute("DROP TABLE asr_history")
            cursor.execute("ALTER TABLE asr_history_new RENAME TO asr_history")
            cursor.execute("CREATE INDEX IF NOT EXISTS idx_asr_history_file_id ON asr_history(file_id)")
            logger.info("Removed record_id from asr_history table")

    def _seed_tts_voices_if_empty(self, conn: sqlite3.Connection):
        """Seed 9 built-in TTS voices (CustomVoice) if tts_voices table is empty."""
        cursor = conn.cursor()
        cursor.execute("SELECT COUNT(*) FROM tts_voices")
        if cursor.fetchone()[0] > 0:
            return
        builtin_voices = [
            ("Vivian", "薇薇安 - 明亮清晰，适合快语速"),
            ("Serena", "Serena - 温暖柔和，适合旁白/知识类"),
            ("Uncle_Fu", "福叔 - 低沉稳重，适合正式叙述"),
            ("Dylan", "Dylan - 北京话，口语感"),
            ("Eric", "Eric - 成都话，轻松对话"),
            ("Ryan", "Ryan - 英文男声，有节奏感"),
            ("Aiden", "Aiden - 美式男声，阳光清晰"),
            ("Ono_Anna", "Ono Anna - 日文，轻快礼貌"),
            ("Sohee", "Sohee - 韩文，温暖细腻"),
        ]
        now = datetime.now().isoformat()
        for voice_id, name in builtin_voices:
            cursor.execute(
                """
                INSERT INTO tts_voices (id, name, type, ref_audio_file_id, ref_text, created_at)
                VALUES (?, ?, 'builtin', NULL, NULL, ?)
                """,
                (voice_id, name, now),
            )

    def delete_child_files(self, parent_file_id: str) -> Tuple[int, int]:
        """Delete all child files of a parent file and their ASR history.

        Returns:
            Tuple of (deleted_files_count, deleted_history_count)
        """
        children = self.get_child_files(parent_file_id)
        deleted_files = 0
        deleted_history = 0

        conn = self._get_conn()
        cursor = conn.cursor()

        for child in children:
            # Delete ASR history for this file
            cursor.execute("DELETE FROM asr_history WHERE file_id = ?", (child.id,))
            deleted_history += cursor.rowcount

            # Delete physical file (use full path)
            file_path = self.get_full_file_path(child.file_path)
            if file_path.exists():
                file_path.unlink()

            # Delete file reference
            cursor.execute("DELETE FROM files WHERE id = ?", (child.id,))
            deleted_files += 1

        conn.commit()
        conn.close()

        return deleted_files, deleted_history

    # ============== File Operations ==============

    @staticmethod
    def get_full_file_path(relative_path: str) -> Path:
        """Get full absolute path from relative path stored in database.

        Args:
            relative_path: Relative path stored in database (e.g., "379dd345.wav")

        Returns:
            Absolute Path object
        """
        # If it's already an absolute path (legacy data), return it directly
        if os.path.isabs(relative_path):
            return Path(relative_path)
        # Otherwise, join with FILES_DIR
        return FILES_DIR / relative_path

    def _row_to_file(self, row: sqlite3.Row) -> FileRecord:
        """Convert database row to FileRecord."""
        # Convert SQLite BOOLEAN (0/1) to Python bool
        is_lossless_raw = row["is_lossless"]
        if is_lossless_raw is not None:
            is_lossless = bool(is_lossless_raw)
        else:
            is_lossless = None

        # Get stored file path (could be relative or absolute for legacy data)
        stored_file_path = row["file_path"]

        # Get full path for filename extraction
        full_path = self.get_full_file_path(stored_file_path)
        ext = full_path.suffix

        return FileRecord(
            id=row["id"],
            filename=full_path.name,
            original_filename=row["original_filename"],
            file_path=stored_file_path,  # Keep the stored path (relative)
            file_type=row["file_type"],
            mime_type=row["mime_type"],
            file_size=row["file_size"],
            file_category=row["file_category"] if "file_category" in row.keys() else "raw",
            ref_id=row["ref_id"] if "ref_id" in row.keys() else None,
            content_hash=row["content_hash"] if "content_hash" in row.keys() else None,
            folder_id=row["folder_id"] if "folder_id" in row.keys() else None,
            duration=row["duration"],
            sample_rate=row["sample_rate"],
            channels=row["channels"],
            is_lossless=is_lossless,
            bitrate=row["bitrate"],
            created_at=row["created_at"],
            metadata=json.loads(row["metadata"]) if row["metadata"] else {},
            video_width=row["video_width"] if "video_width" in row.keys() else None,
            video_height=row["video_height"] if "video_height" in row.keys() else None,
            video_codec=row["video_codec"] if "video_codec" in row.keys() else None,
            frame_rate=row["frame_rate"] if "frame_rate" in row.keys() else None,
            video_bitrate=row["video_bitrate"] if "video_bitrate" in row.keys() else None,
            audio_codec=row["audio_codec"] if "audio_codec" in row.keys() else None,
            audio_bitrate=row["audio_bitrate"] if "audio_bitrate" in row.keys() else None,
            description=row["description"] if "description" in row.keys() else None,
        )

    def add_file(
        self,
        source_path: str,
        original_filename: Optional[str] = None,
        file_type: Optional[str] = None,
        file_category: str = "raw",
        ref_id: Optional[str] = None,
        content_hash: Optional[str] = None,
        folder_id: Optional[str] = None,
        metadata: Optional[dict] = None,
        description: Optional[str] = None,
    ) -> FileRecord:
        """Add a file to the system.

        Args:
            source_path: Path to source file
            original_filename: Original filename (default: source filename)
            file_type: File type (default: auto-detect)
            file_category: File category - 'raw', 'child', 'convert' (default: 'raw')
            ref_id: Reference to original file ID (default: None)
            content_hash: SHA1 hash of file content (default: auto-calculate)
            folder_id: Reference to folder ID (default: None)
            metadata: Optional metadata dict (e.g. {"tts_voice_id": "..."}) (default: {})
        """
        src_path = Path(source_path)
        if not src_path.exists():
            raise FileNotFoundError(f"File not found: {src_path}")

        original_filename = original_filename or src_path.name
        file_id = str(uuid.uuid4())[:8]
        ext = src_path.suffix.lower()

        # Determine file type and mime type
        audio_exts = {".wav", ".mp3", ".flac", ".ogg", ".m4a", ".aac", ".wma"}
        video_exts = {".mp4", ".avi", ".mkv", ".mov", ".webm", ".flv", ".wmv"}
        if file_type is None:
            if ext in audio_exts:
                file_type = "audio"
            elif ext in video_exts:
                file_type = "video"
            elif ext == ".txt":
                file_type = "text"
            else:
                file_type = "other"

        mime_types = {
            ".wav": "audio/wav",
            ".mp3": "audio/mpeg",
            ".flac": "audio/flac",
            ".ogg": "audio/ogg",
            ".m4a": "audio/mp4",
            ".aac": "audio/aac",
            ".wma": "audio/x-ms-wma",
            ".txt": "text/plain",
            ".mp4": "video/mp4",
            ".avi": "video/x-msvideo",
            ".mkv": "video/x-matroska",
            ".mov": "video/quicktime",
            ".webm": "video/webm",
            ".flv": "video/x-flv",
            ".wmv": "video/x-ms-wmv",
        }
        mime_type = mime_types.get(ext, "application/octet-stream")

        now = datetime.now().isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()

        # Copy file to storage
        filename = f"{file_id}{ext}"
        dest_path = FILES_DIR / filename
        shutil.copy2(src_path, dest_path)
        file_size = dest_path.stat().st_size
        # Store relative path instead of absolute path
        file_path = filename

        # Calculate content hash if not provided
        if content_hash is None:
            content_hash = calculate_file_sha1(dest_path)

        # Get media metadata if applicable (for both audio and video files)
        duration = None
        sample_rate = None
        channels = None
        is_lossless = None
        bitrate = None
        video_width = None
        video_height = None
        video_codec = None
        frame_rate = None
        video_bitrate = None
        audio_codec = None
        audio_bitrate = None

        if file_type in ("audio", "video"):
            media_info = get_media_metadata(str(dest_path))
            duration = media_info.get("duration")
            sample_rate = media_info.get("sample_rate")
            channels = media_info.get("channels")
            video_width = media_info.get("video_width")
            video_height = media_info.get("video_height")
            video_codec = media_info.get("video_codec")
            frame_rate = media_info.get("frame_rate")
            video_bitrate = media_info.get("video_bitrate")
            audio_codec = media_info.get("audio_codec")
            audio_bitrate = media_info.get("audio_bitrate")

            # Only check lossless for pure audio files
            if file_type == "audio":
                is_lossless = is_lossless_audio(str(dest_path))
                bitrate = audio_bitrate or get_audio_bitrate(str(dest_path))

        # Insert into files table
        cursor.execute(
            """
            INSERT INTO files (id, file_path, file_type, mime_type, file_size,
                              duration, sample_rate, channels, is_lossless, bitrate,
                              original_filename, file_category, ref_id, content_hash, folder_id, created_at, metadata,
                              video_width, video_height, video_codec, frame_rate, video_bitrate, audio_codec, audio_bitrate, description)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                file_id,
                file_path,
                file_type,
                mime_type,
                file_size,
                duration,
                sample_rate,
                channels,
                is_lossless,
                bitrate,
                original_filename,
                file_category,
                ref_id,
                content_hash,
                folder_id,
                now,
                json.dumps(metadata or {}),
                video_width,
                video_height,
                video_codec,
                frame_rate,
                video_bitrate,
                audio_codec,
                audio_bitrate,
                description or None,
            ),
        )

        conn.commit()
        conn.close()

        return FileRecord(
            id=file_id,
            filename=filename,
            original_filename=original_filename,
            file_path=file_path,
            file_type=file_type,
            mime_type=mime_type,
            file_size=file_size,
            file_category=file_category,
            ref_id=ref_id,
            folder_id=folder_id,
            duration=duration,
            sample_rate=sample_rate,
            channels=channels,
            is_lossless=is_lossless,
            bitrate=bitrate,
            created_at=now,
            video_width=video_width,
            video_height=video_height,
            video_codec=video_codec,
            frame_rate=frame_rate,
            video_bitrate=video_bitrate,
            audio_codec=audio_codec,
            audio_bitrate=audio_bitrate,
            description=description,
        )

    def update_file_description(self, file_id: str, description: Optional[str]) -> bool:
        """Update the description of a file. Returns True if the file existed and was updated."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("UPDATE files SET description = ? WHERE id = ?", (description or None, file_id))
        updated = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return updated

    def get_file(self, file_id: str) -> Optional[FileRecord]:
        """Get a file by ID."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT * FROM files WHERE id = ?
            """,
            (file_id,),
        )
        row = cursor.fetchone()
        conn.close()

        if row:
            return self._row_to_file(row)
        return None

    def get_file_by_id(self, file_id: str) -> Optional[FileRecord]:
        """Get a file by ID (alias for get_file)."""
        return self.get_file(file_id)

    def get_file_by_content_hash(self, content_hash: str) -> Optional[FileRecord]:
        """Get a file by content hash.

        Args:
            content_hash: SHA1 hash of file content

        Returns:
            FileRecord if found, None otherwise
        """
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT * FROM files WHERE content_hash = ? LIMIT 1
            """,
            (content_hash,),
        )
        row = cursor.fetchone()
        conn.close()

        if row:
            return self._row_to_file(row)
        return None

    def delete_file(self, file_id: str, delete_children: bool = True) -> Tuple[int, int, int]:
        """Delete a file reference and optionally its children.

        Args:
            file_id: ID of the file reference to delete
            delete_children: Whether to delete child files (default True)

        Returns:
            Tuple of (deleted_files_count, deleted_asr_history_count, deleted_children_count)
        """
        file = self.get_file(file_id)
        if not file:
            return (0, 0, 0)

        conn = self._get_conn()
        cursor = conn.cursor()

        deleted_files = 0
        deleted_history = 0
        deleted_children = 0

        # Delete child files first if this is a parent file
        if delete_children:
            children = self.get_child_files(file_id)
            for child in children:
                # Delete ASR history for child file
                cursor.execute("DELETE FROM asr_history WHERE file_id = ?", (child.id,))
                deleted_history += cursor.rowcount

                # Delete physical file (use full path)
                child_path = self.get_full_file_path(child.file_path)
                if child_path.exists():
                    child_path.unlink()

                # Delete file reference
                cursor.execute("DELETE FROM files WHERE id = ?", (child.id,))
                deleted_children += 1

        # Delete ASR history for this file
        cursor.execute("DELETE FROM asr_history WHERE file_id = ?", (file_id,))
        deleted_history += cursor.rowcount

        # Delete physical file (use full path)
        file_path = self.get_full_file_path(file.file_path)
        if file_path.exists():
            file_path.unlink()

        # Delete file reference
        cursor.execute("DELETE FROM files WHERE id = ?", (file_id,))
        deleted_files = 1

        conn.commit()
        conn.close()

        return (deleted_files, deleted_history, deleted_children)

    def list_audio_files(self, limit: int = 100, offset: int = 0) -> List[FileRecord]:
        """List audio files with pagination."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT * FROM files WHERE file_type = 'audio'
            ORDER BY created_at DESC LIMIT ? OFFSET ?
            """,
            (limit, offset),
        )
        files = [self._row_to_file(row) for row in cursor.fetchall()]
        conn.close()
        return files

    def count_audio_files(self) -> int:
        """Count total audio files."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("SELECT COUNT(*) FROM files WHERE file_type = 'audio'")
        count = cursor.fetchone()[0]
        conn.close()
        return count

    def list_parent_files(
        self,
        limit: int = 100,
        offset: int = 0,
        folder_id: Optional[str] = None,
        search: Optional[str] = None,
        search_id: Optional[str] = None,
        file_type: Optional[str] = None,
        file_category: Optional[str] = None,
        media_type: Optional[str] = None,
        sort_by: Optional[str] = None,
        sort_order: str = "desc",
    ) -> List[FileRecord]:
        """List parent/original media files with pagination.

        This returns only files that are not children of other files.
        Includes both audio and video files.

        Args:
            limit: Maximum number of files to return
            offset: Offset for pagination
            folder_id: Filter by folder ID (None for root files without folder)
            search: Filter by original_filename (LIKE %search%)
            search_id: Filter by file id (LIKE %search_id%)
            file_type: Filter by file_type: audio, video, lyrics, subtitles
            file_category: Filter by file_category: raw, extract, convert
            media_type: 'audio' or 'video' to only list mergeable media; excludes .srt/.lrc
            sort_by: Sort field (created_at, original_filename, file_size, duration, file_type)
            sort_order: Sort order (asc or desc)
        """
        conn = self._get_conn()
        cursor = conn.cursor()

        base = "f.file_category != 'child' AND f.file_category != 'tts_preview'"
        if folder_id is not None:
            base += " AND f.folder_id = ?"
        else:
            base += " AND f.folder_id IS NULL"

        if search_id and search_id.strip():
            base += " AND f.id LIKE ?"
        if search and search.strip():
            base += " AND f.original_filename LIKE ?"
        if file_type in ("audio", "video", "lyrics", "subtitles"):
            base += " AND f.file_type = ?"
        elif media_type in ("audio", "video"):
            base += " AND f.file_type = ? AND LOWER(f.original_filename) NOT LIKE '%.srt' AND LOWER(f.original_filename) NOT LIKE '%.lrc'"
        if file_category in ("raw", "extract", "convert"):
            base += " AND f.file_category = ?"

        params: list = []
        if folder_id is not None:
            params.append(folder_id)
        if search_id and search_id.strip():
            params.append(f"%{search_id.strip()}%")
        if search and search.strip():
            params.append(f"%{search.strip()}%")
        if file_type in ("audio", "video", "lyrics", "subtitles"):
            params.append(file_type)
        elif media_type in ("audio", "video"):
            params.append(media_type)
        if file_category in ("raw", "extract", "convert"):
            params.append(file_category)
        params.extend([limit, offset])

        # Validate sort field to prevent SQL injection
        valid_sort_fields = {
            "created_at": "f.created_at",
            "original_filename": "f.original_filename",
            "file_size": "f.file_size",
            "duration": "f.duration",
            "file_type": "f.file_type",
            "id": "f.id",
        }
        sort_column = valid_sort_fields.get(sort_by, "f.created_at")
        sort_direction = "ASC" if sort_order.lower() == "asc" else "DESC"

        sql = f"""
            SELECT f.*,
                   (SELECT COUNT(*) FROM files child WHERE child.ref_id = f.id) as children_count
            FROM files f
            WHERE {base}
            ORDER BY {sort_column} {sort_direction}
            LIMIT ? OFFSET ?
        """
        cursor.execute(sql, params)
        files = []
        for row in cursor.fetchall():
            file_record = self._row_to_file(row)
            file_record.children_count = row["children_count"] if "children_count" in row.keys() else 0
            files.append(file_record)
        conn.close()
        return files

    def count_parent_files(
        self,
        folder_id: Optional[str] = None,
        search: Optional[str] = None,
        search_id: Optional[str] = None,
        file_type: Optional[str] = None,
        file_category: Optional[str] = None,
        media_type: Optional[str] = None,
    ) -> int:
        """Count parent/original media files.

        Args:
            folder_id: Filter by folder ID (None for root files without folder)
            search: Filter by original_filename (LIKE %search%)
            search_id: Filter by file id (LIKE %search_id%)
            file_type: Filter by file_type: audio, video, lyrics, subtitles
            file_category: Filter by file_category: raw, extract, convert
            media_type: 'audio' or 'video' to only count mergeable media; excludes .srt/.lrc
        """
        conn = self._get_conn()
        cursor = conn.cursor()

        base = "file_category != 'child' AND file_category != 'tts_preview'"
        if folder_id is not None:
            base += " AND folder_id = ?"
        else:
            base += " AND folder_id IS NULL"
        if search_id and search_id.strip():
            base += " AND id LIKE ?"
        if search and search.strip():
            base += " AND original_filename LIKE ?"
        if file_type in ("audio", "video", "lyrics", "subtitles"):
            base += " AND file_type = ?"
        elif media_type in ("audio", "video"):
            base += " AND file_type = ? AND LOWER(original_filename) NOT LIKE '%.srt' AND LOWER(original_filename) NOT LIKE '%.lrc'"
        if file_category in ("raw", "extract", "convert"):
            base += " AND file_category = ?"

        params: list = []
        if folder_id is not None:
            params.append(folder_id)
        if search_id and search_id.strip():
            params.append(f"%{search_id.strip()}%")
        if search and search.strip():
            params.append(f"%{search.strip()}%")
        if file_type in ("audio", "video", "lyrics", "subtitles"):
            params.append(file_type)
        elif media_type in ("audio", "video"):
            params.append(media_type)
        if file_category in ("raw", "extract", "convert"):
            params.append(file_category)

        cursor.execute(f"SELECT COUNT(*) FROM files WHERE {base}", params)
        count = cursor.fetchone()[0]
        conn.close()
        return count

    def list_all_parent_files(
        self,
        limit: int = 100,
        offset: int = 0,
        search: Optional[str] = None,
        media_type: Optional[str] = None,
    ) -> List[FileRecord]:
        """List all parent/original media files across all folders.

        This returns only files that are not children of other files.
        Includes both audio and video files from ALL folders.

        Args:
            limit: Maximum number of files to return
            offset: Offset for pagination
            search: Filter by original_filename (LIKE %search%)
            media_type: 'audio' or 'video' to only list mergeable media; excludes .srt/.lrc
        """
        conn = self._get_conn()
        cursor = conn.cursor()

        base = "f.file_category != 'child' AND f.file_category != 'tts_preview'"
        if search and search.strip():
            base += " AND f.original_filename LIKE ?"
        if media_type in ("audio", "video"):
            base += " AND f.file_type = ? AND LOWER(f.original_filename) NOT LIKE '%.srt' AND LOWER(f.original_filename) NOT LIKE '%.lrc'"

        params: list = []
        if search and search.strip():
            params.append(f"%{search.strip()}%")
        if media_type in ("audio", "video"):
            params.append(media_type)
        params.extend([limit, offset])

        sql = f"""
            SELECT f.*,
                   (SELECT COUNT(*) FROM files child WHERE child.ref_id = f.id) as children_count
            FROM files f
            WHERE {base}
            ORDER BY f.created_at DESC
            LIMIT ? OFFSET ?
        """
        cursor.execute(sql, params)
        files = []
        for row in cursor.fetchall():
            file_record = self._row_to_file(row)
            file_record.children_count = row["children_count"] if "children_count" in row.keys() else 0
            files.append(file_record)
        conn.close()
        return files

    def count_all_parent_files(
        self,
        search: Optional[str] = None,
        media_type: Optional[str] = None,
    ) -> int:
        """Count all parent/original media files across all folders.

        Args:
            search: Filter by original_filename (LIKE %search%)
            media_type: 'audio' or 'video' to only count mergeable media; excludes .srt/.lrc
        """
        conn = self._get_conn()
        cursor = conn.cursor()

        base = "file_category != 'child' AND file_category != 'tts_preview'"
        if search and search.strip():
            base += " AND original_filename LIKE ?"
        if media_type in ("audio", "video"):
            base += " AND file_type = ? AND LOWER(original_filename) NOT LIKE '%.srt' AND LOWER(original_filename) NOT LIKE '%.lrc'"

        params: list = []
        if search and search.strip():
            params.append(f"%{search.strip()}%")
        if media_type in ("audio", "video"):
            params.append(media_type)

        cursor.execute(f"SELECT COUNT(*) FROM files WHERE {base}", params)
        count = cursor.fetchone()[0]
        conn.close()
        return count

    # ============== Folder Operations ==============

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

    # ============== File Relationship Operations ==============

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

    # ============== TTS Synthesis Records ==============

    @staticmethod
    def _tts_record_row_to_dict(row) -> dict:
        try:
            segments = json.loads(row["segments"] or "[]")
        except (TypeError, json.JSONDecodeError):
            segments = []
        if not isinstance(segments, list):
            segments = []
        return {
            "id": row["id"],
            "title": row["title"] or "",
            "text": row["text"] or "",
            "voice_id": row["voice_id"],
            "voice_name": row["voice_name"],
            "language": row["language"],
            "speed": float(row["speed"] or 1.0),
            "folder_id": row["folder_id"],
            "parent_id": row["parent_id"],
            "link_as_child": bool(row["link_as_child"]),
            "kind": row["kind"] or "text",
            "source_file_id": row["source_file_id"],
            "status": row["status"],
            "total": int(row["total"] or 0),
            "done": int(row["done"] or 0),
            "progress": float(row["progress"] or 0),
            "message": row["message"] or "",
            "error": row["error"],
            "result_file_id": row["result_file_id"],
            "segments": segments,
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def add_tts_synthesis_record(
        self,
        text: str,
        segments: List[dict],
        title: str = "",
        voice_id: Optional[str] = None,
        voice_name: Optional[str] = None,
        language: Optional[str] = None,
        speed: float = 1.0,
        folder_id: Optional[str] = None,
        parent_id: Optional[str] = None,
        link_as_child: bool = False,
        kind: str = "text",
        source_file_id: Optional[str] = None,
    ) -> dict:
        """Create a synthesis record; segments hold the per-chunk text and task ids."""
        record_id = uuid.uuid4().hex[:12]
        now = datetime.now().isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """INSERT INTO tts_synthesis_records
               (id, title, text, voice_id, voice_name, language, speed, folder_id,
                parent_id, link_as_child, kind, source_file_id, status, total, done,
                progress, message, result_file_id, segments, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, 0, 0, ?, NULL, ?, ?, ?)""",
            (
                record_id,
                title or "",
                text,
                voice_id,
                voice_name,
                language,
                float(speed or 1.0),
                folder_id,
                parent_id,
                1 if link_as_child else 0,
                kind or "text",
                source_file_id,
                len(segments),
                "等待提交合成任务",
                json.dumps(segments or [], ensure_ascii=False),
                now,
                now,
            ),
        )
        cursor.execute("SELECT * FROM tts_synthesis_records WHERE id = ?", (record_id,))
        row = cursor.fetchone()
        conn.commit()
        conn.close()
        return self._tts_record_row_to_dict(row)

    def get_tts_synthesis_record(self, record_id: str) -> Optional[dict]:
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM tts_synthesis_records WHERE id = ?", (record_id,))
        row = cursor.fetchone()
        conn.close()
        return self._tts_record_row_to_dict(row) if row else None

    @staticmethod
    def _tts_record_where(status: Optional[str] = None, search: Optional[str] = None):
        conditions: List[str] = []
        params: list = []
        if status:
            conditions.append("status = ?")
            params.append(status)
        if search and search.strip():
            keyword = f"%{search.strip()}%"
            conditions.append("(title LIKE ? OR text LIKE ? OR id LIKE ?)")
            params.extend([keyword, keyword, keyword])
        where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
        return where, params

    def list_tts_synthesis_records(
        self,
        status: Optional[str] = None,
        search: Optional[str] = None,
        limit: Optional[int] = None,
        offset: Optional[int] = None,
    ) -> List[dict]:
        where, params = self._tts_record_where(status, search)
        sql = f"SELECT * FROM tts_synthesis_records {where} ORDER BY created_at DESC, id DESC"
        if limit is not None:
            sql += " LIMIT ? OFFSET ?"
            params = [*params, limit, offset or 0]
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(sql, params)
        rows = cursor.fetchall()
        conn.close()
        return [self._tts_record_row_to_dict(r) for r in rows]

    def count_tts_synthesis_records(
        self, status: Optional[str] = None, search: Optional[str] = None
    ) -> int:
        where, params = self._tts_record_where(status, search)
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(f"SELECT COUNT(*) FROM tts_synthesis_records {where}", params)
        count = cursor.fetchone()[0]
        conn.close()
        return int(count or 0)

    def update_tts_synthesis_record(self, record_id: str, **fields) -> Optional[dict]:
        """Update record columns; ``segments`` accepts a list and is stored as JSON."""
        allowed = {
            "title",
            "text",
            "voice_id",
            "voice_name",
            "language",
            "speed",
            "folder_id",
            "parent_id",
            "link_as_child",
            "status",
            "total",
            "done",
            "progress",
            "message",
            "error",
            "result_file_id",
            "segments",
        }
        updates: List[str] = []
        params: list = []
        for key, value in fields.items():
            if key not in allowed:
                continue
            if key == "segments":
                value = json.dumps(value or [], ensure_ascii=False)
            elif key == "link_as_child":
                value = 1 if value else 0
            updates.append(f"{key} = ?")
            params.append(value)
        if not updates:
            return self.get_tts_synthesis_record(record_id)
        updates.append("updated_at = ?")
        params.append(datetime.now().isoformat())
        params.append(record_id)
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(f"UPDATE tts_synthesis_records SET {', '.join(updates)} WHERE id = ?", params)
        conn.commit()
        conn.close()
        return self.get_tts_synthesis_record(record_id)

    def delete_tts_synthesis_record(self, record_id: str) -> bool:
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("DELETE FROM tts_synthesis_records WHERE id = ?", (record_id,))
        deleted = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return deleted

    # ============== ASR History Operations ==============

    def add_asr_history(
        self,
        file_id: str,
        text: str,
        language: str = None,
        model_name: str = None,
        source_type: str = None,
        metadata: dict = None,
    ) -> str:
        """Add ASR recognition history."""
        history_id = str(uuid.uuid4())[:8]
        now = datetime.now().isoformat()

        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO asr_history (id, file_id, text, language,
                                    model_name, source_type, created_at, metadata)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                history_id,
                file_id,
                text,
                language,
                model_name,
                source_type,
                now,
                json.dumps(metadata or {}),
            ),
        )
        conn.commit()
        conn.close()

        return history_id

    def get_asr_history(self, history_id: str) -> Optional[dict]:
        """Get ASR history by ID."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT h.*, f.file_path, f.original_filename
            FROM asr_history h
            LEFT JOIN files f ON h.file_id = f.id
            WHERE h.id = ?
            """,
            (history_id,),
        )
        row = cursor.fetchone()
        conn.close()

        if row:
            return dict(row)
        return None

    def list_asr_history(self, limit: int = 100, offset: int = 0, filters=None) -> List[dict]:
        """List ASR history with optional filters."""
        conn = self._get_conn()
        cursor = conn.cursor()

        where_clauses = []
        params = []

        if filters:
            start_date = getattr(filters, "start_date", None) or (
                filters.get("start_date") if isinstance(filters, dict) else None
            )
            end_date = getattr(filters, "end_date", None) or (
                filters.get("end_date") if isinstance(filters, dict) else None
            )
            search_text = getattr(filters, "search_text", None) or (
                filters.get("search_text") if isinstance(filters, dict) else None
            )

            if start_date:
                where_clauses.append("h.created_at >= ?")
                params.append(start_date)

            if end_date:
                where_clauses.append("h.created_at <= ?")
                params.append(end_date)

            if search_text:
                search_pattern = f"%{search_text}%"
                where_clauses.append("(f.original_filename LIKE ? OR h.text LIKE ?)")
                params.extend([search_pattern, search_pattern])

        where_clause = " AND ".join(where_clauses) if where_clauses else "1=1"

        query = f"""
            SELECT h.*, f.file_path, f.original_filename
            FROM asr_history h
            LEFT JOIN files f ON h.file_id = f.id
            WHERE {where_clause}
            ORDER BY h.created_at DESC LIMIT ? OFFSET ?
        """

        params.extend([limit, offset])
        cursor.execute(query, params)
        results = [dict(row) for row in cursor.fetchall()]
        conn.close()
        return results

    def count_asr_history(self, filters) -> int:
        """Count total ASR history records with optional filters."""
        conn = self._get_conn()
        cursor = conn.cursor()

        where_clauses = []
        params = []

        if filters:
            start_date = getattr(filters, "start_date", None) or (
                filters.get("start_date") if isinstance(filters, dict) else None
            )
            end_date = getattr(filters, "end_date", None) or (
                filters.get("end_date") if isinstance(filters, dict) else None
            )
            search_text = getattr(filters, "search_text", None) or (
                filters.get("search_text") if isinstance(filters, dict) else None
            )

            if start_date:
                where_clauses.append("h.created_at >= ?")
                params.append(start_date)

            if end_date:
                where_clauses.append("h.created_at <= ?")
                params.append(end_date)

            if search_text:
                search_pattern = f"%{search_text}%"
                where_clauses.append("(f.original_filename LIKE ? OR h.text LIKE ?)")
                params.extend([search_pattern, search_pattern])

        where_clause = " AND ".join(where_clauses) if where_clauses else "1=1"

        query = f"""
            SELECT COUNT(*)
            FROM asr_history h
            LEFT JOIN files f ON h.file_id = f.id
            WHERE {where_clause}
        """

        cursor.execute(query, params)
        count = cursor.fetchone()[0]
        conn.close()
        return count

    def delete_asr_history(self, history_id: str) -> bool:
        """Delete ASR history."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("DELETE FROM asr_history WHERE id = ?", (history_id,))
        conn.commit()
        conn.close()
        return True

    def update_asr_history(self, history_id: str, text: str = None, metadata: dict = None) -> bool:
        """Update ASR history text and/or metadata."""
        conn = self._get_conn()
        cursor = conn.cursor()

        updates = []
        params = []

        if text is not None:
            updates.append("text = ?")
            params.append(text)

        if metadata is not None:
            updates.append("metadata = ?")
            params.append(json.dumps(metadata))

        if not updates:
            return False

        params.append(history_id)
        cursor.execute(f"UPDATE asr_history SET {', '.join(updates)} WHERE id = ?", params)
        conn.commit()
        conn.close()
        return True

    def get_asr_history_by_file(self, file_id: str) -> List[dict]:
        """Get ASR history for a specific file."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT h.*, f.file_path, f.original_filename
            FROM asr_history h
            LEFT JOIN files f ON h.file_id = f.id
            WHERE h.file_id = ?
            ORDER BY h.created_at DESC
            """,
            (file_id,),
        )
        results = [dict(row) for row in cursor.fetchall()]
        conn.close()
        return results

    def get_latest_valid_asr_history(self, file_id: str) -> Optional[dict]:
        """Get the latest valid (non-empty text) ASR history for a specific file.

        Args:
            file_id: The file ID to check

        Returns:
            The latest valid ASR history dict, or None if no valid history exists
        """
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT h.*, f.file_path, f.original_filename
            FROM asr_history h
            LEFT JOIN files f ON h.file_id = f.id
            WHERE h.file_id = ? AND h.text IS NOT NULL AND h.text != ''
            ORDER BY h.created_at DESC
            LIMIT 1
            """,
            (file_id,),
        )
        row = cursor.fetchone()
        conn.close()

        if row:
            return dict(row)
        return None

    # ============== TTS Voices Operations ==============

    def list_tts_voices(self) -> List[TtsVoiceRecord]:
        """List all TTS voices (builtin, cloned, designed), builtin first then by created_at."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT id, name, type, ref_audio_file_id, ref_text, instruct, created_at
            FROM tts_voices
            ORDER BY CASE WHEN type = 'builtin' THEN 0 WHEN type = 'designed' THEN 1 ELSE 2 END, created_at ASC
            """
        )
        rows = cursor.fetchall()
        conn.close()
        return [
            TtsVoiceRecord(
                id=row["id"],
                name=row["name"],
                type=row["type"],
                ref_audio_file_id=row["ref_audio_file_id"],
                ref_text=row["ref_text"],
                instruct=row["instruct"] if "instruct" in row.keys() else None,
                created_at=row["created_at"],
            )
            for row in rows
        ]

    def get_tts_voice(self, voice_id: str) -> Optional[TtsVoiceRecord]:
        """Get a TTS voice by id."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id, name, type, ref_audio_file_id, ref_text, instruct, created_at FROM tts_voices WHERE id = ?",
            (voice_id,),
        )
        row = cursor.fetchone()
        conn.close()
        if row:
            return TtsVoiceRecord(
                id=row["id"],
                name=row["name"],
                type=row["type"],
                ref_audio_file_id=row["ref_audio_file_id"],
                ref_text=row["ref_text"],
                instruct=row["instruct"] if "instruct" in row.keys() else None,
                created_at=row["created_at"],
            )
        return None

    def add_tts_voice(
        self,
        voice_id: str,
        name: str,
        ref_audio_file_id: str,
        ref_text: Optional[str] = None,
    ) -> TtsVoiceRecord:
        """Add a cloned TTS voice. voice_id must be unique (e.g. uuid)."""
        now = datetime.now().isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO tts_voices (id, name, type, ref_audio_file_id, ref_text, instruct, created_at)
            VALUES (?, ?, 'cloned', ?, ?, NULL, ?)
            """,
            (voice_id, name, ref_audio_file_id, ref_text or "", now),
        )
        conn.commit()
        conn.close()
        return TtsVoiceRecord(
            id=voice_id,
            name=name,
            type="cloned",
            ref_audio_file_id=ref_audio_file_id,
            ref_text=ref_text or "",
            instruct=None,
            created_at=now,
        )

    def add_tts_voice_design(
        self,
        voice_id: str,
        name: str,
        instruct: str,
    ) -> TtsVoiceRecord:
        """Add a designed TTS voice (VoiceDesign model). voice_id must be unique."""
        now = datetime.now().isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO tts_voices (id, name, type, ref_audio_file_id, ref_text, instruct, created_at)
            VALUES (?, ?, 'designed', NULL, NULL, ?, ?)
            """,
            (voice_id, name, instruct or "", now),
        )
        conn.commit()
        conn.close()
        return TtsVoiceRecord(
            id=voice_id,
            name=name,
            type="designed",
            ref_audio_file_id=None,
            ref_text=None,
            instruct=instruct or "",
            created_at=now,
        )

    def delete_tts_voice(self, voice_id: str) -> bool:
        """Delete a TTS voice. Only cloned or designed voices can be deleted. Returns True if deleted."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("SELECT type FROM tts_voices WHERE id = ?", (voice_id,))
        row = cursor.fetchone()
        if not row or row["type"] not in ("cloned", "designed"):
            conn.close()
            return False
        cursor.execute("DELETE FROM tts_voices WHERE id = ?", (voice_id,))
        deleted = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return deleted

    def count_files_by_tts_voice_id(self, voice_id: str) -> int:
        """Count files that were generated with this TTS voice (metadata.tts_voice_id)."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT COUNT(*) FROM files WHERE json_extract(metadata, '$.tts_voice_id') = ?",
            (voice_id,),
        )
        count = cursor.fetchone()[0]
        conn.close()
        return count

    # ---------- TTS preview texts ----------

    def list_preview_texts(self) -> List[TtsPreviewTextRecord]:
        """List all TTS preview texts, ordered by sort_order then created_at."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id, text, sort_order, created_at FROM tts_preview_texts ORDER BY sort_order ASC, created_at ASC"
        )
        rows = cursor.fetchall()
        conn.close()
        return [
            TtsPreviewTextRecord(
                id=row["id"],
                text=row["text"],
                sort_order=row["sort_order"] or 0,
                created_at=row["created_at"] or "",
            )
            for row in rows
        ]

    def get_preview_text(self, preview_text_id: str) -> Optional[TtsPreviewTextRecord]:
        """Get one preview text by id."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id, text, sort_order, created_at FROM tts_preview_texts WHERE id = ?",
            (preview_text_id,),
        )
        row = cursor.fetchone()
        conn.close()
        if not row:
            return None
        return TtsPreviewTextRecord(
            id=row["id"],
            text=row["text"],
            sort_order=row["sort_order"] or 0,
            created_at=row["created_at"] or "",
        )

    def add_preview_text(self, text: str, sort_order: int = 0) -> TtsPreviewTextRecord:
        """Add a preview text. id is generated."""
        preview_text_id = str(uuid.uuid4())[:12]
        now = datetime.now().isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "INSERT INTO tts_preview_texts (id, text, sort_order, created_at) VALUES (?, ?, ?, ?)",
            (preview_text_id, text.strip(), sort_order, now),
        )
        conn.commit()
        conn.close()
        return TtsPreviewTextRecord(id=preview_text_id, text=text.strip(), sort_order=sort_order, created_at=now)

    def update_preview_text(
        self, preview_text_id: str, text: Optional[str] = None, sort_order: Optional[int] = None
    ) -> bool:
        """Update a preview text. Only provided fields are updated."""
        conn = self._get_conn()
        cursor = conn.cursor()
        updates = []
        params = []
        if text is not None:
            updates.append("text = ?")
            params.append(text.strip())
        if sort_order is not None:
            updates.append("sort_order = ?")
            params.append(sort_order)
        if not updates:
            conn.close()
            return True
        params.append(preview_text_id)
        cursor.execute(
            f"UPDATE tts_preview_texts SET {', '.join(updates)} WHERE id = ?",
            params,
        )
        updated = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return updated

    def delete_preview_text(self, preview_text_id: str) -> bool:
        """Delete a preview text. Cascades to tts_voice_preview_files; preview audio files are left in files table."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("DELETE FROM tts_preview_texts WHERE id = ?", (preview_text_id,))
        deleted = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return deleted

    def get_preview_file_id(self, voice_id: str, preview_text_id: str) -> Optional[str]:
        """Return file_id for (voice_id, preview_text_id) if exists."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT file_id FROM tts_voice_preview_files WHERE voice_id = ? AND preview_text_id = ?",
            (voice_id, preview_text_id),
        )
        row = cursor.fetchone()
        conn.close()
        return row["file_id"] if row else None

    def set_preview_file(self, voice_id: str, preview_text_id: str, file_id: str) -> None:
        """Set or replace the preview file for (voice_id, preview_text_id)."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO tts_voice_preview_files (voice_id, preview_text_id, file_id)
            VALUES (?, ?, ?)
            ON CONFLICT(voice_id, preview_text_id) DO UPDATE SET file_id = excluded.file_id
            """,
            (voice_id, preview_text_id, file_id),
        )
        conn.commit()
        conn.close()

    def list_preview_files_by_voice(self, voice_id: str) -> List[Tuple[str, str]]:
        """List (preview_text_id, file_id) for the given voice."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT preview_text_id, file_id FROM tts_voice_preview_files WHERE voice_id = ?",
            (voice_id,),
        )
        rows = cursor.fetchall()
        conn.close()
        return [(row["preview_text_id"], row["file_id"]) for row in rows]

    def list_all_preview_status(self) -> List[Tuple[str, str, str]]:
        """List all (voice_id, preview_text_id, file_id) for preview status API."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("SELECT voice_id, preview_text_id, file_id FROM tts_voice_preview_files")
        rows = cursor.fetchall()
        conn.close()
        return [(row["voice_id"], row["preview_text_id"], row["file_id"]) for row in rows]

    # ---------- LLM providers ----------

    def list_llm_providers(self) -> List[LlmProviderRecord]:
        """List all LLM providers."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """SELECT id, name, base_url, api_key, api_type, models_json, created_at, rpm
               FROM llm_providers ORDER BY created_at"""
        )
        rows = cursor.fetchall()
        conn.close()
        return [
            LlmProviderRecord(
                id=r["id"],
                name=r["name"],
                base_url=r["base_url"],
                api_key=r["api_key"],
                api_type=r["api_type"],
                models_json=r["models_json"],
                created_at=r["created_at"] or "",
                rpm=r["rpm"] or 0,
            )
            for r in rows
        ]

    def get_llm_provider(self, provider_id: str) -> Optional[LlmProviderRecord]:
        """Get one LLM provider by id."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """SELECT id, name, base_url, api_key, api_type, models_json, created_at, rpm
               FROM llm_providers WHERE id = ?""",
            (provider_id,),
        )
        row = cursor.fetchone()
        conn.close()
        if not row:
            return None
        return LlmProviderRecord(
            id=row["id"],
            name=row["name"],
            base_url=row["base_url"],
            api_key=row["api_key"],
            api_type=row["api_type"],
            models_json=row["models_json"],
            created_at=row["created_at"] or "",
            rpm=row["rpm"] or 0,
        )

    def add_llm_provider(
        self,
        name: str,
        base_url: str,
        api_key: str,
        api_type: str,
        models_json: str,
        rpm: int = 0,
    ) -> LlmProviderRecord:
        """Add an LLM provider. id is generated."""
        uid = str(uuid.uuid4())
        created = datetime.now(timezone.utc).isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """INSERT INTO llm_providers (id, name, base_url, api_key, api_type, models_json, created_at, rpm)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (uid, name, base_url, api_key, api_type, models_json, created, rpm),
        )
        conn.commit()
        conn.close()
        return LlmProviderRecord(
            id=uid,
            name=name,
            base_url=base_url,
            api_key=api_key,
            api_type=api_type,
            models_json=models_json,
            created_at=created,
            rpm=rpm,
        )

    def update_llm_provider(
        self,
        provider_id: str,
        name: Optional[str] = None,
        base_url: Optional[str] = None,
        api_key: Optional[str] = None,
        api_type: Optional[str] = None,
        models_json: Optional[str] = None,
        rpm: Optional[int] = None,
    ) -> bool:
        """Update an LLM provider. Returns True if updated."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id, name, base_url, api_key, api_type, models_json, rpm FROM llm_providers WHERE id = ?",
            (provider_id,),
        )
        row = cursor.fetchone()
        if not row:
            conn.close()
            return False
        name = name if name is not None else row["name"]
        base_url = base_url if base_url is not None else row["base_url"]
        api_key = api_key if api_key is not None else row["api_key"]
        api_type = api_type if api_type is not None else row["api_type"]
        models_json = models_json if models_json is not None else row["models_json"]
        rpm = rpm if rpm is not None else (row["rpm"] or 0)
        cursor.execute(
            """UPDATE llm_providers SET name = ?, base_url = ?, api_key = ?, api_type = ?,
               models_json = ?, rpm = ? WHERE id = ?""",
            (name, base_url, api_key, api_type, models_json, rpm, provider_id),
        )
        conn.commit()
        conn.close()
        return True

    def delete_llm_provider(self, provider_id: str) -> bool:
        """Delete an LLM provider. Returns True if deleted."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("DELETE FROM llm_providers WHERE id = ?", (provider_id,))
        deleted = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return deleted

    # ---------- Interpretation (course-based) ----------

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

    # ---------- 课程系统：课程（一门课）/ 章节 / 课节 ----------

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

    # ---------- 课节语言版本 ----------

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


    # ============== Offline Tasks ==============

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
    def _offline_task_where(
        statuses: Optional[List[str]] = None,
        task_type: Optional[str] = None,
        search: Optional[str] = None,
    ) -> Tuple[str, list]:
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

    def get_app_settings(self) -> dict:
        """全局配置（单行 JSON）；缺失或损坏时返回空字典，由调用方套默认值。"""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("SELECT settings FROM app_settings WHERE id = 1")
        row = cursor.fetchone()
        conn.close()
        if not row or not row[0]:
            return {}
        try:
            data = json.loads(row[0])
            return data if isinstance(data, dict) else {}
        except (TypeError, json.JSONDecodeError):
            return {}

    def save_app_settings(self, settings: dict) -> dict:
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "UPDATE app_settings SET settings = ? WHERE id = 1",
            (json.dumps(settings, ensure_ascii=False),),
        )
        conn.commit()
        conn.close()
        return settings

# ============== Audio Utilities ==============


def get_audio_info(file_path: str) -> Optional[Tuple[float, int, int]]:
    """Get audio file info (duration, sample_rate, channels)."""
    # Try mutagen first (supports more formats including M4A)
    try:
        from mutagen import File as MutagenFile

        audio = MutagenFile(file_path)
        if audio is not None and hasattr(audio, "info"):
            duration = getattr(audio.info, "length", None)
            sample_rate = getattr(audio.info, "sample_rate", None)
            channels = getattr(audio.info, "channels", None)

            if duration is not None and duration > 0:
                return (duration, sample_rate or 0, channels or 0)
    except ImportError:
        pass
    except Exception:
        pass

    # Try soundfile for WAV, FLAC, etc.
    try:
        import soundfile as sf

        info = sf.info(file_path)
        return (info.duration, info.samplerate, info.channels)
    except Exception:
        pass

    # Try wave module for WAV files
    try:
        with wave.open(file_path, "r") as wav:
            frames = wav.getnframes()
            rate = wav.getframerate()
            channels = wav.getnchannels()
            duration = frames / float(rate)
            return (duration, rate, channels)
    except Exception:
        pass

    # Fallback: Use ffprobe (more reliable for various formats including M4A)
    try:
        import json
        import subprocess

        cmd = ["ffprobe", "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", file_path]

        result = subprocess.run(cmd, capture_output=True, text=True, timeout=10)
        if result.returncode == 0:
            data = json.loads(result.stdout)

            # Get duration from format
            duration = None
            if "format" in data and "duration" in data["format"]:
                duration = float(data["format"]["duration"])

            # Get sample rate and channels from audio stream
            sample_rate = 0
            channels = 0

            if "streams" in data:
                for stream in data["streams"]:
                    if stream.get("codec_type") == "audio":
                        sample_rate = int(stream.get("sample_rate", 0))
                        channels = int(stream.get("channels", 0))
                        break

            if duration is not None and duration > 0:
                return (duration, sample_rate, channels)
    except Exception:
        pass

    return None


def get_media_metadata(file_path: str) -> dict:
    """Get comprehensive media metadata (video and audio) using ffprobe.

    Returns:
        dict with keys:
        - duration: float (seconds)
        - sample_rate: int
        - channels: int
        - video_width: int
        - video_height: int
        - video_codec: str (e.g., 'h264', 'hevc')
        - frame_rate: float
        - video_bitrate: str (e.g., '5000k')
        - audio_codec: str (e.g., 'aac', 'mp3')
        - audio_bitrate: str (e.g., '192k')
    """
    import subprocess

    result = {
        "duration": None,
        "sample_rate": None,
        "channels": None,
        "video_width": None,
        "video_height": None,
        "video_codec": None,
        "frame_rate": None,
        "video_bitrate": None,
        "audio_codec": None,
        "audio_bitrate": None,
    }

    try:
        cmd = ["ffprobe", "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", file_path]
        proc_result = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
        if proc_result.returncode != 0:
            return result

        data = json.loads(proc_result.stdout)

        if "format" in data:
            fmt = data["format"]
            if "duration" in fmt:
                result["duration"] = float(fmt["duration"])

        if "streams" in data:
            for stream in data["streams"]:
                codec_type = stream.get("codec_type", "")

                if codec_type == "video":
                    result["video_codec"] = stream.get("codec_name")
                    result["video_width"] = stream.get("width")
                    result["video_height"] = stream.get("height")

                    if "r_frame_rate" in stream:
                        try:
                            num, den = stream["r_frame_rate"].split("/")
                            if den and int(den) != 0:
                                result["frame_rate"] = round(int(num) / int(den), 2)
                        except (ValueError, ZeroDivisionError):
                            pass

                    if "bit_rate" in stream:
                        try:
                            bitrate_k = int(stream["bit_rate"]) // 1000
                            result["video_bitrate"] = f"{bitrate_k}k"
                        except (ValueError, TypeError):
                            pass

                elif codec_type == "audio":
                    result["audio_codec"] = stream.get("codec_name")
                    result["sample_rate"] = int(stream.get("sample_rate", 0)) if stream.get("sample_rate") else None
                    result["channels"] = stream.get("channels")

                    if "bit_rate" in stream:
                        try:
                            bitrate_k = int(stream["bit_rate"]) // 1000
                            result["audio_bitrate"] = f"{bitrate_k}k"
                        except (ValueError, TypeError):
                            pass

        return result

    except Exception:
        return result


def is_lossless_audio(file_path: str) -> Optional[bool]:
    """
    Check if an audio file is lossless.

    Lossless formats: FLAC, WAV, ALAC (in M4A), AIFF, APE
    Lossy formats: MP3, AAC, OGG, WMA, Opus

    Args:
        file_path: Path to the audio file

    Returns:
        True if lossless, False if lossy, None if unknown
    """
    ext = Path(file_path).suffix.lower()

    # Extensions that are always lossless
    lossless_exts = {".flac", ".wav", ".aiff", ".ape"}
    if ext in lossless_exts:
        return True

    # Extensions that are always lossy
    lossy_exts = {".mp3", ".ogg", ".opus"}
    if ext in lossy_exts:
        return False

    # M4A/AAC can be either ALAC (lossless) or AAC (lossy)
    if ext == ".m4a":
        try:
            # Use mutagen to check the codec
            from mutagen.mp4 import MP4

            audio = MP4(file_path)
            # Check if it's ALAC (Apple Lossless)
            if audio.info.codec_descriptor == "alac" or (hasattr(audio.info, "codec") and audio.info.codec == "alac"):
                return True
            # Check by codec name
            codec = getattr(audio.info, "codec", None)
            if codec and "alac" in codec.lower():
                return True
            # Default to False for AAC
            return False
        except ImportError:
            # mutagen not available, try alternative method
            pass
        except Exception:
            pass

        # Fallback: check file header for ALAC atom
        try:
            with open(file_path, "rb") as f:
                content = f.read(1024 * 1024)  # Read first 1MB
                # ALAC files contain "alac" in their header
                if b"alac" in content.lower():
                    return True
        except Exception:
            pass

        # Default to lossy for M4A if we can't determine
        return False

    # WMA can be lossless or lossy - check codec
    if ext == ".wma":
        try:
            from mutagen.asf import ASF

            audio = ASF(file_path)
            codec = audio.info.codec_description if hasattr(audio.info, "codec_description") else ""
            if "lossless" in codec.lower():
                return True
            return False
        except Exception:
            pass
        return False

    # Unknown format
    return None


def get_audio_bitrate(file_path: str) -> Optional[str]:
    """
    Get the bitrate of an audio file.

    Args:
        file_path: Path to the audio file

    Returns:
        Bitrate string (e.g., "128k", "320k") or None if unknown
    """
    try:
        from mutagen import File as MutagenFile

        audio = MutagenFile(file_path)
        if audio is None:
            return None

        # Get bitrate info
        if hasattr(audio.info, "bitrate"):
            bitrate = audio.info.bitrate
            if bitrate:
                # Convert to kbps
                bitrate_k = bitrate // 1000
                return f"{bitrate_k}k"
    except ImportError:
        # mutagen not available
        pass
    except Exception:
        # Other errors
        pass

    return None


# Audio format definitions
AUDIO_FORMATS = {
    "WAV": {
        "ext": ".wav",
        "mime": "audio/wav",
        "lossless": True,
        "description": "WAV (无损)",
    },
    "FLAC": {
        "ext": ".flac",
        "mime": "audio/flac",
        "lossless": True,
        "description": "FLAC (无损)",
    },
    "MP3": {
        "ext": ".mp3",
        "mime": "audio/mpeg",
        "lossless": False,
        "description": "MP3 (有损)",
    },
    "M4A": {
        "ext": ".m4a",
        "mime": "audio/mp4",
        "lossless": False,  # Default to AAC (lossy)
        "description": "M4A/AAC (有损)",
    },
    "OGG": {
        "ext": ".ogg",
        "mime": "audio/ogg",
        "lossless": False,
        "description": "OGG Vorbis (有损)",
    },
}


def convert_audio_format(
    file_path: str,
    target_format: str,
    output_dir: str = None,
    bitrate: str = "192k",
    custom_filename: str = None,
) -> Tuple[Optional[str], Optional[str]]:
    """
    Convert audio file to a different format.

    Args:
        file_path: Path to source audio file
        target_format: Target format (WAV, FLAC, MP3, M4A, OGG)
        output_dir: Directory for output file (default: same as input)
        bitrate: Bitrate for lossy formats (default: 192k)
        custom_filename: Custom filename without extension (default: source filename)

    Returns:
        Tuple of (output_path, error_message)
        - If successful: (output_path, None)
        - If failed: (None, error_message)
    """
    import subprocess

    if target_format not in AUDIO_FORMATS:
        return None, f"不支持的目标格式：{target_format}"

    source_path = Path(file_path)
    if not source_path.exists():
        return None, f"源文件不存在：{file_path}"

    output_path = Path(output_dir or source_path.parent)
    output_path.mkdir(parents=True, exist_ok=True)

    # Generate output filename
    format_info = AUDIO_FORMATS[target_format]
    if custom_filename:
        output_filename = f"{custom_filename}{format_info['ext']}"
    else:
        output_filename = f"{source_path.stem}{format_info['ext']}"
    output_path = output_path / output_filename

    try:
        # Check if ffmpeg is available
        result = subprocess.run(
            ["ffmpeg", "-version"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if result.returncode != 0:
            return None, "ffmpeg 未安装或不可用"
    except (subprocess.TimeoutExpired, FileNotFoundError):
        return None, "ffmpeg 未安装或不可用"

    # Build ffmpeg command
    cmd = ["ffmpeg", "-y", "-i", str(source_path)]

    # Add format-specific options
    if target_format in ["WAV"]:
        cmd.extend(["-c:a", "pcm_s16le"])
    elif target_format in ["FLAC"]:
        cmd.extend(["-c:a", "flac"])
    elif target_format in ["MP3"]:
        cmd.extend(["-c:a", "libmp3lame", "-b:a", bitrate])
    elif target_format in ["M4A"]:
        cmd.extend(["-c:a", "aac", "-b:a", bitrate])
    elif target_format in ["OGG"]:
        cmd.extend(["-c:a", "libvorbis", "-b:a", bitrate])

    cmd.append(str(output_path))

    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=300,  # 5 minute timeout
        )
        if result.returncode != 0:
            return None, f"转换失败：{result.stderr}"

        if not output_path.exists():
            return None, "转换完成但文件未生成"

        return str(output_path), None

    except subprocess.TimeoutExpired:
        return None, "转换超时"
    except Exception as e:
        return None, f"转换失败：{str(e)}"


def get_format_conversion_warning(
    source_is_lossless: Optional[bool],
    target_format: str,
) -> Tuple[bool, str]:
    """
    Get warning message for format conversion.

    Args:
        source_is_lossless: Whether source file is lossless (None if unknown)
        target_format: Target format name

    Returns:
        Tuple of (has_warning, warning_message)
    """
    if target_format not in AUDIO_FORMATS:
        return False, ""

    target_lossless = AUDIO_FORMATS[target_format]["lossless"]

    # Lossy to Lossless conversion
    if source_is_lossless is False and target_lossless:
        return (
            True,
            "⚠️ 警告：从有损格式转换为无损格式不会提升音质，文件体积会增大但音质保持不变。",
        )

    # Lossless to Lossy conversion
    if source_is_lossless is True and not target_lossless:
        return (
            True,
            "⚠️ 警告：从无损格式转换为有损格式会导致音质下降，此操作不可逆。",
        )

    # Unknown source quality
    if source_is_lossless is None:
        return (
            True,
            "⚠️ 注意：无法确定源文件的音质类型，转换可能导致意外的音质变化。",
        )

    # Same quality type (lossy->lossy or lossless->lossless)
    if source_is_lossless == target_lossless:
        if target_lossless:
            return (
                False,
                "✓ 无损格式之间的转换不会损失音质。",
            )
        else:
            return (
                True,
                "⚠️ 注意：有损格式之间的转换可能会累积音质损失。",
            )

    return False, ""


def _quietest_sample_in_range(
    energy: np.ndarray,
    hop_length: int,
    frame_length: int,
    sample_lo: int,
    sample_hi: int,
) -> int:
    """Pick sample index in [sample_lo, sample_hi] where RMS energy is lowest (best effort pause)."""
    if sample_hi <= sample_lo:
        return int(sample_lo)
    f0 = max(0, sample_lo // hop_length)
    f1 = min(len(energy) - 1, sample_hi // hop_length)
    if f1 < f0:
        return int((sample_lo + sample_hi) // 2)
    rel = int(np.argmin(energy[f0 : f1 + 1]))
    fi = f0 + rel
    cand = fi * hop_length + frame_length // 2
    return int(np.clip(cand, sample_lo, sample_hi))


def _refine_split_points_for_max_duration(
    split_points: List[int],
    total_samples: int,
    sr: int,
    max_segment_duration: float,
    *,
    energy: np.ndarray | None = None,
    hop_length: int | None = None,
    frame_length: int | None = None,
    snap_search_sec: float = 2.5,
) -> List[int]:
    """Insert boundaries so no segment exceeds max_segment_duration.

    When ``energy``/hop/frame are given, forced cuts (needed after long speech without silence)
    snap backward by up to ``snap_search_sec`` to the quietest RMS window instead of a hard
    mid-utterance cut.
    """
    if max_segment_duration <= 0 or total_samples <= 0:
        return split_points
    max_samples = int(max_segment_duration * float(sr))
    if max_samples < 1:
        return split_points
    snap_samples = int(max(0.0, snap_search_sec) * float(sr))
    use_snap = (
        energy is not None
        and hop_length is not None
        and frame_length is not None
        and len(energy) > 0
        and snap_samples > 0
    )
    pts = sorted({int(p) for p in split_points if 0 <= p <= total_samples})
    if len(pts) < 2:
        return [0, total_samples]
    if pts[0] != 0:
        pts.insert(0, 0)
    if pts[-1] != total_samples:
        pts.append(total_samples)
    refined: List[int] = [0]
    for j in range(len(pts) - 1):
        seg_end = pts[j + 1]
        pos = pts[j]
        while seg_end - pos > max_samples:
            nominal = pos + max_samples
            if use_snap:
                sample_lo = max(pos + 1, nominal - snap_samples)
                sample_hi = nominal
                split_at = _quietest_sample_in_range(
                    energy, hop_length, frame_length, sample_lo, sample_hi
                )
            else:
                split_at = nominal
            refined.append(split_at)
            pos = split_at
        refined.append(seg_end)
    out: List[int] = []
    for p in refined:
        if not out or p > out[-1]:
            out.append(p)
    return out


def split_audio_by_silence(
    file_path: str,
    min_segment_duration: float = 30.0,
    max_segment_duration: float = 300.0,
    silence_threshold_db: float = -35.0,
    min_silence_duration: float = 0.5,
    output_dir: str | None = None,
    output_format: str | None = None,
    snap_search_sec: float = 2.5,
) -> List[str]:
    """
    Split audio file at silence points to avoid cutting speech.

    Args:
        file_path: Path to audio file
        min_segment_duration: Minimum duration for each segment (seconds)
        max_segment_duration: Maximum duration for each segment (seconds)
        silence_threshold_db: Threshold for silence detection (dB)
        min_silence_duration: Minimum silence duration to consider as split point
        output_dir: Directory for output files (default: same as input)
        output_format: Output format (e.g., "wav", "mp3", "flac", "m4a"). If None, keeps original format.
        snap_search_sec: When forcing a cut at max duration, search this many seconds backward
            for the lowest-energy point (reduces cutting through the middle of a phrase).

    Returns:
        List of paths to split audio files
    """
    import librosa
    import soundfile as sf

    # Determine output format
    source_ext = Path(file_path).suffix.lower()
    if output_format is None:
        # Keep original format
        output_ext = source_ext
    else:
        output_ext = f".{output_format.lower()}"

    # Format mapping for soundfile (some formats need special handling)
    sf_supported = {".wav", ".flac", ".ogg", ".aiff"}
    needs_ffmpeg = output_ext not in sf_supported

    # Load audio
    y, sr = librosa.load(file_path, sr=None, mono=True)
    total_duration = len(y) / sr

    # If file is short enough, don't split
    if total_duration <= max_segment_duration:
        return [file_path]

    out_dir = Path(output_dir or FILES_DIR)
    out_dir.mkdir(parents=True, exist_ok=True)

    # Convert dB threshold to amplitude
    silence_threshold = 10 ** (silence_threshold_db / 20)

    # Find silence regions
    # Use energy-based detection
    frame_length = int(sr * 0.025)  # 25ms frames
    hop_length = int(sr * 0.010)  # 10ms hop

    # Calculate RMS energy for each frame
    energy = librosa.feature.rms(y=y, frame_length=frame_length, hop_length=hop_length)[0]

    # Find silent frames
    silent_frames = energy < silence_threshold * np.max(energy)

    # Find silence boundaries
    silence_starts = []
    silence_ends = []

    in_silence = False
    silence_start_frame = 0

    for i, is_silent in enumerate(silent_frames):
        if is_silent and not in_silence:
            in_silence = True
            silence_start_frame = i
        elif not is_silent and in_silence:
            in_silence = False
            silence_duration = (i - silence_start_frame) * hop_length / sr
            if silence_duration >= min_silence_duration:
                silence_starts.append(silence_start_frame * hop_length)
                silence_ends.append(i * hop_length)

    # Determine split points
    split_points = [0]
    current_position = 0

    for silence_start, silence_end in zip(silence_starts, silence_ends):
        silence_center = (silence_start + silence_end) // 2
        segment_duration = (silence_center - current_position) / sr

        # Check if we need to split
        if segment_duration >= max_segment_duration:
            # Force split at silence center
            split_points.append(silence_center)
            current_position = silence_center
        elif segment_duration >= min_segment_duration:
            # Good point to split
            split_points.append(silence_center)
            current_position = silence_center

    # Add end point
    split_points.append(len(y))

    # If no good split points found, split evenly (last resort)
    if len(split_points) <= 2:
        num_segments = int(np.ceil(total_duration / max_segment_duration))
        segment_length = len(y) // num_segments
        split_points = [i * segment_length for i in range(num_segments + 1)]
        split_points[-1] = len(y)

    # Silence-based points can leave spans >> max when speech runs long without gaps
    split_points = _refine_split_points_for_max_duration(
        split_points,
        len(y),
        sr,
        max_segment_duration,
        energy=energy,
        hop_length=hop_length,
        frame_length=frame_length,
        snap_search_sec=snap_search_sec,
    )

    # 计算实际写出的区间：碎片并到上一段，但绝不丢音频。
    # 以前这里把“短于 min_segment_duration/2”的片段直接跳过，尾部不足 15 秒的收尾段
    # （往往就是最后几句话）会被整段丢掉，字幕里就永远少那几句。
    ranges: list[tuple[int, int]] = []
    for i in range(len(split_points) - 1):
        start, end = split_points[i], split_points[i + 1]
        if end <= start:
            continue
        # 不到 1 秒的碎片并进上一段（音频仍在上一段里，不会丢）
        if (end - start) / sr < 1.0 and ranges:
            ranges[-1] = (ranges[-1][0], end)
            continue
        ranges.append((start, end))

    # Create output files
    output_files = []
    base_name = Path(file_path).stem

    for i, (start, end) in enumerate(ranges):
        segment = y[start:end]

        # First write as WAV (intermediate format)
        temp_wav = out_dir / f"{base_name}_part{i + 1}_temp.wav"
        sf.write(str(temp_wav), segment, sr)

        segment_out = out_dir / f"{base_name}_part{i + 1}{output_ext}"

        # If output format is supported by soundfile, use it directly
        if output_ext in sf_supported:
            sf.write(str(segment_out), segment, sr)
            temp_wav.unlink(missing_ok=True)
        else:
            # Use ffmpeg for other formats
            import subprocess

            try:
                result = subprocess.run(
                    [
                        "ffmpeg",
                        "-y",
                        "-i",
                        str(temp_wav),
                        "-c:a",
                        "copy" if output_ext == ".m4a" else "default",
                        str(segment_out),
                    ],
                    capture_output=True,
                    text=True,
                    timeout=60,
                )
                if result.returncode != 0:
                    # Fallback: just keep as WAV
                    segment_out = temp_wav
                else:
                    temp_wav.unlink(missing_ok=True)
            except Exception:
                # Fallback: keep as WAV
                segment_out = temp_wav

        output_files.append(str(segment_out))

    return output_files


# ============== Long Audio Processing Utilities ==============

# Maximum duration for audio segments (10 minutes = 600 seconds)
MAX_AUDIO_SEGMENT_DURATION = 60.0


def _split_children_stale(children: List[FileRecord], expected_duration: float | None) -> bool:
    """拆分子文件合计时长与母文件差太多时，说明这批子文件是旧的/拆分时丢过音频。"""
    if not expected_duration or float(expected_duration) <= 0:
        return False
    total = sum(float(c.duration or 0.0) for c in children)
    return abs(total - float(expected_duration)) > max(2.0, float(expected_duration) * 0.02)


def split_long_audio(
    db: DatabaseManager, file_id: str, file_record: FileRecord, max_duration: float | None, file_path_to_split: str
) -> List[FileRecord]:
    """返回待识别的音频单元：超长才拆子文件，否则就是原文件本身。

    Args:
        db: Database manager instance
        file_id: ID of the audio file to check
        file_record: 记录（取其时长与扩展名；视频传视频记录，文件时长与拆分判断都以它为准）
        max_duration: Maximum duration in seconds (default: 60)
        file_path_to_split: 实际要拆分的音频路径（视频场景传提取出来的音频）

    Returns:
        List[FileRecord]: 需要识别的单元列表
        - 超过 max_duration：拆出的子文件（file_category='child'）
        - 未超过：只返回 [file_record]，不产生任何音频子文件
    """
    if max_duration is None:
        max_duration = MAX_AUDIO_SEGMENT_DURATION

    # 已有的拆分子文件可复用；只认音频/视频，识别生成的 srt/lrc 等文本文件不算
    existing_children = [
        child for child in db.get_child_files(file_id) if child.file_type in ("audio", "video")
    ]
    if existing_children:
        if not _split_children_stale(existing_children, file_record.duration):
            return existing_children
        # 子文件合计时长与母文件对不上（音频重新提取过、或旧版本拆分丢过音频）：
        # 复用只会让时间轴继续错位、尾句继续缺失，清掉重拆
        logger.info(
            f"拆分子文件与音频时长不符（子文件合计 "
            f"{sum(float(c.duration or 0.0) for c in existing_children):.1f}s vs "
            f"{file_record.duration or 0.0:.1f}s），重新拆分: {file_id}"
        )
        for child in existing_children:
            db.delete_file(child.id)

    # 时长在限制内 → 无需拆分，直接用原文件识别（避免平白多出一个和原文件等长的音频子文件）
    duration = file_record.duration
    if duration and max_duration and duration <= max_duration:
        return [file_record]

    try:
        original_ext = Path(file_record.original_filename).suffix.lower()
        min_seg = min(30.0, max(max_duration * 0.5, 1.0))
        output_files = split_audio_by_silence(
            file_path_to_split,
            min_segment_duration=min_seg,
            max_segment_duration=max_duration,
            output_dir=str(FILES_DIR),
            output_format=original_ext.lstrip(".") if original_ext else None,
        )

        # 只拆出一段说明根本没拆开（时长信息不准或没找到切点），同样按不拆分处理
        if len(output_files) <= 1:
            for output_path in output_files:
                # 拆不开时 output_files 可能就是这个音频文件本身，别把原件删了
                if Path(output_path) == Path(file_path_to_split):
                    continue
                try:
                    Path(output_path).unlink(missing_ok=True)
                except OSError as e:
                    logger.warning(f"Failed to clean up unsplit segment {output_path}: {e}")
            logger.info(f"音频未能拆分（输出 {len(output_files)} 段），按不拆分识别: {file_id}")
            return [file_record]

        # Add child files to database
        child_files = []
        for output_path in output_files:
            new_file = db.add_file(
                source_path=output_path,
                file_type="audio",
                file_category="child",
                ref_id=file_id,
            )
            child_files.append(new_file)
            # add_file 已把分片复制进文件库，拆分产物不必留在 files 目录里
            if Path(output_path) != Path(file_path_to_split):
                try:
                    Path(output_path).unlink(missing_ok=True)
                except OSError as e:
                    logger.warning(f"Failed to clean up split segment {output_path}: {e}")

        return child_files

    except Exception as e:
        raise e


def merge_asr_results(
    db: DatabaseManager,
    child_files: List[FileRecord],
) -> Tuple[str, List[dict]]:
    """Merge ASR results from child files in order.

    Args:
        db: Database manager instance
        child_files: List of child file records (should be in order)

    Returns:
        Tuple of (merged_text, results_list)
        - merged_text: Combined text from all child files
        - results_list: List of individual results with metadata
    """
    results = []
    text_parts = []

    for child in child_files:
        # Get the latest valid ASR history for this child
        history = db.get_latest_valid_asr_history(child.id)

        if history:
            text = history.get("text", "")
            if text:
                text_parts.append(text)
                results.append(
                    {
                        "file_id": child.id,
                        "original_filename": child.original_filename,
                        "duration": child.duration,
                        "text": text,
                        "history_id": history.get("id"),
                        "created_at": history.get("created_at"),
                    }
                )
            else:
                results.append(
                    {
                        "file_id": child.id,
                        "original_filename": child.original_filename,
                        "duration": child.duration,
                        "text": "",
                        "history_id": history.get("id"),
                        "error": "识别结果为空",
                    }
                )
        else:
            results.append(
                {
                    "file_id": child.id,
                    "original_filename": child.original_filename,
                    "duration": child.duration,
                    "text": "",
                    "error": "无识别记录",
                }
            )

    merged_text = "\n".join(text_parts)
    return merged_text, results


def trim_audio(
    file_path: str,
    start_time: float,
    end_time: float,
    output_dir: str = None,
    output_format: str = None,
) -> Tuple[Optional[str], Optional[str]]:
    """Trim audio file to specified time range.

    Args:
        file_path: Path to source audio file
        start_time: Start time in seconds
        end_time: End time in seconds
        output_dir: Directory for output file (default: same as input)
        output_format: Output format (e.g., "wav", "mp3", "flac"). If None, keeps original format.

    Returns:
        Tuple of (output_path, error_message)
        - If successful: (output_path, None)
        - If failed: (None, error_message)
    """
    import subprocess

    source_path = Path(file_path)
    if not source_path.exists():
        return None, f"源文件不存在：{file_path}"

    # Determine output format
    source_ext = source_path.suffix.lower()
    if output_format is None:
        output_ext = source_ext
    else:
        output_ext = f".{output_format.lower()}"

    output_dir = Path(output_dir or FILES_DIR)
    output_dir.mkdir(parents=True, exist_ok=True)

    # Generate output filename
    base_name = source_path.stem
    output_filename = f"{base_name}_trimmed_{start_time:.0f}-{end_time:.0f}{output_ext}"
    output_path = output_dir / output_filename

    try:
        # Check if ffmpeg is available
        result = subprocess.run(
            ["ffmpeg", "-version"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if result.returncode != 0:
            return None, "ffmpeg 未安装或不可用"
    except (subprocess.TimeoutExpired, FileNotFoundError):
        return None, "ffmpeg 未安装或不可用"

    # Build ffmpeg command for trimming
    duration = end_time - start_time
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(source_path),
        "-ss",
        str(start_time),
        "-t",
        str(duration),
        "-c",
        "copy",  # Use stream copy for fast trimming (no re-encoding)
        str(output_path),
    ]

    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=60,
        )

        # If stream copy fails (e.g., for formats that don't support it), try re-encoding
        if result.returncode != 0:
            # Determine codec based on output format
            codec_map = {
                ".mp3": ["-c:a", "libmp3lame", "-b:a", "192k"],
                ".wav": ["-c:a", "pcm_s16le"],
                ".flac": ["-c:a", "flac"],
                ".m4a": ["-c:a", "aac", "-b:a", "192k"],
                ".ogg": ["-c:a", "libvorbis", "-b:a", "192k"],
            }

            codec_args = codec_map.get(output_ext, [])

            cmd = [
                "ffmpeg",
                "-y",
                "-i",
                str(source_path),
                "-ss",
                str(start_time),
                "-t",
                str(duration),
                *codec_args,
                str(output_path),
            ]

            result = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=300,  # 5 minute timeout for re-encoding
            )

            if result.returncode != 0:
                return None, f"剪切失败：{result.stderr}"

        if not output_path.exists():
            return None, "剪切完成但文件未生成"

        return str(output_path), None

    except subprocess.TimeoutExpired:
        return None, "剪切超时"
    except Exception as e:
        return None, f"剪切失败：{str(e)}"


# ============== Global Instance ==============

db: Optional[DatabaseManager] = None


def get_db() -> DatabaseManager:
    """Get or create database manager instance."""
    global db
    if db is None:
        db = DatabaseManager()
    return db
