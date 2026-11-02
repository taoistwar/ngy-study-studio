"""
db 层的数据模型与路径常量。

dataclass 记录 + 行转对象的 helper + 存储目录；真正的 SQL 在 ``file_manager`` 包的
各个 mixin 里，这里只放跨 mixin 共享的定义。
"""

from __future__ import annotations

import hashlib
import json
import logging
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import List, Optional

logger = logging.getLogger(__name__)

# Storage directories (project root is three levels up from api/db/file_manager/)
DATA_DIR = Path(__file__).resolve().parents[3] / "data"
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


def _parse_file_id_list(raw: Optional[str]) -> List[str]:
    """Parse JSON array of file ids; return empty list if null/empty/invalid."""
    if not raw or not raw.strip():
        return []
    try:
        out = json.loads(raw)
        return [str(x) for x in out] if isinstance(out, list) else []
    except (json.JSONDecodeError, TypeError):
        return []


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
