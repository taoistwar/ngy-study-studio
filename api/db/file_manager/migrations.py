"""
历史 schema 幂等迁移（旧表改名、补列、回填数据）。
"""

from __future__ import annotations

import logging
import json
import sqlite3
from datetime import datetime

from api.languages import LANGUAGES

from .records import _parse_file_id_list


logger = logging.getLogger(__name__)


class MigrationsMixin:
    """历史 schema 幂等迁移（旧表改名、补列、回填数据）。（DatabaseManager 继承本 mixin）。"""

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
            cid = str(_uuid.uuid4())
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
