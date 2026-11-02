"""
Course system API: courses (一门课), chapters (章节), lessons (课节).
"""

import json
import logging
import tempfile
from pathlib import Path
from typing import List, Optional


from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import FileRecord, get_db
from api.languages import CONVERTIBLE_CODES, label as language_label, normalize_code
from api.llm import translate
from api.offline_task_manager import ChildState, TaskCancelled, enqueue_task
from api.utils.subtitle_parser import parse_lrc, parse_srt_cues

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
    """Update a course."""
    db = get_db()
    _validate_folder(db, req.folder_id)
    c = db.update_course(
        course_id,
        name=req.name,
        introduction=req.introduction,
        language=normalize_code(req.language),
        folder_id=req.folder_id,
    )
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    return _course_to_item(c)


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


def _version_to_item(v) -> dict:
    return {
        "id": v.id,
        "lesson_id": v.lesson_id,
        "language": v.language,
        "subtitle_file_ids": v.subtitle_file_ids,
        "lyrics_file_ids": v.lyrics_file_ids,
        "dub_file_ids": v.dub_file_ids,
        "created_at": v.created_at,
    }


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
        item["versions"] = [_version_to_item(v) for v in versions]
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
    """Get one lesson with chapter path (breadcrumb) and its 语言版本 list."""
    db = get_db()
    c = db.get_course_lesson(lesson_id)
    if not c:
        raise HTTPException(status_code=404, detail="课节不存在")
    path = db.get_course_chapter_path(c.chapter_id)
    out = _lesson_to_item(c, db.list_lesson_versions(lesson_id))
    out["chapter_path"] = [{"id": p.id, "name": p.name} for p in path]
    return out


@router.get("/lessons/{lesson_id}/versions")
async def list_lesson_versions(lesson_id: str):
    """List 语言版本 of a lesson (原始版本 = 课程默认语言那条)."""
    db = get_db()
    if not db.get_course_lesson(lesson_id):
        raise HTTPException(status_code=404, detail="课节不存在")
    return {"versions": [_version_to_item(v) for v in db.list_lesson_versions(lesson_id)]}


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


# ============== 课节转换：翻译成目标语言并生成字幕/歌词 ==============

class ConvertLessonRequest(BaseModel):
    target_language: str
    provider_id: Optional[str] = None
    model_id: Optional[str] = None
    bilingual: bool = True  # 生成「原文 + 译文」的双语文件
    dubbed: bool = False  # 同时生成目标语言配音：按说话人克隆原音色逐句合成
    keep_background: bool = True  # 配音时保留背景音乐/音效（demucs 分离人声后再混音）


def _check_cancelled(state) -> None:
    checker = getattr(state, "check_cancelled", None)
    if callable(checker):
        checker()


def _resolve_translate_model(db, provider_id: Optional[str], model_id: Optional[str]):
    """定位翻译用的大模型；未指定时取第一个提供方的第一个模型。"""
    if provider_id:
        provider = db.get_llm_provider(provider_id)
        if not provider:
            raise HTTPException(status_code=404, detail="大模型提供方不存在")
    else:
        providers = db.list_llm_providers()
        if not providers:
            raise HTTPException(status_code=400, detail="未配置大模型提供方，请先在设置中添加")
        provider = providers[0]

    try:
        models = json.loads(provider.models_json) if provider.models_json else []
    except (TypeError, ValueError):
        models = []
    model_ids = [m.get("id") for m in models if isinstance(m, dict) and m.get("id")]
    if model_id:
        if model_id not in model_ids:
            raise HTTPException(status_code=400, detail=f"大模型中没有该模型: {model_id}")
        return provider, model_id
    if not model_ids:
        raise HTTPException(status_code=400, detail="该大模型没有可用模型，请先拉取模型列表")
    return provider, model_ids[0]


def _find_active_convert_task(db, lesson_id: str) -> Optional[dict]:
    """找该课节正在排队/执行的转换任务，避免同一课节并发转换。"""
    matches = [
        task
        for task in db.list_offline_tasks(
            statuses=["pending", "processing"], task_type="lesson_convert"
        )
        if (task.get("payload") or {}).get("lesson_id") == lesson_id
    ]
    if not matches:
        return None
    # 排队中的任务优先返回，便于同语言重复提交时复用同一个 task_id
    return next((task for task in matches if task.get("status") == "pending"), matches[0])


def _read_source_cues(db, file_id: str) -> List[dict]:
    """把已关联的字幕/歌词读成 [{start, end, text}]，读不到时返回空列表。"""
    file = db.get_file(file_id)
    if not file:
        return []
    path = db.get_full_file_path(file.file_path)
    if not path.exists():
        return []
    content = path.read_text(encoding="utf-8", errors="replace")

    if path.suffix.lower() == ".srt":
        return [
            {"start": c["start"], "end": c["end"], "text": c["text"]}
            for c in parse_srt_cues(content)
            if c["text"]
        ]

    # LRC 只有行首时间，结束时间按下一行推算
    lines = parse_lrc(content)
    cues: List[dict] = []
    for idx, item in enumerate(lines):
        start = float(item.get("time") or 0.0)
        if idx + 1 < len(lines):
            end = max(start + 0.01, float(lines[idx + 1].get("time") or start) - 0.001)
        else:
            end = start + 5.0
        text = (item.get("text") or "").strip()
        if text:
            cues.append({"start": start, "end": end, "text": text})
    return cues


def _pick_source_file(db, file_ids: Optional[List[str]], media_id: str) -> Optional[str]:
    """挑这次转换的原文文件：跳过转换产物，优先与当前媒体对应，其次课节唯一的那份。"""
    sources = []
    for fid in file_ids or []:
        record = db.get_file(fid)
        if not record or (record.metadata or {}).get("converted"):
            continue
        sources.append(record)
    for record in sources:
        if record.ref_id == media_id:
            return record.id
    return sources[0].id if len(sources) == 1 else None


def _segments_to_cues(segments: Optional[List[dict]]) -> List[dict]:
    """识别结果段落转成待翻译的 cue。"""
    cues: List[dict] = []
    for seg in segments or []:
        text = (seg.get("text") or "").strip()
        if not text:
            continue
        start = float(seg.get("start") or 0.0)
        end = float(seg.get("end") or start)
        cues.append({"start": start, "end": max(end, start + 0.01), "text": text})
    return cues


# 译文缺失容忍度：超过这个比例就认为模型没按格式返回，宁可不产出也不写「原文副本」
_MAX_EMPTY_TRANSLATION_RATIO = 0.3


def _translation_usable(translated: List[str]) -> bool:
    """空译文占比不超过阈值才算有效翻译。"""
    if not translated:
        return False
    empty = sum(1 for t in translated if not (t or "").strip())
    return empty <= len(translated) * _MAX_EMPTY_TRANSLATION_RATIO


def _translate_cues(
    provider,
    model_id: str,
    lang_code: str,
    cues: List[dict],
    on_batch=None,
    check_cancelled=None,
) -> List[str]:
    """逐批翻译 cue 文本，返回与 cues 等长的译文列表。"""
    batch_size = translate.TRANSLATE_BATCH_SIZE
    translated = [""] * len(cues)
    total = len(cues)
    for i in range(0, total, batch_size):
        # 翻译是逐批的 HTTP 调用，长视频会拖很久；每批前响应一次取消
        if callable(check_cancelled):
            check_cancelled()
        batch = cues[i : i + batch_size]
        # 大模型调用自带 RPM 限流 + 失败重试，重试等待期间也响应取消
        out = translate.translate_lines(
            provider,
            model_id,
            lang_code,
            [c["text"] for c in batch],
            cancel_check=check_cancelled,
        )
        for j in range(len(batch)):
            translated[i + j] = (out[j] if j < len(out) else "").strip()
        if callable(on_batch):
            on_batch(min(i + batch_size, total), total)
    return translated


def _write_cues_file(
    out_path: Path, cues: List[dict], translated: List[str], ext: str, bilingual: bool
) -> None:
    """按 SRT/LRC 写出转换结果；双语时 SRT 两行一条，LRC 用「 / 」拼在一行。"""
    from api.router.asr import format_lrc_timestamp, format_timestamp

    def _text(original: str, target: str) -> str:
        if not bilingual:
            return target or original
        if original and target:
            return f"{original}\n{target}" if ext == ".srt" else f"{original} / {target}"
        return original or target

    with open(out_path, "w", encoding="utf-8") as f:
        if ext == ".srt":
            for idx, (cue, target) in enumerate(zip(cues, translated), 1):
                f.write(f"{idx}\n")
                f.write(f"{format_timestamp(cue['start'])} --> {format_timestamp(cue['end'])}\n")
                f.write(f"{_text(cue['text'], target)}\n\n")
        else:
            for cue, target in zip(cues, translated):
                f.write(f"[{format_lrc_timestamp(cue['start'])}]{_text(cue['text'], target)}\n")


def _write_converted_file(
    db, media, cues: List[dict], translated: List[str], lang_code: str, bilingual: bool
) -> FileRecord:
    """把译文写成字幕(.srt)/歌词(.lrc) 文件并入文件库，返回文件记录。"""
    is_video = media.file_type == "video"
    ext = ".srt" if is_video else ".lrc"
    stem = Path(media.original_filename).stem
    filename = f"{stem}_{lang_code}{'_bilingual' if bilingual else ''}{ext}"

    with tempfile.TemporaryDirectory() as temp_dir:
        out_path = Path(temp_dir) / filename
        _write_cues_file(out_path, cues, translated, ext, bilingual)
        return db.add_file(
            source_path=str(out_path),
            original_filename=filename,
            file_type="subtitles" if is_video else "lyrics",
            file_category="convert",
            ref_id=media.id,
            folder_id=media.folder_id,  # 跟随媒体所在目录（课程目录）
            # 打标后再次转换不会把译文当成原文
            metadata={"converted": True, "language": lang_code, "bilingual": bilingual},
        )


def _recognize_media(state, media, is_video: bool):
    """媒体没有原文字幕/歌词时先跑一次识别，返回 (cues, 新生成的原文文件 id)。"""
    from api.router.asr import RecognizeRequest, _run_offline_job

    local = ChildState(state, message_prefix=f"识别 {media.original_filename}：")
    _run_offline_job(
        local,
        media.id,
        RecognizeRequest(generate_subtitle=is_video, generate_lyrics=not is_video),
        is_video,
    )
    if local.get("status") != "completed":
        raise RuntimeError(local.get("error") or "识别失败")
    result = local.get("result") or {}
    cues = _segments_to_cues(result.get("segments"))
    original_id = result.get("subtitle_file_id" if is_video else "lyrics_file_id")
    return cues, original_id


def _build_media_dub(
    state,
    db,
    media,
    cues: List[dict],
    translated: List[str],
    lang_code: str,
    keep_background: bool = True,
) -> List[str]:
    """给一个媒体生成目标语言配音，返回产出文件 id（混音版在前）。"""
    from api.tts.course_dub import build_dub_audio, build_dubbed_media

    name = media.original_filename

    def _progress(text: str) -> None:
        state["message"] = f"{text}（{name}）"

    audio_file, suspects = build_dub_audio(
        db,
        media,
        cues,
        translated,
        lang_code,
        on_progress=_progress,
        check_cancelled=lambda: _check_cancelled(state),
    )
    if not audio_file:
        return [], []

    state["message"] = f"正在合成配音视频（保留背景音）…（{name}）"
    mixed = build_dubbed_media(
        db, media, audio_file, lang_code, keep_background=keep_background
    )
    # 混音版放前面：播放时优先用它（纯配音音轨也留着，方便单独取用）
    ids = [mixed.id] if mixed else []
    ids.append(audio_file.id)
    return ids, suspects


def _run_convert_job(state: dict, payload: dict) -> None:
    """课节转换：复用原文字幕/歌词（或先识别）→ 翻译 → 写入目标语言版本。"""
    db = get_db()
    lesson_id = payload["lesson_id"]
    target_language = normalize_code(payload.get("target_language")) or ""
    if target_language not in CONVERTIBLE_CODES:
        state["status"] = "failed"
        state["error"] = f"不支持的目标语言: {target_language}"
        return
    lang_code = target_language
    bilingual = bool(payload.get("bilingual", True))
    # 配音要逐句克隆合成，比字幕慢一个量级，只有明确要求时才做
    dubbed = bool(payload.get("dubbed", False))
    # 保留原媒体的背景音乐/音效（人声分离后只替换人声）
    keep_background = bool(payload.get("keep_background", True))

    lesson = db.get_course_lesson(lesson_id)
    if not lesson:
        state["status"] = "failed"
        state["error"] = "课节不存在"
        return
    media_files = [f for f in (db.get_file(fid) for fid in (lesson.media_file_ids or [])) if f]
    if not media_files:
        state["status"] = "failed"
        state["error"] = "课节没有媒体文件，无法转换"
        return

    try:
        provider, model_id = _resolve_translate_model(
            db, payload.get("provider_id"), payload.get("model_id")
        )
    except HTTPException as e:
        state["status"] = "failed"
        state["error"] = str(e.detail)
        return

    state["status"] = "processing"
    state["total"] = len(media_files)
    # 识别产出的原文字幕/歌词要挂回课节的原文版本；转换产物只进目标语言版本
    original_generated: dict = {"subtitle": [], "lyrics": []}
    converted: dict = {"subtitle": [], "lyrics": [], "dub": []}
    # 配音时检测到的「疑似换人/两人重叠」句子，给人工复核用
    dub_suspects: List[str] = []
    errors: List[str] = []

    def _attach() -> None:
        """写入语言版本；中途失败也保留已完成的部分。"""
        if original_generated["subtitle"] or original_generated["lyrics"]:
            current = db.get_course_lesson(lesson_id)
            if current:
                subs = list(
                    dict.fromkeys(
                        [*(current.subtitle_file_ids or []), *original_generated["subtitle"]]
                    )
                )
                lyrs = list(
                    dict.fromkeys([*(current.lyrics_file_ids or []), *original_generated["lyrics"]])
                )
                db.update_course_lesson(
                    lesson_id, subtitle_file_ids=subs, lyrics_file_ids=lyrs
                )
        version = None
        if converted["subtitle"] or converted["lyrics"] or converted["dub"]:
            # 同语言再转换就覆盖那一行，不重复堆积文件
            version = db.upsert_lesson_version(
                lesson_id,
                target_language,
                subtitle_file_ids=converted["subtitle"],
                lyrics_file_ids=converted["lyrics"],
                dub_file_ids=converted["dub"],
                replace=True,
            )
        state["result"] = {
            "subtitle_file_ids": converted["subtitle"],
            "lyrics_file_ids": converted["lyrics"],
            "dub_file_ids": converted["dub"],
            "dub_suspects": dub_suspects,
            "original_subtitle_file_ids": original_generated["subtitle"],
            "original_lyrics_file_ids": original_generated["lyrics"],
            "version": _version_to_item(version) if version else None,
            "errors": errors,
        }

    try:
        for idx, media in enumerate(media_files):
            _check_cancelled(state)
            is_video = media.file_type == "video"
            label = f"第 {idx + 1}/{len(media_files)} 个媒体"
            state["done"] = idx
            state["progress"] = round(idx / len(media_files) * 100, 1)
            try:
                # 课节已有原文字幕/歌词时直接翻译，省掉一次分钟级的识别
                original_ids = (
                    lesson.subtitle_file_ids if is_video else lesson.lyrics_file_ids
                )
                source_id = _pick_source_file(db, original_ids, media.id)
                cues = _read_source_cues(db, source_id) if source_id else []
                if not cues:
                    state["message"] = f"正在识别{label}…（{media.original_filename}）"
                    cues, original_id = _recognize_media(state, media, is_video)
                    _check_cancelled(state)
                    if original_id:
                        original_generated["subtitle" if is_video else "lyrics"].append(original_id)
                if not cues:
                    errors.append(f"{media.original_filename}: 没有可翻译的字幕/歌词内容")
                    continue

                state["message"] = f"正在翻译{label}…（{media.original_filename}）"
                name = media.original_filename

                def _on_batch(done: int, total: int, _label=label, _name=name) -> None:
                    state["message"] = f"正在翻译{_label} {done}/{total} 句…（{_name}）"

                translated = _translate_cues(
                    provider,
                    model_id,
                    lang_code,
                    cues,
                    _on_batch,
                    check_cancelled=lambda: _check_cancelled(state),
                )
                if not _translation_usable(translated):
                    empty = sum(1 for t in translated if not t.strip())
                    raise RuntimeError(
                        f"翻译结果异常：{empty}/{len(translated)} 句为空，未写入该语言版本"
                    )
                record = _write_converted_file(
                    db, media, cues, translated, lang_code, bilingual
                )
                converted["subtitle" if is_video else "lyrics"].append(record.id)

                if dubbed:
                    state["message"] = (
                        f"正在生成配音{label}…（{media.original_filename}）"
                    )
                    dub_ids, dub_findings = _build_media_dub(
                        state,
                        db,
                        media,
                        cues,
                        translated,
                        lang_code,
                        keep_background=keep_background,
                    )
                    converted["dub"].extend(dub_ids)
                    dub_suspects.extend(dub_findings)
            except TaskCancelled:
                raise
            except Exception as e:
                logger.exception(f"课节转换失败：媒体 {media.id}")
                errors.append(f"{media.original_filename}: {str(e) or e.__class__.__name__}")
    except TaskCancelled:
        raise
    finally:
        _attach()

    state["done"] = len(media_files)
    state["progress"] = 100.0
    if converted["subtitle"] or converted["lyrics"] or converted["dub"]:
        parts = []
        if converted["subtitle"]:
            parts.append(f"{len(converted['subtitle'])} 条字幕")
        if converted["lyrics"]:
            parts.append(f"{len(converted['lyrics'])} 条歌词")
        if converted["dub"]:
            parts.append(f"{len(converted['dub'])} 个配音")
        state["status"] = "completed"
        state["message"] = f"已生成 {language_label(target_language)} 版本的 {'、'.join(parts)}"
        if errors:
            state["message"] += f"（{len(errors)} 个失败）"
    else:
        state["status"] = "failed"
        state["error"] = "；".join(errors) or "未能生成目标语言字幕/歌词"
        state["message"] = "转换失败"


@router.post("/lessons/{lesson_id}/convert")
async def convert_lesson(lesson_id: str, req: ConvertLessonRequest):
    """把课节媒体翻译成目标语言，生成字幕(.srt)或歌词(.lrc)并写入语言版本。

    识别与翻译都是分钟级，接口只登记离线任务并立即返回 task_id，
    进度用 GET /api/offline-tasks/{task_id} 轮询。同一课节同时只允许一个转换任务：
    同语言重复提交会直接返回排队中的 task_id，换语言则 409。
    """
    db = get_db()
    lesson = db.get_course_lesson(lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="课节不存在")
    # 兼容旧的「语言名」请求（Chinese），统一成语言代码
    target_language = normalize_code(req.target_language) or ""
    if target_language not in CONVERTIBLE_CODES:
        raise HTTPException(status_code=400, detail=f"不支持的目标语言: {req.target_language}")
    if not (lesson.media_file_ids or []):
        raise HTTPException(status_code=400, detail="课节没有媒体文件，无法转换")

    source_language = normalize_code(lesson.language)
    if not source_language:
        course = db.get_course(lesson.course_id)
        source_language = normalize_code(course.language) if course else None
    if source_language and source_language == target_language:
        raise HTTPException(
            status_code=400, detail="目标语言与课节原始语言相同，请选择其他语言"
        )

    # 同一课节同时只跑一个转换任务：识别与写版本都按整节课做，并发会互相覆盖
    active = _find_active_convert_task(db, lesson_id)
    if active:
        if normalize_code((active.get("payload") or {}).get("target_language")) == target_language:
            # 同语言重复提交就直接复用排队中的任务，前端继续轮询同一个 task_id
            return {
                "task_id": active["id"],
                "status": active["status"],
                "lesson_id": lesson_id,
                "reused": True,
            }
        raise HTTPException(
            status_code=409,
            detail="该课节已有转换任务在进行中，请等它完成后再转换其他语言",
        )

    # 入队前先确认大模型可用，避免任务排到后台才失败
    provider, model_id = _resolve_translate_model(db, req.provider_id, req.model_id)

    task = enqueue_task(
        "lesson_convert",
        f"课节转换 · {lesson.name} → {language_label(target_language)}",
        payload={
            "lesson_id": lesson_id,
            "target_language": target_language,
            "provider_id": provider.id,
            "model_id": model_id,
            "bilingual": req.bilingual,
            "dubbed": req.dubbed,
            "keep_background": req.keep_background,
        },
    )
    return {"task_id": task["id"], "status": "pending", "lesson_id": lesson_id}
