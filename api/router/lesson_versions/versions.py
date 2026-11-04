"""语言版本的删除接口：连同该版本的转换产物与解读一起清理。"""

import logging

from fastapi import APIRouter, HTTPException

from api.db.file_manager import get_db
from api.languages import normalize_code

from .convert_common import find_active_convert_task

router = APIRouter()
logger = logging.getLogger(__name__)


@router.delete("/lessons/{lesson_id}/versions/{language}")
async def delete_lesson_version(lesson_id: str, language: str):
    """删除课节的一个转换语言版本，连同该版本生成的字幕/歌词/配音文件与解读。

    原始版本（课节语言，缺省取课程默认语言）不允许删除：它对应课节自己的
    字幕/歌词，要清空请改课节内容或直接删课节。
    """
    db = get_db()
    lesson = db.get_course_lesson(lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="课节不存在")

    code = normalize_code(language) or ""
    course = db.get_course(lesson.course_id)
    original_language = normalize_code(lesson.language) or normalize_code(
        course.language if course else None
    )
    if original_language and code == original_language:
        raise HTTPException(status_code=400, detail="原始语言版本不能删除")

    active = find_active_convert_task(db, lesson_id)
    if active and normalize_code((active.get("payload") or {}).get("target_language")) == code:
        raise HTTPException(
            status_code=409, detail="该语言版本正在转换中，请等任务结束后再删除"
        )

    version = db.delete_lesson_version(lesson_id, code)
    if not version:
        raise HTTPException(status_code=404, detail="语言版本不存在")

    # 只清理转换产物，用户自己上传到该版本的原文件不动
    deleted_files = 0
    for fid in [*version.subtitle_file_ids, *version.lyrics_file_ids, *version.dub_file_ids]:
        record = db.get_file(fid)
        if not record or not (record.metadata or {}).get("converted"):
            continue
        if db.delete_file(fid)[0]:
            deleted_files += 1

    deleted_items = db.delete_interpretation_items_by_language(lesson_id, code)
    logger.info(
        f"已删除课节语言版本：课节 {lesson_id} 语言 {code}，"
        f"清理文件 {deleted_files} 个、解读 {deleted_items} 条"
    )
    return {
        "ok": True,
        "language": code,
        "deleted_files": deleted_files,
        "deleted_interpretation_items": deleted_items,
    }
