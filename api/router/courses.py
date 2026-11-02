"""
Course system API: courses (一门课), chapters (章节), lessons (课节).
"""

import logging
from typing import List, Optional


from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import get_db
from api.languages import normalize_code
from api.offline_task_manager import enqueue_task
from api.router.lesson_versions import version_to_item

router = APIRouter(prefix="/api/courses", tags=["courses"])

logger = logging.getLogger(__name__)


# ---------- Courses (课程) ----------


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


# ---------- Chapters (章节) ----------


class CreateChapterRequest(BaseModel):
    name: str
    parent_id: Optional[str] = None


class UpdateChapterRequest(BaseModel):
    name: Optional[str] = None
    # 缺省字段 = 不改父级；显式传 null = 移到根
    parent_id: Optional[str] = None


class ChapterOrderItem(BaseModel):
    id: str
    parent_id: Optional[str] = None
    sort_order: int = 0


class ReorderChaptersRequest(BaseModel):
    items: List[ChapterOrderItem]


def _chapter_to_item(d) -> dict:
    return {
        "id": d.id,
        "course_id": d.course_id,
        "parent_id": d.parent_id,
        "name": d.name,
        "created_at": d.created_at,
        "sort_order": d.sort_order,
    }


def _descendant_chapter_ids(db, course_id: str, chapter_id: str) -> set:
    """收集某章节的全部后代 id，用于阻止把章节挪进自己的子树（成环）。"""
    children: dict = {}
    for c in db.list_all_course_chapters(course_id):
        children.setdefault(c.parent_id, []).append(c.id)
    found: set = set()
    stack = list(children.get(chapter_id, []))
    while stack:
        cid = stack.pop()
        if cid in found:
            continue
        found.add(cid)
        stack.extend(children.get(cid, []))
    return found


@router.get("/{course_id}/chapters/tree")
async def get_chapter_tree(course_id: str):
    """Get full chapter tree for a course, including per-chapter lesson counts."""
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
    name = req.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="章节名称不能为空")
    if req.parent_id:
        parent = db.get_course_chapter(req.parent_id)
        if not parent or parent.course_id != course_id:
            raise HTTPException(status_code=404, detail="父章节不存在")
    d = db.add_course_chapter(course_id=course_id, name=name, parent_id=req.parent_id)
    return _chapter_to_item(d)


@router.get("/chapters/{chapter_id}")
async def get_chapter(chapter_id: str):
    """Get one chapter."""
    db = get_db()
    d = db.get_course_chapter(chapter_id)
    if not d:
        raise HTTPException(status_code=404, detail="章节不存在")
    return _chapter_to_item(d)


@router.patch("/chapters/{chapter_id}")
async def update_chapter(chapter_id: str, req: UpdateChapterRequest):
    """Rename and/or re-parent a chapter (explicit null parent_id moves it to root)."""
    db = get_db()
    chapter = db.get_course_chapter(chapter_id)
    if not chapter:
        raise HTTPException(status_code=404, detail="章节不存在")

    name: Optional[str] = None
    if req.name is not None:
        name = req.name.strip()
        if not name:
            raise HTTPException(status_code=400, detail="章节名称不能为空")

    set_parent = "parent_id" in req.model_fields_set
    if set_parent and req.parent_id is not None:
        parent = db.get_course_chapter(req.parent_id)
        if not parent or parent.course_id != chapter.course_id:
            raise HTTPException(status_code=404, detail="父章节不存在")
        if req.parent_id == chapter_id or req.parent_id in _descendant_chapter_ids(
            db, chapter.course_id, chapter_id
        ):
            raise HTTPException(status_code=400, detail="不能把章节移动到它自己的子章节下")

    d = db.update_course_chapter(
        chapter_id, name=name, parent_id=req.parent_id, set_parent=set_parent
    )
    if not d:
        raise HTTPException(status_code=404, detail="章节不存在")
    return _chapter_to_item(d)


@router.delete("/chapters/{chapter_id}")
async def delete_chapter(chapter_id: str):
    """Delete an empty leaf chapter; refuses with counts when it still has content."""
    db = get_db()
    chapter = db.get_course_chapter(chapter_id)
    if not chapter:
        raise HTTPException(status_code=404, detail="章节不存在")

    lesson_count = db.count_course_lessons(chapter_id=chapter_id)
    child_count = len(db.list_course_chapters(chapter.course_id, parent_id=chapter_id))
    if lesson_count or child_count:
        parts = []
        if child_count:
            parts.append(f"{child_count} 个子章节")
        if lesson_count:
            parts.append(f"{lesson_count} 节课")
        raise HTTPException(
            status_code=400,
            detail=f"该章节下还有 {'、'.join(parts)}，请先移走或删除后再删章节",
        )

    if not db.delete_course_chapter(chapter_id):
        raise HTTPException(status_code=400, detail="章节删除失败，请刷新后重试")
    return {"ok": True}


@router.put("/{course_id}/chapters/order")
async def reorder_chapters(course_id: str, req: ReorderChaptersRequest):
    """Persist the whole chapter order (drag-and-drop) in one transaction."""
    db = get_db()
    if not db.get_course(course_id):
        raise HTTPException(status_code=404, detail="课程不存在")

    chapters = db.list_all_course_chapters(course_id)
    known = {c.id for c in chapters}
    parent_of = {c.id: c.parent_id for c in chapters}
    for item in req.items:
        if item.id not in known:
            raise HTTPException(status_code=404, detail=f"章节不存在: {item.id}")
        if item.parent_id is not None and item.parent_id not in known:
            raise HTTPException(status_code=404, detail=f"父章节不存在: {item.parent_id}")
        if item.parent_id == item.id:
            raise HTTPException(status_code=400, detail="不能把章节挂到自己下面")
        parent_of[item.id] = item.parent_id

    # 逐节点上溯查环：拖拽比下拉更容易造出环，落到库里会让树静默丢节点
    for cid in parent_of:
        seen = {cid}
        cur = parent_of[cid]
        while cur is not None:
            if cur in seen:
                raise HTTPException(status_code=400, detail="章节层级出现了循环引用")
            seen.add(cur)
            cur = parent_of.get(cur)

    db.reorder_course_chapters([item.model_dump() for item in req.items])
    return {"ok": True, "tree": db.get_course_chapter_tree(course_id)}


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


def _lesson_to_item(c, versions: Optional[List] = None) -> dict:
    item = {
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
    if versions is not None:
        item["versions"] = [version_to_item(v) for v in versions]
    return item


@router.get("/{course_id}/lessons")
async def list_lessons_by_course(
    course_id: str,
    chapter_id: Optional[str] = None,
    page: Optional[int] = None,
    page_size: Optional[int] = None,
    search: Optional[str] = None,
    sort_by: str = "created_at",
    sort_order: str = "desc",
    include_versions: bool = False,
):
    """List lessons in a course, optionally filtered by chapter.

    A single course can hold tens of thousands of lessons, so the detail
    page pages server-side. Omitting ``page`` keeps returning everything,
    which the lesson pickers rely on. ``include_versions`` adds each lesson's
    语言版本 list and is only meant for paged list views.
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
    versions_map = (
        db.list_lesson_versions_for([c.id for c in lessons]) if include_versions else {}
    )
    total_pages = (total + limit - 1) // limit if limit and total > 0 else 1
    return {
        "items": [
            _lesson_to_item(c, versions_map.get(c.id, []) if include_versions else None)
            for c in lessons
        ],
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
    """Create a lesson. ``media_file_ids``（课节引用的媒体文件）必填，字幕/歌词可选。

    视频课节未提供字幕时，自动创建后台任务为视频生成 .srt 并关联到课节；
    ``language`` 即原始版本的语言，缺省应取课程的默认语言。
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
        language=normalize_code(req.language),
    )
    task_id = _start_lesson_subtitle_task(db, c, req.subtitle_file_ids)
    item = _lesson_to_item(c)
    if task_id:
        item["subtitle_task_id"] = task_id
    return item


@router.get("/lessons/{lesson_id}")
async def get_lesson(lesson_id: str):
    """Get one lesson with chapter path (breadcrumb), course name and its 语言版本 list."""
    db = get_db()
    c = db.get_course_lesson(lesson_id)
    if not c:
        raise HTTPException(status_code=404, detail="课节不存在")
    path = db.get_course_chapter_path(c.chapter_id)
    out = _lesson_to_item(c, db.list_lesson_versions(lesson_id))
    course = db.get_course(c.course_id)
    out["course_name"] = course.name if course else ""
    out["chapter_path"] = [{"id": p.id, "name": p.name} for p in path]
    return out


@router.get("/lessons/{lesson_id}/versions")
async def list_lesson_versions(lesson_id: str):
    """List 语言版本 of a lesson (原始版本 = 课程默认语言那条)."""
    db = get_db()
    if not db.get_course_lesson(lesson_id):
        raise HTTPException(status_code=404, detail="课节不存在")
    return {"versions": [version_to_item(v) for v in db.list_lesson_versions(lesson_id)]}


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
        language=normalize_code(req.language),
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
