"""
建表与初始化：表结构 + 索引 + 内置音色种子数据。
"""

from __future__ import annotations

import logging
import sqlite3
from datetime import datetime


logger = logging.getLogger(__name__)


class SchemaMixin:
    """建表与初始化：表结构 + 索引 + 内置音色种子数据。（DatabaseManager 继承本 mixin）。"""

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

        # 设计音色「候选试听」：同一 (音色, 预览文本) 可生成多版不同种子的候选，供挑选后锁定
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS tts_voice_auditions (
                voice_id TEXT NOT NULL,
                preview_text_id TEXT NOT NULL,
                take_index INTEGER NOT NULL,
                file_id TEXT NOT NULL,
                seed INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                PRIMARY KEY (voice_id, preview_text_id, take_index),
                FOREIGN KEY (voice_id) REFERENCES tts_voices(id) ON DELETE CASCADE,
                FOREIGN KEY (preview_text_id) REFERENCES tts_preview_texts(id) ON DELETE CASCADE,
                FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE
            )
        """)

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
