"""
Interpretation API: lesson-based; per-sentence interpretation and Q&A in one table.
"""

import json
from typing import List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import DatabaseManager, get_db
from api.llm.client import chat_completion
from api.offline_task_manager import TaskCancelled, enqueue_task
from api.utils.subtitle_parser import parse_lrc, parse_srt

router = APIRouter(prefix="/api/interpretation", tags=["interpretation"])


class InterpretSentenceRequest(BaseModel):
    provider_id: str
    model_id: str
    sentence_index: int


class UpdateInterpretationItemRequest(BaseModel):
    question: Optional[str] = None
    answer: Optional[str] = None


class AddQARequest(BaseModel):
    provider_id: str
    model_id: str
    question: str
    sentence_index: Optional[int] = None


def _load_sentences_from_file(db, file_id: Optional[str]) -> List[dict]:
    """Parse one subtitle/lyrics file into [{index, time, text}]."""
    if not file_id:
        return []
    file_record = db.get_file(file_id)
    if not file_record:
        return []
    path = DatabaseManager.get_full_file_path(file_record.file_path)
    if not path.exists():
        return []
    content = path.read_text(encoding="utf-8", errors="replace")
    if not content:
        return []
    if (path.suffix or "").lower() == ".srt":
        parsed = parse_srt(content)
    else:
        parsed = parse_lrc(content)
    return [
        {"index": i, "time": p["time"], "text": p["text"]} for i, p in enumerate(parsed)
    ]


def _get_sentences_for_lesson(
    db, lesson, language: Optional[str] = None
) -> List[dict]:
    """Load sentences of one 语言版本; default is the 原始版本 (lesson subtitle/lyrics)."""
    if language:
        version = db.get_lesson_version(lesson.id, language)
        if not version:
            return []
        file_id = next(iter([*version.subtitle_file_ids, *version.lyrics_file_ids]), None)
        return _load_sentences_from_file(db, file_id)
    return _load_sentences_from_file(db, lesson.subtitle_file_id or lesson.lyrics_file_id)


@router.get("/lessons/{lesson_id}/sentences")
async def get_sentences(lesson_id: str, language: Optional[str] = None):
    """Get parsed sentences for the lesson; ``language`` picks a 语言版本 (default 原始版本)."""
    db = get_db()
    lesson = db.get_course_lesson(lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="课节不存在")
    sentences = _get_sentences_for_lesson(db, lesson, language)
    return {"sentences": sentences}


@router.post("/lessons/{lesson_id}/interpret")
async def interpret_sentence(lesson_id: str, req: InterpretSentenceRequest):
    """
    Interpret one sentence: build prompt from course name/intro, chapter, lesson intro, current sentence and ±5 context; call LLM; save as interpretation item.
    """
    db = get_db()
    lesson = db.get_course_lesson(lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="课节不存在")
    course = db.get_course(lesson.course_id)
    if not course:
        raise HTTPException(status_code=404, detail="课程不存在")
    chapter_path = db.get_course_chapter_path(lesson.chapter_id)
    chapter_names = " / ".join(p.name for p in chapter_path) if chapter_path else ""

    provider = db.get_llm_provider(req.provider_id)
    if not provider:
        raise HTTPException(status_code=404, detail="大模型提供方不存在")
    models = []
    try:
        models = json.loads(provider.models_json) if provider.models_json else []
    except Exception:
        pass
    model_obj = next((m for m in models if m.get("id") == req.model_id), None)
    if not model_obj:
        raise HTTPException(status_code=400, detail="未找到指定模型")

    sentences = _get_sentences_for_lesson(db, lesson)
    if req.sentence_index < 0 or req.sentence_index >= len(sentences):
        raise HTTPException(status_code=400, detail="句子索引无效")
    sent = sentences[req.sentence_index]
    prev_5 = sentences[max(0, req.sentence_index - 5) : req.sentence_index]
    next_5 = sentences[req.sentence_index + 1 : req.sentence_index + 6]
    prev_text = "\n".join(s["text"] for s in prev_5)
    next_text = "\n".join(s["text"] for s in next_5)

    user_content = f"""课程：{course.name}
{course.introduction or ""}

所属章节：{chapter_names or "（无）"}

课节介绍：{lesson.introduction or "（无）"}

请对下面这句话进行解读（结合课程背景和上下文）。

前文（前几句）：
{prev_text or "（无）"}

待解读的句子：
{sent["text"]}

后文（后几句）：
{next_text or "（无）"}

请直接给出对「待解读的句子」的解读内容，不要重复整句。"""

    try:
        result = chat_completion(
            base_url=provider.base_url,
            api_key=provider.api_key,
            model=req.model_id,
            messages=[{"role": "user", "content": user_content}],
            max_tokens=1024,
            temperature=0.5,
        )
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"大模型调用失败: {str(e)}")

    db.delete_interpretation_items_by_sentence(lesson_id, req.sentence_index)
    item = db.add_interpretation_item(
        lesson_id=lesson_id,
        category="interpretation",
        question=user_content,
        answer=result,
        sentence_index=req.sentence_index,
        sentence_text=sent["text"],
        start_time=sent["time"],
    )
    return {
        "id": item.id,
        "lesson_id": item.lesson_id,
        "category": item.category,
        "sentence_index": item.sentence_index,
        "sentence_text": item.sentence_text,
        "start_time": item.start_time,
        "question": item.question,
        "answer": item.answer,
        "created_at": item.created_at,
    }


@router.get("/lessons/{lesson_id}/items")
async def list_interpretation_items(lesson_id: str):
    """List all interpretation items for a lesson (interpretation + qa)."""
    db = get_db()
    lesson = db.get_course_lesson(lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="课节不存在")
    items = db.list_interpretation_items(lesson_id)
    return {
        "items": [
            {
                "id": i.id,
                "lesson_id": i.lesson_id,
                "category": i.category,
                "sentence_index": i.sentence_index,
                "sentence_text": i.sentence_text,
                "start_time": i.start_time,
                "question": i.question,
                "answer": i.answer,
                "created_at": i.created_at,
            }
            for i in items
        ]
    }


@router.patch("/lessons/{lesson_id}/items/{item_id}")
async def update_interpretation_item(
    lesson_id: str, item_id: str, req: UpdateInterpretationItemRequest
):
    """Update interpretation item (question and/or answer)."""
    db = get_db()
    if not db.get_course_lesson(lesson_id):
        raise HTTPException(status_code=404, detail="课节不存在")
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
    return {
        "id": item.id,
        "lesson_id": item.lesson_id,
        "category": item.category,
        "sentence_index": item.sentence_index,
        "sentence_text": item.sentence_text,
        "start_time": item.start_time,
        "question": item.question,
        "answer": item.answer,
        "created_at": item.created_at,
    }


@router.delete("/lessons/{lesson_id}/items/{item_id}")
async def delete_interpretation_item(lesson_id: str, item_id: str):
    """Delete interpretation item by id."""
    db = get_db()
    if not db.get_course_lesson(lesson_id):
        raise HTTPException(status_code=404, detail="课节不存在")
    ok = db.delete_interpretation_item(lesson_id, item_id)
    if not ok:
        raise HTTPException(status_code=404, detail="解读项不存在")
    return {"ok": True}


@router.post("/lessons/{lesson_id}/qa")
async def add_qa(lesson_id: str, req: AddQARequest):
    """Add a Q&A: send user question to LLM, save as item with category=qa."""
    db = get_db()
    lesson = db.get_course_lesson(lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="课节不存在")
    course = db.get_course(lesson.course_id)
    if not course:
        raise HTTPException(status_code=404, detail="课程不存在")
    chapter_path = db.get_course_chapter_path(lesson.chapter_id)
    chapter_names = " / ".join(p.name for p in chapter_path) if chapter_path else ""

    provider = db.get_llm_provider(req.provider_id)
    if not provider:
        raise HTTPException(status_code=404, detail="大模型提供方不存在")
    models = []
    try:
        models = json.loads(provider.models_json) if provider.models_json else []
    except Exception:
        pass
    model_obj = next((m for m in models if m.get("id") == req.model_id), None)
    if not model_obj:
        raise HTTPException(status_code=400, detail="未找到指定模型")

    context = f"\n课程：{course.name}\n课节介绍：{lesson.introduction or ''}\n章节：{chapter_names or '（无）'}"
    if req.sentence_index is not None:
        sentences = _get_sentences_for_lesson(db, lesson)
        if 0 <= req.sentence_index < len(sentences):
            context += f"\n（当前讨论的句子：{sentences[req.sentence_index]['text']}）"
    user_content = f"""{context}

用户追问：{req.question}

请简要回答。"""

    try:
        answer = chat_completion(
            base_url=provider.base_url,
            api_key=provider.api_key,
            model=req.model_id,
            messages=[{"role": "user", "content": user_content}],
            max_tokens=1024,
            temperature=0.5,
        )
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"大模型调用失败: {str(e)}")

    item = db.add_interpretation_item(
        lesson_id=lesson_id,
        category="qa",
        question=req.question,
        answer=answer,
        sentence_index=req.sentence_index,
    )
    return {
        "id": item.id,
        "lesson_id": item.lesson_id,
        "category": item.category,
        "sentence_index": item.sentence_index,
        "sentence_text": item.sentence_text,
        "start_time": item.start_time,
        "question": item.question,
        "answer": item.answer,
        "created_at": item.created_at,
    }


# ============== 解读离线任务 ==============

# 大模型解读/问答同样可能是十几秒到数分钟的长请求，统一交给离线任务队列，
# 前端只拿 task_id 轮询，避免与识别/合成任务并发时互相抢占或撞上请求超时。


class InterpretTaskRequest(InterpretSentenceRequest):
    priority: int = 0


class AddQATaskRequest(AddQARequest):
    priority: int = 0


def _item_to_dict(item) -> dict:
    return {
        "id": item.id,
        "lesson_id": item.lesson_id,
        "category": item.category,
        "sentence_index": item.sentence_index,
        "sentence_text": item.sentence_text,
        "start_time": item.start_time,
        "question": item.question,
        "answer": item.answer,
        "created_at": item.created_at,
    }


def _require_llm_provider(db, provider_id: str, model_id: str):
    provider = db.get_llm_provider(provider_id)
    if not provider:
        raise HTTPException(status_code=404, detail="大模型提供方不存在")
    models = []
    try:
        models = json.loads(provider.models_json) if provider.models_json else []
    except Exception:
        pass
    if not any(m.get("id") == model_id for m in models):
        raise HTTPException(status_code=400, detail="未找到指定模型")
    return provider


def _build_interpret_prompt(db, lesson, sentences, sentence_index: int) -> str:
    course = db.get_course(lesson.course_id)
    if not course:
        raise HTTPException(status_code=404, detail="课程不存在")
    chapter_path = db.get_course_chapter_path(lesson.chapter_id)
    chapter_names = " / ".join(p.name for p in chapter_path) if chapter_path else ""
    sent = sentences[sentence_index]
    prev_5 = sentences[max(0, sentence_index - 5) : sentence_index]
    next_5 = sentences[sentence_index + 1 : sentence_index + 6]
    prev_text = "\n".join(s["text"] for s in prev_5)
    next_text = "\n".join(s["text"] for s in next_5)
    return f"""课程：{course.name}
{course.introduction or ""}

所属章节：{chapter_names or "（无）"}

课节介绍：{lesson.introduction or "（无）"}

请对下面这句话进行解读（结合课程背景和上下文）。

前文（前几句）：
{prev_text or "（无）"}

待解读的句子：
{sent["text"]}

后文（后几句）：
{next_text or "（无）"}

请直接给出对「待解读的句子」的解读内容，不要重复整句。"""


def _check_task_cancelled(state) -> None:
    checker = getattr(state, "check_cancelled", None)
    if callable(checker):
        checker()


def _run_interpret_job(
    state,
    lesson_id: str,
    provider_id: str,
    model_id: str,
    sentence_index: int,
) -> None:
    db = get_db()
    try:
        state["message"] = "正在准备解读上下文…"
        state["total"] = 1
        state["progress"] = 5.0
        _check_task_cancelled(state)
        lesson = db.get_course_lesson(lesson_id)
        if not lesson:
            raise HTTPException(status_code=404, detail="课节不存在")
        provider = _require_llm_provider(db, provider_id, model_id)
        sentences = _get_sentences_for_lesson(db, lesson)
        if sentence_index < 0 or sentence_index >= len(sentences):
            raise HTTPException(status_code=400, detail="句子索引无效")
        user_content = _build_interpret_prompt(db, lesson, sentences, sentence_index)
        sent = sentences[sentence_index]

        _check_task_cancelled(state)
        state["message"] = "正在请求大模型解读…"
        state["progress"] = 30.0
        try:
            answer = chat_completion(
                base_url=provider.base_url,
                api_key=provider.api_key,
                model=model_id,
                messages=[{"role": "user", "content": user_content}],
                max_tokens=1024,
                temperature=0.5,
            )
        except Exception as e:
            raise RuntimeError(f"大模型调用失败: {str(e)}") from e

        _check_task_cancelled(state)
        state["message"] = "正在保存解读结果…"
        state["progress"] = 90.0
        db.delete_interpretation_items_by_sentence(lesson_id, sentence_index)
        item = db.add_interpretation_item(
            lesson_id=lesson_id,
            category="interpretation",
            question=user_content,
            answer=answer,
            sentence_index=sentence_index,
            sentence_text=sent["text"],
            start_time=sent["time"],
        )
        state["result"] = _item_to_dict(item)
        state["done"] = 1
        state["progress"] = 100.0
        state["status"] = "completed"
        state["message"] = "解读完成"
    except TaskCancelled:
        raise
    except HTTPException as e:
        state["status"] = "failed"
        state["error"] = e.detail
        state["message"] = "解读失败"
    except Exception as e:
        state["status"] = "failed"
        state["error"] = str(e)
        state["message"] = "解读失败"


def _run_interpret_qa_job(
    state,
    lesson_id: str,
    provider_id: str,
    model_id: str,
    question: str,
    sentence_index: Optional[int],
) -> None:
    db = get_db()
    try:
        state["message"] = "正在准备问答上下文…"
        state["total"] = 1
        state["progress"] = 5.0
        _check_task_cancelled(state)
        lesson = db.get_course_lesson(lesson_id)
        if not lesson:
            raise HTTPException(status_code=404, detail="课节不存在")
        course = db.get_course(lesson.course_id)
        if not course:
            raise HTTPException(status_code=404, detail="课程不存在")
        provider = _require_llm_provider(db, provider_id, model_id)
        chapter_path = db.get_course_chapter_path(lesson.chapter_id)
        chapter_names = " / ".join(p.name for p in chapter_path) if chapter_path else ""

        context = f"\n课程：{course.name}\n课节介绍：{lesson.introduction or ''}\n章节：{chapter_names or '（无）'}"
        if sentence_index is not None:
            sentences = _get_sentences_for_lesson(db, lesson)
            if 0 <= sentence_index < len(sentences):
                context += f"\n（当前讨论的句子：{sentences[sentence_index]['text']}）"
        user_content = f"""{context}

用户追问：{question}

请简要回答。"""

        _check_task_cancelled(state)
        state["message"] = "正在请求大模型回答…"
        state["progress"] = 30.0
        try:
            answer = chat_completion(
                base_url=provider.base_url,
                api_key=provider.api_key,
                model=model_id,
                messages=[{"role": "user", "content": user_content}],
                max_tokens=1024,
                temperature=0.5,
            )
        except Exception as e:
            raise RuntimeError(f"大模型调用失败: {str(e)}") from e

        _check_task_cancelled(state)
        state["message"] = "正在保存问答结果…"
        state["progress"] = 90.0
        item = db.add_interpretation_item(
            lesson_id=lesson_id,
            category="qa",
            question=question,
            answer=answer,
            sentence_index=sentence_index,
        )
        state["result"] = _item_to_dict(item)
        state["done"] = 1
        state["progress"] = 100.0
        state["status"] = "completed"
        state["message"] = "回答完成"
    except TaskCancelled:
        raise
    except HTTPException as e:
        state["status"] = "failed"
        state["error"] = e.detail
        state["message"] = "问答失败"
    except Exception as e:
        state["status"] = "failed"
        state["error"] = str(e)
        state["message"] = "问答失败"


@router.post("/lessons/{lesson_id}/interpret/tasks")
async def enqueue_interpret_sentence(lesson_id: str, req: InterpretTaskRequest):
    db = get_db()
    lesson = db.get_course_lesson(lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="课节不存在")
    if not db.get_course(lesson.course_id):
        raise HTTPException(status_code=404, detail="课程不存在")
    _require_llm_provider(db, req.provider_id, req.model_id)
    sentences = _get_sentences_for_lesson(db, lesson)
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
        },
        priority=req.priority,
    )
    return {"task_id": task["id"], "status": "pending"}


@router.post("/lessons/{lesson_id}/qa/tasks")
async def enqueue_interpret_qa(lesson_id: str, req: AddQATaskRequest):
    db = get_db()
    lesson = db.get_course_lesson(lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="课节不存在")
    if not db.get_course(lesson.course_id):
        raise HTTPException(status_code=404, detail="课程不存在")
    _require_llm_provider(db, req.provider_id, req.model_id)
    question = req.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="问题不能为空")
    task = enqueue_task(
        "interpret_qa",
        f"解读问答 · {lesson.name}",
        payload={
            "lesson_id": lesson_id,
            "provider_id": req.provider_id,
            "model_id": req.model_id,
            "question": question,
            "sentence_index": req.sentence_index,
        },
        priority=req.priority,
    )
    return {"task_id": task["id"], "status": "pending"}
