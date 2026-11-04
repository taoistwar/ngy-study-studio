"""Course CRUD: 一门课本身的增删改查与换目录搬文件。"""

import logging
from typing import List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import get_db
from api.languages import normalize_code

router = APIRouter()
logger = logging.getLogger(__name__)


class CreateCourseRequest(BaseModel):
    name: str
    introduction: str = ""
    language: Optional[str] = None
    folder_id: Optional[str] = None  # 课程文件目录（文件管理中的目录）


class UpdateCourseRequest(BaseModel):
    name: Optional[str] = None
    introduction: Optional[str] = None
    language: Optional[str] = None
    folder_id: Optional[str] = None


def _validate_folder(db, folder_id: Optional[str]) -> None:
    """校验课程绑定的文件目录存在，避免课程指向已删除的目录。"""
    if folder_id and not db.get_folder(folder_id):
        raise HTTPException(status_code=404, detail="文件目录不存在")


def _course_to_item(c) -> dict:
    return {
        "id": c.id,
        "name": c.name,
        "introduction": c.introduction,
        "language": c.language,
        "folder_id": c.folder_id,
        "created_at": c.created_at,
    }


def _collect_course_file_ids(db, course_id: str) -> List[str]:
    """收集一门课名下的所有文件 id，用于课程换目录时整批搬走。

    课节直接挂的媒体/字幕/歌词、各语言版本的字幕/歌词/配音，加上由这些文件
    派生出来的文件（提取的音频、识别出的 .srt/.lrc、拆分的片段等）都算本课程的文件。
    """
    lessons = db.list_course_lessons(course_id=course_id)
    seeds: List[str] = []
    for lesson in lessons:
        seeds.extend(lesson.media_file_ids)
        seeds.extend(lesson.subtitle_file_ids)
        seeds.extend(lesson.lyrics_file_ids)
    versions_map = db.list_lesson_versions_for([lesson.id for lesson in lessons])
    for versions in versions_map.values():
        for version in versions:
            seeds.extend(version.subtitle_file_ids)
            seeds.extend(version.lyrics_file_ids)
            seeds.extend(version.dub_file_ids)

    ordered = list(dict.fromkeys(fid for fid in seeds if fid))
    seen = set(ordered)
    frontier = ordered
    # 派生链可能有多层（视频 → 提取音频 → 字幕/歌词），逐层向下找
    while frontier:
        children = [
            fid for fid in dict.fromkeys(db.list_child_file_ids(frontier)) if fid not in seen
        ]
        seen.update(children)
        ordered.extend(children)
        frontier = children
    return ordered


@router.get("")
async def list_courses(
    page: Optional[int] = None,
    page_size: Optional[int] = None,
    search: Optional[str] = None,
    sort_by: str = "created_at",
    sort_order: str = "desc",
):
    """List courses, with keyword search and pagination.

    Courses can reach tens of thousands, so the management page pages
    server-side. Omitting ``page`` keeps returning everything, which the
    course pickers rely on.
    """
    db = get_db()
    total = db.count_courses(search=search)

    limit: Optional[int] = None
    offset: Optional[int] = None
    if page is not None:
        limit = min(max(page_size or 20, 1), 200)
        offset = (max(page, 1) - 1) * limit

    courses = db.list_courses(
        search=search, limit=limit, offset=offset, sort_by=sort_by, sort_order=sort_order
    )
    total_pages = (total + limit - 1) // limit if limit and total > 0 else 1
    return {
        "items": [_course_to_item(c) for c in courses],
        "total": total,
        "page": max(page or 1, 1),
        "page_size": limit or total,
        "total_pages": total_pages,
    }


@router.post("")
async def create_course(req: CreateCourseRequest):
    """Create a course. ``language`` 是这门课的默认语言，也是其下所有课节原始版本的语言。"""
    db = get_db()
    _validate_folder(db, req.folder_id)
    c = db.add_course(
        name=req.name,
        introduction=req.introduction or "",
        language=normalize_code(req.language),
        folder_id=req.folder_id,
    )
    return _course_to_item(c)


@router.get("/{course_id}")
async def get_course(course_id: str):
    """Get one course."""
    db = get_db()
    c = db.get_course(course_id)
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    return _course_to_item(c)


@router.patch("/{course_id}")
async def update_course(course_id: str, req: UpdateCourseRequest):
    """Update a course.

    改了文件目录时，把该课程已有的视频/音频/字幕/歌词等文件一起搬到新目录，
    返回的 ``moved_file_count`` 是实际搬动的文件数。
    """
    db = get_db()
    _validate_folder(db, req.folder_id)
    before = db.get_course(course_id)
    if not before:
        raise HTTPException(status_code=404, detail="课程不存在")

    # 清空目录只是解绑，不搬文件；只有指定了新目录且与原来不同才整批搬
    folder_changed = req.folder_id is not None and req.folder_id != before.folder_id

    c = db.update_course(
        course_id,
        name=req.name,
        introduction=req.introduction,
        language=normalize_code(req.language),
        folder_id=req.folder_id,
    )
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")

    moved = 0
    if folder_changed:
        moved = db.move_files_to_folder(_collect_course_file_ids(db, course_id), req.folder_id)
        logger.info(
            "课程 %s 的文件目录改为 %s，移动文件 %d 个", course_id, req.folder_id, moved
        )

    item = _course_to_item(c)
    item["moved_file_count"] = moved
    return item


@router.delete("/{course_id}")
async def delete_course(course_id: str):
    """Delete a course."""
    db = get_db()
    ok = db.delete_course(course_id)
    if not ok:
        raise HTTPException(status_code=404, detail="课程不存在")
    return {"ok": True}
