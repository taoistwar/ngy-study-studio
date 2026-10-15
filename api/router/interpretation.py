"""
Interpretation API: course-based; per-sentence interpretation and Q&A in one table.
"""

import json
from typing import List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import DatabaseManager, get_db
from api.llm.client import chat_completion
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


def _get_sentences_for_course(db, course) -> List[dict]:
    """Load subtitle/lyrics from course and parse to list of {index, time, text}."""
    sub_id = course.subtitle_file_id
    lrc_id = course.lyrics_file_id
    content: Optional[str] = None
    is_srt = False
    if sub_id:
        file_record = db.get_file(sub_id)
        if not file_record:
            return []
        path = DatabaseManager.get_full_file_path(file_record.file_path)
        if not path.exists():
            return []
        content = path.read_text(encoding="utf-8", errors="replace")
        is_srt = (path.suffix or "").lower() == ".srt"
    elif lrc_id:
        file_record = db.get_file(lrc_id)
        if not file_record:
            return []
        path = DatabaseManager.get_full_file_path(file_record.file_path)
        if not path.exists():
            return []
        content = path.read_text(encoding="utf-8", errors="replace")
        is_srt = False
    else:
        return []
    if not content:
        return []
    if is_srt:
        parsed = parse_srt(content)
    else:
        parsed = parse_lrc(content)
    return [{"index": i, "time": p["time"], "text": p["text"]} for i, p in enumerate(parsed)]


@router.get("/courses/{course_id}/sentences")
async def get_sentences(course_id: str):
    """Get parsed sentences (from course subtitle/lyrics) for the course."""
    db = get_db()
    course = db.get_course(course_id)
    if not course:
        raise HTTPException(status_code=404, detail="课程不存在")
    sentences = _get_sentences_for_course(db, course)
    return {"sentences": sentences}


@router.post("/courses/{course_id}/interpret")
async def interpret_sentence(course_id: str, req: InterpretSentenceRequest):
    """
    Interpret one sentence: build prompt from course set name/intro, directory, course intro, current sentence and ±5 context; call LLM; save as interpretation item.
    """
    db = get_db()
    course = db.get_course(course_id)
    if not course:
        raise HTTPException(status_code=404, detail="课程不存在")
    course_set = db.get_course_set(course.course_set_id)
    if not course_set:
        raise HTTPException(status_code=404, detail="课程集不存在")
    dir_path = db.get_course_directory_path(course.directory_id)
    dir_names = " / ".join(p.name for p in dir_path) if dir_path else ""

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

    sentences = _get_sentences_for_course(db, course)
    if req.sentence_index < 0 or req.sentence_index >= len(sentences):
        raise HTTPException(status_code=400, detail="句子索引无效")
    sent = sentences[req.sentence_index]
    prev_5 = sentences[max(0, req.sentence_index - 5) : req.sentence_index]
    next_5 = sentences[req.sentence_index + 1 : req.sentence_index + 6]
    prev_text = "\n".join(s["text"] for s in prev_5)
    next_text = "\n".join(s["text"] for s in next_5)

    user_content = f"""课程集：{course_set.name}
{course_set.introduction or ''}

所属目录：{dir_names or '（无）'}

课程介绍：{course.introduction or '（无）'}

请对下面这句话进行解读（结合课程背景和上下文）。

前文（前几句）：
{prev_text or '（无）'}

待解读的句子：
{sent['text']}

后文（后几句）：
{next_text or '（无）'}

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

    db.delete_interpretation_items_by_sentence(course_id, req.sentence_index)
    item = db.add_interpretation_item(
        course_id=course_id,
        category="interpretation",
        question=user_content,
        answer=result,
        sentence_index=req.sentence_index,
        sentence_text=sent["text"],
        start_time=sent["time"],
    )
    return {
        "id": item.id,
        "course_id": item.course_id,
        "category": item.category,
        "sentence_index": item.sentence_index,
        "sentence_text": item.sentence_text,
        "start_time": item.start_time,
        "question": item.question,
        "answer": item.answer,
        "created_at": item.created_at,
    }


@router.get("/courses/{course_id}/items")
async def list_interpretation_items(course_id: str):
    """List all interpretation items for a course (interpretation + qa)."""
    db = get_db()
    course = db.get_course(course_id)
    if not course:
        raise HTTPException(status_code=404, detail="课程不存在")
    items = db.list_interpretation_items(course_id)
    return {
        "items": [
            {
                "id": i.id,
                "course_id": i.course_id,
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


@router.patch("/courses/{course_id}/items/{item_id}")
async def update_interpretation_item(course_id: str, item_id: str, req: UpdateInterpretationItemRequest):
    """Update interpretation item (question and/or answer)."""
    db = get_db()
    if not db.get_course(course_id):
        raise HTTPException(status_code=404, detail="课程不存在")
    if req.question is None and req.answer is None:
        raise HTTPException(status_code=400, detail="请提供 question 或 answer")
    item = db.update_interpretation_item(
        course_id=course_id,
        item_id=item_id,
        question=req.question,
        answer=req.answer,
    )
    if not item:
        raise HTTPException(status_code=404, detail="解读项不存在")
    return {
        "id": item.id,
        "course_id": item.course_id,
        "category": item.category,
        "sentence_index": item.sentence_index,
        "sentence_text": item.sentence_text,
        "start_time": item.start_time,
        "question": item.question,
        "answer": item.answer,
        "created_at": item.created_at,
    }


@router.delete("/courses/{course_id}/items/{item_id}")
async def delete_interpretation_item(course_id: str, item_id: str):
    """Delete interpretation item by id."""
    db = get_db()
    if not db.get_course(course_id):
        raise HTTPException(status_code=404, detail="课程不存在")
    ok = db.delete_interpretation_item(course_id, item_id)
    if not ok:
        raise HTTPException(status_code=404, detail="解读项不存在")
    return {"ok": True}


@router.post("/courses/{course_id}/qa")
async def add_qa(course_id: str, req: AddQARequest):
    """Add a Q&A: send user question to LLM, save as item with category=qa."""
    db = get_db()
    course = db.get_course(course_id)
    if not course:
        raise HTTPException(status_code=404, detail="课程不存在")
    course_set = db.get_course_set(course.course_set_id)
    if not course_set:
        raise HTTPException(status_code=404, detail="课程集不存在")
    dir_path = db.get_course_directory_path(course.directory_id)
    dir_names = " / ".join(p.name for p in dir_path) if dir_path else ""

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

    context = f"\n课程集：{course_set.name}\n课程介绍：{course.introduction or ''}\n目录：{dir_names or '（无）'}"
    if req.sentence_index is not None:
        sentences = _get_sentences_for_course(db, course)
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
        course_id=course_id,
        category="qa",
        question=req.question,
        answer=answer,
        sentence_index=req.sentence_index,
    )
    return {
        "id": item.id,
        "course_id": item.course_id,
        "category": item.category,
        "sentence_index": item.sentence_index,
        "sentence_text": item.sentence_text,
        "start_time": item.start_time,
        "question": item.question,
        "answer": item.answer,
        "created_at": item.created_at,
    }
