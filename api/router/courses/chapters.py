"""Chapter CRUD: 章节树、增删改与拖拽排序。"""

from typing import List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import get_db

router = APIRouter()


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
