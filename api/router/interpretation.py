"""
解读 / 提问接口（按课节）。

逐句解读与用户提问共用 ``interpretation_items`` 一张表，靠 ``category`` 区分
（``interpretation`` / ``qa``），靠 ``language`` 区分语言版本与回答语言。
真正的大模型调用交给离线任务队列，路由只做校验、入队与查询。
"""

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from api.auth import has_permission, require_permission
from api.db.accounts import UserRecord
from api.db.file_manager import get_db
from api.interpretation import (
    get_sentences_for_lesson,
    item_to_dict,
    require_llm_provider,
    resolve_language,
)
from api.languages import normalize_code
from api.offline_task_manager import enqueue_task

router = APIRouter(prefix="/api/interpretation", tags=["interpretation"])


class InterpretTaskRequest(BaseModel):
    provider_id: str
    model_id: str
    sentence_index: int
    # 要解读的语言版本；不传即课节原文版本
    language: Optional[str] = None
    priority: int = 0


class AddQATaskRequest(BaseModel):
    provider_id: str
    model_id: str
    question: str
    sentence_index: Optional[int] = None
    # 提问时所在的字幕语言版本（决定句子索引口径）
    language: Optional[str] = None
    # 回答语言；不传取当前账号的默认语言
    answer_language: Optional[str] = None
    priority: int = 0


class UpdateInterpretationItemRequest(BaseModel):
    question: Optional[str] = None
    answer: Optional[str] = None


def _load_lesson(db, lesson_id: str):
    lesson = db.get_course_lesson(lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="课节不存在")
    return lesson


def _require_sentences(lesson, sentences) -> None:
    if not sentences:
        raise HTTPException(status_code=400, detail="该语言版本暂无字幕或歌词，无法解读")


@router.get("/lessons/{lesson_id}/sentences")
async def get_sentences(
    lesson_id: str,
    language: Optional[str] = None,
    _: UserRecord = Depends(require_permission("view")),
):
    """Get parsed sentences; ``language`` picks a 语言版本 (default 原文)."""
    db = get_db()
    lesson = _load_lesson(db, lesson_id)
    return {
        "sentences": get_sentences_for_lesson(db, lesson, language),
        "language": resolve_language(lesson, language),
    }


@router.get("/lessons/{lesson_id}/items")
async def list_interpretation_items(
    lesson_id: str,
    language: Optional[str] = None,
    _: UserRecord = Depends(require_permission("view")),
):
    """List 逐句解读 + 用户提问；``language`` 只过滤解读，提问始终返回。"""
    db = get_db()
    _load_lesson(db, lesson_id)
    target = normalize_code(language) if language is not None else None
    items = db.list_interpretation_items(lesson_id, target)
    return {"items": [item_to_dict(i) for i in items]}


@router.patch("/lessons/{lesson_id}/items/{item_id}")
async def update_interpretation_item(
    lesson_id: str,
    item_id: str,
    req: UpdateInterpretationItemRequest,
    _: UserRecord = Depends(require_permission("edit")),
):
    """Edit the stored text of one item (普通用户/高级用户不可用)."""
    db = get_db()
    _load_lesson(db, lesson_id)
    if req.question is None and req.answer is None:
        raise HTTPException(status_code=400, detail="请提供 question 或 answer")
    item = db.update_interpretation_item(
        lesson_id=lesson_id,
        item_id=item_id,
        question=req.question,
        answer=req.answer,
    )
    if not item:
        raise HTTPException(status_code=404, detail="解读项不存在")
    return item_to_dict(item)


@router.delete("/lessons/{lesson_id}/items/{item_id}")
async def delete_interpretation_item(
    lesson_id: str,
    item_id: str,
    user: UserRecord = Depends(require_permission("ask")),
):
    """Delete one item.

    系统管理员及以上（有 ``edit``）可删任意条目；高级用户只能删自己提的问答，
    问题与回答同属一条记录，删掉即一起删除。
    """
    db = get_db()
    _load_lesson(db, lesson_id)
    item = db.get_interpretation_item(lesson_id, item_id)
    if not item:
        raise HTTPException(status_code=404, detail="解读项不存在")
    if not has_permission(user.role, "edit"):
        if item.category != "qa":
            raise HTTPException(status_code=403, detail="只能删除自己的提问")
        if not item.user_id or item.user_id != user.id:
            raise HTTPException(status_code=403, detail="只能删除自己的提问")
    if not db.delete_interpretation_item(lesson_id, item_id):
        raise HTTPException(status_code=404, detail="解读项不存在")
    return {"ok": True}


@router.post("/lessons/{lesson_id}/interpret/tasks")
async def enqueue_interpret_sentence(
    lesson_id: str,
    req: InterpretTaskRequest,
    user: UserRecord = Depends(require_permission("interpret")),
):
    """逐句解读 / 重新生成：一次一句，按所选语言版本出对应语言的解读。"""
    db = get_db()
    lesson = _load_lesson(db, lesson_id)
    if not db.get_course(lesson.course_id):
        raise HTTPException(status_code=404, detail="课程不存在")
    require_llm_provider(db, req.provider_id, req.model_id)
    target_language = resolve_language(lesson, req.language)
    sentences = get_sentences_for_lesson(db, lesson, target_language)
    _require_sentences(lesson, sentences)
    if req.sentence_index < 0 or req.sentence_index >= len(sentences):
        raise HTTPException(status_code=400, detail="句子索引无效")
    task = enqueue_task(
        "interpret",
        f"逐句解读 · {lesson.name} · 第 {req.sentence_index + 1} 句",
        payload={
            "lesson_id": lesson_id,
            "provider_id": req.provider_id,
            "model_id": req.model_id,
            "sentence_index": req.sentence_index,
            "language": target_language,
            "user_id": user.id,
        },
        priority=req.priority,
    )
    return {"task_id": task["id"], "status": "pending"}


@router.post("/lessons/{lesson_id}/qa/tasks")
async def enqueue_interpret_qa(
    lesson_id: str,
    req: AddQATaskRequest,
    user: UserRecord = Depends(require_permission("ask")),
):
    """用户提问：回答语言默认取账号默认语言，也可由前端临时指定。"""
    db = get_db()
    lesson = _load_lesson(db, lesson_id)
    if not db.get_course(lesson.course_id):
        raise HTTPException(status_code=404, detail="课程不存在")
    require_llm_provider(db, req.provider_id, req.model_id)
    question = req.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="问题不能为空")
    answer_language = normalize_code(req.answer_language) or user.default_language or "zh"
    task = enqueue_task(
        "interpret_qa",
        f"解读问答 · {lesson.name}",
        payload={
            "lesson_id": lesson_id,
            "provider_id": req.provider_id,
            "model_id": req.model_id,
            "question": question,
            "sentence_index": req.sentence_index,
            "language": normalize_code(req.language),
            "answer_language": answer_language,
            "user_id": user.id,
        },
        priority=req.priority,
    )
    return {"task_id": task["id"], "status": "pending"}
