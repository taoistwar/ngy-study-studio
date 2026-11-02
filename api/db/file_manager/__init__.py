"""
文件管理数据层。

原来是单文件 ``api/db/file_manager.py``（5600+ 行），现按职责拆成同名包：

- ``records``：dataclass 记录、行转换 helper、路径常量
- ``manager``：``DatabaseManager`` 组合各 mixin，并提供 ``get_db()`` 单例
- ``schema`` / ``migrations``：建表与历史迁移
- 业务表：``files`` / ``folders`` / ``file_links`` / ``courses`` / ``lessons`` /
  ``lesson_versions`` / ``tts_records`` / ``tts_voices`` / ``asr_history`` /
  ``llm`` / ``interpretation`` / ``offline_tasks`` / ``settings``
- 音频工具：``audio_info`` / ``audio_format`` / ``audio_split``

对外仍然只暴露 ``api.db.file_manager``，调用方无需改动。
"""

from __future__ import annotations

from .manager import DatabaseManager, get_db
from .records import (
    DB_PATH,
    DATA_DIR,
    FILES_DIR,
    _ID_CHUNK_SIZE,
    FileRecord,
    FolderRecord,
    TtsVoiceRecord,
    TtsPreviewTextRecord,
    LlmProviderRecord,
    InterpretationItemRecord,
    CourseRecord,
    CourseChapterRecord,
    LessonRecord,
    LessonVersionRecord,
    _parse_file_id_list,
    _row_get,
    _row_to_chapter_record,
    _row_to_lesson_version_record,
    _row_to_lesson_record,
    calculate_file_sha1,
    ensure_dirs,
)
from .audio_info import (
    get_audio_info,
    get_media_metadata,
    is_lossless_audio,
    get_audio_bitrate,
)
from .audio_format import (
    AUDIO_FORMATS,
    convert_audio_format,
    get_format_conversion_warning,
)
from .audio_split import (
    MAX_AUDIO_SEGMENT_DURATION,
    _quietest_sample_in_range,
    _refine_split_points_for_max_duration,
    split_audio_by_silence,
    _split_children_stale,
    split_long_audio,
    merge_asr_results,
    trim_audio,
)

__all__ = [
    "DB_PATH",
    "DATA_DIR",
    "FILES_DIR",
    "_ID_CHUNK_SIZE",
    "DatabaseManager",
    "get_db",
    "ensure_dirs",
    "calculate_file_sha1",
    "FileRecord",
    "FolderRecord",
    "TtsVoiceRecord",
    "TtsPreviewTextRecord",
    "LlmProviderRecord",
    "InterpretationItemRecord",
    "CourseRecord",
    "CourseChapterRecord",
    "LessonRecord",
    "LessonVersionRecord",
    "_parse_file_id_list",
    "_row_get",
    "_row_to_chapter_record",
    "_row_to_lesson_version_record",
    "_row_to_lesson_record",
    "get_audio_info",
    "get_media_metadata",
    "is_lossless_audio",
    "get_audio_bitrate",
    "AUDIO_FORMATS",
    "convert_audio_format",
    "get_format_conversion_warning",
    "MAX_AUDIO_SEGMENT_DURATION",
    "_quietest_sample_in_range",
    "_refine_split_points_for_max_duration",
    "split_audio_by_silence",
    "_split_children_stale",
    "split_long_audio",
    "merge_asr_results",
    "trim_audio",
]
