"""
Course system API: course sets, directories, courses.
"""

from typing import List, Optional


from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import get_db

router = APIRouter(prefix="/api/courses", tags=["courses"])


# ---------- Course sets ----------


class CreateCourseSetRequest(BaseModel):
    name: str
    introduction: str = ""


class UpdateCourseSetRequest(BaseModel):
    name: Optional[str] = None
    introduction: Optional[str] = None


@router.get("/sets")
async def list_course_sets(
    page: Optional[int] = None,
    page_size: Optional[int] = None,
    search: Optional[str] = None,
    sort_by: str = "created_at",
    sort_order: str = "desc",
):
    """List course sets, with keyword search and pagination.

    Course sets can reach tens of thousands, so the management page pages
    server-side. Omitting ``page`` keeps returning everything, which the
    course-set pickers rely on.
    """
    db = get_db()
    total = db.count_course_sets(search=search)

    limit: Optional[int] = None
    offset: Optional[int] = None
    if page is not None:
        limit = min(max(page_size or 20, 1), 200)
        offset = (max(page, 1) - 1) * limit

    sets = db.list_course_sets(
        search=search, limit=limit, offset=offset, sort_by=sort_by, sort_order=sort_order
    )
    total_pages = (total + limit - 1) // limit if limit and total > 0 else 1
    return {
        "items": [
            {"id": s.id, "name": s.name, "introduction": s.introduction, "created_at": s.created_at}
            for s in sets
        ],
        "total": total,
        "page": max(page or 1, 1),
        "page_size": limit or total,
        "total_pages": total_pages,
    }


@router.post("/sets")
async def create_course_set(req: CreateCourseSetRequest):
    """Create a course set."""
    db = get_db()
    s = db.add_course_set(name=req.name, introduction=req.introduction or "")
    return {"id": s.id, "name": s.name, "introduction": s.introduction, "created_at": s.created_at}


@router.get("/sets/{course_set_id}")
async def get_course_set(course_set_id: str):
    """Get one course set."""
    db = get_db()
    s = db.get_course_set(course_set_id)
    if not s:
        raise HTTPException(status_code=404, detail="课程集不存在")
    return {"id": s.id, "name": s.name, "introduction": s.introduction, "created_at": s.created_at}


@router.patch("/sets/{course_set_id}")
async def update_course_set(course_set_id: str, req: UpdateCourseSetRequest):
    """Update a course set."""
    db = get_db()
    s = db.update_course_set(course_set_id, name=req.name, introduction=req.introduction)
    if not s:
        raise HTTPException(status_code=404, detail="课程集不存在")
    return {"id": s.id, "name": s.name, "introduction": s.introduction, "created_at": s.created_at}


@router.delete("/sets/{course_set_id}")
async def delete_course_set(course_set_id: str):
    """Delete a course set."""
    db = get_db()
    ok = db.delete_course_set(course_set_id)
    if not ok:
        raise HTTPException(status_code=404, detail="课程集不存在")
    return {"ok": True}


# ---------- Directories ----------


class CreateDirectoryRequest(BaseModel):
    course_set_id: str
    name: str
    parent_id: Optional[str] = None


class UpdateDirectoryRequest(BaseModel):
    name: Optional[str] = None
    parent_id: Optional[str] = None


@router.get("/sets/{course_set_id}/directories/tree")
async def get_directory_tree(course_set_id: str):
    """Get full directory tree for a course set."""
    db = get_db()
    if not db.get_course_set(course_set_id):
        raise HTTPException(status_code=404, detail="课程集不存在")
    tree = db.get_course_directory_tree(course_set_id)
    return {"tree": tree}


@router.post("/directories")
async def create_directory(req: CreateDirectoryRequest):
    """Create a course directory (root if parent_id is null)."""
    db = get_db()
    if not db.get_course_set(req.course_set_id):
        raise HTTPException(status_code=404, detail="课程集不存在")
    if req.parent_id and not db.get_course_directory(req.parent_id):
        raise HTTPException(status_code=404, detail="父目录不存在")
    d = db.add_course_directory(
        course_set_id=req.course_set_id, name=req.name, parent_id=req.parent_id
    )
    return {
        "id": d.id,
        "course_set_id": d.course_set_id,
        "parent_id": d.parent_id,
        "name": d.name,
        "created_at": d.created_at,
    }


@router.get("/directories/{directory_id}")
async def get_directory(directory_id: str):
    """Get one directory."""
    db = get_db()
    d = db.get_course_directory(directory_id)
    if not d:
        raise HTTPException(status_code=404, detail="目录不存在")
    return {
        "id": d.id,
        "course_set_id": d.course_set_id,
        "parent_id": d.parent_id,
        "name": d.name,
        "created_at": d.created_at,
    }


@router.patch("/directories/{directory_id}")
async def update_directory(directory_id: str, req: UpdateDirectoryRequest):
    """Update a directory."""
    db = get_db()
    d = db.update_course_directory(directory_id, name=req.name, parent_id=req.parent_id)
    if not d:
        raise HTTPException(status_code=404, detail="目录不存在")
    return {
        "id": d.id,
        "course_set_id": d.course_set_id,
        "parent_id": d.parent_id,
        "name": d.name,
        "created_at": d.created_at,
    }


@router.delete("/directories/{directory_id}")
async def delete_directory(directory_id: str):
    """Delete a directory (only if it has no courses and no children)."""
    db = get_db()
    ok = db.delete_course_directory(directory_id)
    if not ok:
        raise HTTPException(
            status_code=400,
            detail="目录不存在或其下仍有课程/子目录，无法删除",
        )
    return {"ok": True}


# ---------- Courses ----------


class CreateCourseRequest(BaseModel):
    course_set_id: str
    directory_id: str
    name: str
    introduction: str = ""
    media_file_ids: List[str]
    subtitle_file_ids: Optional[List[str]] = None
    lyrics_file_ids: Optional[List[str]] = None


class UpdateCourseRequest(BaseModel):
    name: Optional[str] = None
    introduction: Optional[str] = None
    directory_id: Optional[str] = None
    media_file_ids: Optional[List[str]] = None
    subtitle_file_ids: Optional[List[str]] = None
    lyrics_file_ids: Optional[List[str]] = None


def _course_to_item(c):
    return {
        "id": c.id,
        "course_set_id": c.course_set_id,
        "directory_id": c.directory_id,
        "name": c.name,
        "introduction": c.introduction,
        "media_file_id": c.media_file_id,
        "subtitle_file_id": c.subtitle_file_id,
        "lyrics_file_id": c.lyrics_file_id,
        "media_file_ids": c.media_file_ids,
        "subtitle_file_ids": c.subtitle_file_ids,
        "lyrics_file_ids": c.lyrics_file_ids,
        "created_at": c.created_at,
    }


@router.get("/sets/{course_set_id}/courses")
async def list_courses_by_set(
    course_set_id: str,
    directory_id: Optional[str] = None,
    page: Optional[int] = None,
    page_size: Optional[int] = None,
    search: Optional[str] = None,
    sort_by: str = "created_at",
    sort_order: str = "desc",
):
    """List courses in a course set, optionally filtered by directory.

    A single course set can hold tens of thousands of courses, so the detail
    page pages server-side. Omitting ``page`` keeps returning everything, which
    the course pickers rely on.
    """
    db = get_db()
    if not db.get_course_set(course_set_id):
        raise HTTPException(status_code=404, detail="课程集不存在")

    total = db.count_courses(course_set_id=course_set_id, directory_id=directory_id, search=search)

    limit: Optional[int] = None
    offset: Optional[int] = None
    if page is not None:
        limit = min(max(page_size or 20, 1), 200)
        offset = (max(page, 1) - 1) * limit

    courses = db.list_courses(
        course_set_id=course_set_id,
        directory_id=directory_id,
        search=search,
        limit=limit,
        offset=offset,
        sort_by=sort_by,
        sort_order=sort_order,
    )
    total_pages = (total + limit - 1) // limit if limit and total > 0 else 1
    return {
        "items": [_course_to_item(c) for c in courses],
        "total": total,
        "page": max(page or 1, 1),
        "page_size": limit or total,
        "total_pages": total_pages,
    }


@router.post("/courses")
async def create_course(req: CreateCourseRequest):
    """Create a course. media_file_ids required; subtitle_file_ids (video) or lyrics_file_ids (audio) optional."""
    if not req.media_file_ids:
        raise HTTPException(status_code=400, detail="请至少选择一个媒体文件(media_file_ids)")
    db = get_db()
    if not db.get_course_set(req.course_set_id):
        raise HTTPException(status_code=404, detail="课程集不存在")
    if not db.get_course_directory(req.directory_id):
        raise HTTPException(status_code=404, detail="目录不存在")
    for fid in req.media_file_ids:
        if not db.get_file(fid):
            raise HTTPException(status_code=404, detail=f"媒体文件不存在: {fid}")
    for fid in req.subtitle_file_ids or []:
        if not db.get_file(fid):
            raise HTTPException(status_code=404, detail=f"字幕文件不存在: {fid}")
    for fid in req.lyrics_file_ids or []:
        if not db.get_file(fid):
            raise HTTPException(status_code=404, detail=f"歌词文件不存在: {fid}")
    c = db.add_course(
        course_set_id=req.course_set_id,
        directory_id=req.directory_id,
        name=req.name,
        introduction=req.introduction or "",
        media_file_ids=req.media_file_ids,
        subtitle_file_ids=req.subtitle_file_ids,
        lyrics_file_ids=req.lyrics_file_ids,
    )
    return _course_to_item(c)


@router.get("/courses/{course_id}")
async def get_course(course_id: str):
    """Get one course with directory path (breadcrumb)."""
    db = get_db()
    c = db.get_course(course_id)
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    path = db.get_course_directory_path(c.directory_id)
    out = _course_to_item(c)
    out["directory_path"] = [{"id": p.id, "name": p.name} for p in path]
    return out


@router.patch("/courses/{course_id}")
async def update_course(course_id: str, req: UpdateCourseRequest):
    """Update a course."""
    db = get_db()
    c = db.update_course(
        course_id,
        name=req.name,
        introduction=req.introduction,
        directory_id=req.directory_id,
        media_file_ids=req.media_file_ids,
        subtitle_file_ids=req.subtitle_file_ids,
        lyrics_file_ids=req.lyrics_file_ids,
    )
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    return _course_to_item(c)


@router.delete("/courses/{course_id}")
async def delete_course(course_id: str):
    """Delete a course."""
    db = get_db()
    ok = db.delete_course(course_id)
    if not ok:
        raise HTTPException(status_code=404, detail="课程不存在")
    return {"ok": True}
