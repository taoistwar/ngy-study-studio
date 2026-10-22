"""
Course system API: courses (一门课), chapters (章节), lessons (课节).
"""

from typing import List, Optional


from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import get_db
from api.offline_task_manager import enqueue_task

router = APIRouter(prefix="/api/courses", tags=["courses"])


# ---------- Courses (课程) ----------


class CreateCourseRequest(BaseModel):
    name: str
    introduction: str = ""
    language: Optional[str] = None


class UpdateCourseRequest(BaseModel):
    name: Optional[str] = None
    introduction: Optional[str] = None
    language: Optional[str] = None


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
        "items": [
            {
                "id": c.id,
                "name": c.name,
                "introduction": c.introduction,
                "language": c.language,
                "created_at": c.created_at,
            }
            for c in courses
        ],
        "total": total,
        "page": max(page or 1, 1),
        "page_size": limit or total,
        "total_pages": total_pages,
    }


@router.post("")
async def create_course(req: CreateCourseRequest):
    """Create a course."""
    db = get_db()
    c = db.add_course(name=req.name, introduction=req.introduction or "", language=req.language)
    return {
        "id": c.id,
        "name": c.name,
        "introduction": c.introduction,
        "language": c.language,
        "created_at": c.created_at,
    }


@router.get("/{course_id}")
async def get_course(course_id: str):
    """Get one course."""
    db = get_db()
    c = db.get_course(course_id)
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    return {
        "id": c.id,
        "name": c.name,
        "introduction": c.introduction,
        "language": c.language,
        "created_at": c.created_at,
    }


@router.patch("/{course_id}")
async def update_course(course_id: str, req: UpdateCourseRequest):
    """Update a course."""
    db = get_db()
    c = db.update_course(
        course_id, name=req.name, introduction=req.introduction, language=req.language
    )
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    return {
        "id": c.id,
        "name": c.name,
        "introduction": c.introduction,
        "language": c.language,
        "created_at": c.created_at,
    }


@router.delete("/{course_id}")
async def delete_course(course_id: str):
    """Delete a course."""
    db = get_db()
    ok = db.delete_course(course_id)
    if not ok:
        raise HTTPException(status_code=404, detail="课程不存在")
    return {"ok": True}


# ---------- Chapters (章节) ----------


class CreateChapterRequest(BaseModel):
    name: str
    parent_id: Optional[str] = None


class UpdateChapterRequest(BaseModel):
    name: Optional[str] = None
    parent_id: Optional[str] = None


@router.get("/{course_id}/chapters/tree")
async def get_chapter_tree(course_id: str):
    """Get full chapter tree for a course."""
    db = get_db()
    if not db.get_course(course_id):
        raise HTTPException(status_code=404, detail="课程不存在")
    tree = db.get_course_chapter_tree(course_id)
    return {"tree": tree}


@router.post("/{course_id}/chapters")
async def create_chapter(course_id: str, req: CreateChapterRequest):
    """Create a chapter under a course (root if parent_id is null)."""
    db = get_db()
    if not db.get_course(course_id):
        raise HTTPException(status_code=404, detail="课程不存在")
    if req.parent_id and not db.get_course_chapter(req.parent_id):
        raise HTTPException(status_code=404, detail="父章节不存在")
    d = db.add_course_chapter(course_id=course_id, name=req.name, parent_id=req.parent_id)
    return {
        "id": d.id,
        "course_id": d.course_id,
        "parent_id": d.parent_id,
        "name": d.name,
        "created_at": d.created_at,
    }


@router.get("/chapters/{chapter_id}")
async def get_chapter(chapter_id: str):
    """Get one chapter."""
    db = get_db()
    d = db.get_course_chapter(chapter_id)
    if not d:
        raise HTTPException(status_code=404, detail="章节不存在")
    return {
        "id": d.id,
        "course_id": d.course_id,
        "parent_id": d.parent_id,
        "name": d.name,
        "created_at": d.created_at,
    }


@router.patch("/chapters/{chapter_id}")
async def update_chapter(chapter_id: str, req: UpdateChapterRequest):
    """Update a chapter."""
    db = get_db()
    d = db.update_course_chapter(chapter_id, name=req.name, parent_id=req.parent_id)
    if not d:
        raise HTTPException(status_code=404, detail="章节不存在")
    return {
        "id": d.id,
        "course_id": d.course_id,
        "parent_id": d.parent_id,
        "name": d.name,
        "created_at": d.created_at,
    }


@router.delete("/chapters/{chapter_id}")
async def delete_chapter(chapter_id: str):
    """Delete a chapter (only if it has no lessons and no children)."""
    db = get_db()
    ok = db.delete_course_chapter(chapter_id)
    if not ok:
        raise HTTPException(
            status_code=400,
            detail="章节不存在或其下仍有课节/子章节，无法删除",
        )
    return {"ok": True}


# ---------- Lessons (课节) ----------


class CreateLessonRequest(BaseModel):
    chapter_id: str
    name: str
    introduction: str = ""
    media_file_ids: List[str]
    subtitle_file_ids: Optional[List[str]] = None
    lyrics_file_ids: Optional[List[str]] = None
    language: Optional[str] = None  # 媒体（视频/音频）语言，创建时必填


class UpdateLessonRequest(BaseModel):
    name: Optional[str] = None
    introduction: Optional[str] = None
    chapter_id: Optional[str] = None
    media_file_ids: Optional[List[str]] = None
    subtitle_file_ids: Optional[List[str]] = None
    lyrics_file_ids: Optional[List[str]] = None
    language: Optional[str] = None


def _lesson_to_item(c):
    return {
        "id": c.id,
        "course_id": c.course_id,
        "chapter_id": c.chapter_id,
        "name": c.name,
        "introduction": c.introduction,
        "media_file_id": c.media_file_id,
        "subtitle_file_id": c.subtitle_file_id,
        "lyrics_file_id": c.lyrics_file_id,
        "media_file_ids": c.media_file_ids,
        "subtitle_file_ids": c.subtitle_file_ids,
        "lyrics_file_ids": c.lyrics_file_ids,
        "language": c.language,
        "created_at": c.created_at,
    }


@router.get("/{course_id}/lessons")
async def list_lessons_by_course(
    course_id: str,
    chapter_id: Optional[str] = None,
    page: Optional[int] = None,
    page_size: Optional[int] = None,
    search: Optional[str] = None,
    sort_by: str = "created_at",
    sort_order: str = "desc",
):
    """List lessons in a course, optionally filtered by chapter.

    A single course can hold tens of thousands of lessons, so the detail
    page pages server-side. Omitting ``page`` keeps returning everything,
    which the lesson pickers rely on.
    """
    db = get_db()
    if not db.get_course(course_id):
        raise HTTPException(status_code=404, detail="课程不存在")

    total = db.count_course_lessons(course_id=course_id, chapter_id=chapter_id, search=search)

    limit: Optional[int] = None
    offset: Optional[int] = None
    if page is not None:
        limit = min(max(page_size or 20, 1), 200)
        offset = (max(page, 1) - 1) * limit

    lessons = db.list_course_lessons(
        course_id=course_id,
        chapter_id=chapter_id,
        search=search,
        limit=limit,
        offset=offset,
        sort_by=sort_by,
        sort_order=sort_order,
    )
    total_pages = (total + limit - 1) // limit if limit and total > 0 else 1
    return {
        "items": [_lesson_to_item(c) for c in lessons],
        "total": total,
        "page": max(page or 1, 1),
        "page_size": limit or total,
        "total_pages": total_pages,
    }


# ============== 课节字幕生成任务 ==============

# 新建视频课节但没选字幕时，自动登记一个离线任务，由后台 worker 逐个视频识别并生成 .srt。


def _start_lesson_subtitle_task(
    db,
    lesson,
    subtitle_file_ids: Optional[List[str]],
) -> Optional[str]:
    """视频课节没有字幕时登记字幕生成任务，返回 task_id；否则返回 None。"""
    if subtitle_file_ids:
        return None
    video_ids = [
        fid
        for fid in lesson.media_file_ids
        if (file := db.get_file(fid)) and file.file_type == "video"
    ]
    if not video_ids:
        return None
    task = enqueue_task(
        "lesson_subtitle",
        f"课节字幕生成 · {lesson.name}",
        payload={"lesson_id": lesson.id, "video_file_ids": video_ids},
    )
    return task["id"]


@router.get("/subtitle-tasks/{task_id}")
async def lesson_subtitle_task_progress(task_id: str):
    """查询课节视频字幕生成任务进度（数据来自统一离线任务队列）。"""
    task = get_db().get_offline_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    extra = task.get("state") or {}
    started = task.get("started_at") or task.get("created_at")
    try:
        from datetime import datetime, timezone

        finished = task.get("finished_at") or datetime.now(timezone.utc).isoformat()
        elapsed = (
            datetime.fromisoformat(finished.replace("Z", "+00:00"))
            - datetime.fromisoformat(started.replace("Z", "+00:00"))
        ).total_seconds()
    except (TypeError, ValueError):
        elapsed = 0.0
    return {
        "task_id": task["id"],
        "lesson_id": (task.get("payload") or {}).get("lesson_id"),
        "status": task["status"],
        "progress": task["progress"],
        "message": task["message"],
        "total": task["total"],
        "done": task["done"],
        "subtitle_file_ids": extra.get("subtitle_file_ids") or [],
        "errors": extra.get("errors") or [],
        "elapsed": round(max(elapsed, 0.0), 1),
        "error": task.get("error"),
    }


@router.post("/{course_id}/lessons")
async def create_lesson(course_id: str, req: CreateLessonRequest):
    """Create a lesson. media_file_ids required; subtitle_file_ids (video) or lyrics_file_ids (audio) optional.

    视频课节未提供字幕时，自动创建后台任务为视频生成 .srt 并关联到课节。
    """
    if not req.media_file_ids:
        raise HTTPException(status_code=400, detail="请至少选择一个媒体文件(media_file_ids)")
    if not req.language:
        raise HTTPException(status_code=400, detail="请设置媒体语言(language)")
    db = get_db()
    if not db.get_course(course_id):
        raise HTTPException(status_code=404, detail="课程不存在")
    if not db.get_course_chapter(req.chapter_id):
        raise HTTPException(status_code=404, detail="章节不存在")
    for fid in req.media_file_ids:
        if not db.get_file(fid):
            raise HTTPException(status_code=404, detail=f"媒体文件不存在: {fid}")
    for fid in req.subtitle_file_ids or []:
        if not db.get_file(fid):
            raise HTTPException(status_code=404, detail=f"字幕文件不存在: {fid}")
    for fid in req.lyrics_file_ids or []:
        if not db.get_file(fid):
            raise HTTPException(status_code=404, detail=f"歌词文件不存在: {fid}")
    c = db.add_course_lesson(
        course_id=course_id,
        chapter_id=req.chapter_id,
        name=req.name,
        introduction=req.introduction or "",
        media_file_ids=req.media_file_ids,
        subtitle_file_ids=req.subtitle_file_ids,
        lyrics_file_ids=req.lyrics_file_ids,
        language=req.language,
    )
    task_id = _start_lesson_subtitle_task(db, c, req.subtitle_file_ids)
    item = _lesson_to_item(c)
    if task_id:
        item["subtitle_task_id"] = task_id
    return item


@router.get("/lessons/{lesson_id}")
async def get_lesson(lesson_id: str):
    """Get one lesson with chapter path (breadcrumb)."""
    db = get_db()
    c = db.get_course_lesson(lesson_id)
    if not c:
        raise HTTPException(status_code=404, detail="课节不存在")
    path = db.get_course_chapter_path(c.chapter_id)
    out = _lesson_to_item(c)
    out["chapter_path"] = [{"id": p.id, "name": p.name} for p in path]
    return out


@router.patch("/lessons/{lesson_id}")
async def update_lesson(lesson_id: str, req: UpdateLessonRequest):
    """Update a lesson."""
    db = get_db()
    c = db.update_course_lesson(
        lesson_id,
        name=req.name,
        introduction=req.introduction,
        chapter_id=req.chapter_id,
        media_file_ids=req.media_file_ids,
        subtitle_file_ids=req.subtitle_file_ids,
        lyrics_file_ids=req.lyrics_file_ids,
        language=req.language,
    )
    if not c:
        raise HTTPException(status_code=404, detail="课节不存在")
    return _lesson_to_item(c)


@router.delete("/lessons/{lesson_id}")
async def delete_lesson(lesson_id: str):
    """Delete a lesson."""
    db = get_db()
    ok = db.delete_course_lesson(lesson_id)
    if not ok:
        raise HTTPException(status_code=404, detail="课节不存在")
    return {"ok": True}
