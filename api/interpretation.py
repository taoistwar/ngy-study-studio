"""
解读 / 提问的共用逻辑：句子读取、提示词拼装、离线任务执行体。

路由层只做参数校验与权限判断；真正要跑十几秒到几分钟的大模型调用放在这里，
由离线任务队列统一调度（见 ``api.offline_task_handlers``）。
"""

from __future__ import annotations

import json
from typing import List, Optional

from fastapi import HTTPException

from api.db.file_manager import DatabaseManager, get_db
from api.languages import normalize_code
from api.llm.client import chat_with_provider
from api.offline_task_manager import TaskCancelled
from api.prompts import build_interpret_prompt, build_qa_prompt
from api.utils.subtitle_parser import parse_lrc, parse_srt

# 解读时带上的上下文句数（前后各 5 句）
CONTEXT_WINDOW = 5


def load_sentences_from_file(db, file_id: Optional[str]) -> List[dict]:
    """Parse one subtitle/lyrics file into ``[{index, time, text}]``."""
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
    return [{"index": i, "time": p["time"], "text": p["text"]} for i, p in enumerate(parsed)]


def resolve_language(lesson, language: Optional[str]) -> str:
    """解读/提问所依据的语言版本代码；不传即课节原文语言。"""
    return normalize_code(language) or normalize_code(lesson.language) or ""


def get_sentences_for_lesson(db, lesson, language: Optional[str] = None) -> List[dict]:
    """Load sentences of one 语言版本; default is 原文 (lesson subtitle/lyrics)."""
    target = resolve_language(lesson, language)
    original = normalize_code(lesson.language) or ""
    if not target or target == original:
        return load_sentences_from_file(db, lesson.subtitle_file_id or lesson.lyrics_file_id)
    version = db.get_lesson_version(lesson.id, target)
    if not version:
        return []
    file_id = next(iter([*version.subtitle_file_ids, *version.lyrics_file_ids]), None)
    return load_sentences_from_file(db, file_id)


def item_to_dict(item) -> dict:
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
        "language": item.language,
        "user_id": item.user_id,
    }


def require_llm_provider(db, provider_id: str, model_id: str):
    """Validate provider/model and return the provider record."""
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


def _chapter_names(db, lesson) -> str:
    chapter_path = db.get_course_chapter_path(lesson.chapter_id)
    return " / ".join(p.name for p in chapter_path) if chapter_path else ""


def _context_texts(sentences: List[dict], sentence_index: int) -> tuple[str, str]:
    prev_rows = sentences[max(0, sentence_index - CONTEXT_WINDOW) : sentence_index]
    next_rows = sentences[sentence_index + 1 : sentence_index + CONTEXT_WINDOW + 1]
    return (
        "\n".join(s["text"] for s in prev_rows),
        "\n".join(s["text"] for s in next_rows),
    )


def build_interpret_prompt_for(
    db, lesson, sentences: List[dict], sentence_index: int, language: Optional[str]
) -> str:
    """拼逐句解读提示词；模板语言 = 目标语言版本，强制用该语言作答。"""
    course = db.get_course(lesson.course_id)
    if not course:
        raise HTTPException(status_code=404, detail="课程不存在")
    target_language = resolve_language(lesson, language)
    prev_text, next_text = _context_texts(sentences, sentence_index)
    return build_interpret_prompt(
        db,
        target_language,
        course_name=course.name,
        course_intro=course.introduction or "",
        chapter_names=_chapter_names(db, lesson),
        lesson_intro=lesson.introduction or "",
        prev_text=prev_text,
        sentence_text=sentences[sentence_index]["text"],
        next_text=next_text,
    )


def build_qa_prompt_for(
    db,
    lesson,
    sentences: List[dict],
    sentence_index: Optional[int],
    question: str,
    answer_language: Optional[str],
) -> str:
    """拼提问提示词；回答语言默认取用户默认语言。"""
    course = db.get_course(lesson.course_id)
    if not course:
        raise HTTPException(status_code=404, detail="课程不存在")
    current_sentence = ""
    if sentence_index is not None and 0 <= sentence_index < len(sentences):
        current_sentence = sentences[sentence_index]["text"]
    return build_qa_prompt(
        db,
        answer_language,
        course_name=course.name,
        chapter_names=_chapter_names(db, lesson),
        lesson_intro=lesson.introduction or "",
        current_sentence=current_sentence,
        question=question,
    )


def _check_task_cancelled(state) -> None:
    checker = getattr(state, "check_cancelled", None)
    if callable(checker):
        checker()


def _call_llm(provider, model_id: str, prompt: str, failure_message: str) -> str:
    try:
        return chat_with_provider(
            provider,
            model_id,
            [{"role": "user", "content": prompt}],
            max_tokens=1024,
            temperature=0.5,
        )
    except Exception as e:
        raise RuntimeError(f"{failure_message}: {str(e)}") from e


def run_interpret_job(
    state,
    lesson_id: str,
    provider_id: str,
    model_id: str,
    sentence_index: int,
    language: Optional[str] = None,
    user_id: Optional[str] = None,
) -> None:
    """Offline job: interpret one sentence of one 语言版本."""
    db = get_db()
    try:
        state["message"] = "正在准备解读上下文…"
        state["total"] = 1
        state["progress"] = 5.0
        _check_task_cancelled(state)
        lesson = db.get_course_lesson(lesson_id)
        if not lesson:
            raise HTTPException(status_code=404, detail="课节不存在")
        provider = require_llm_provider(db, provider_id, model_id)
        target_language = resolve_language(lesson, language)
        sentences = get_sentences_for_lesson(db, lesson, target_language)
        if sentence_index < 0 or sentence_index >= len(sentences):
            raise HTTPException(status_code=400, detail="句子索引无效")
        sent = sentences[sentence_index]
        prompt = build_interpret_prompt_for(db, lesson, sentences, sentence_index, target_language)

        _check_task_cancelled(state)
        state["message"] = "正在请求大模型解读…"
        state["progress"] = 30.0
        answer = _call_llm(provider, model_id, prompt, "大模型调用失败")

        _check_task_cancelled(state)
        state["message"] = "正在保存解读结果…"
        state["progress"] = 90.0
        db.delete_interpretation_items_by_sentence(lesson_id, sentence_index, target_language)
        item = db.add_interpretation_item(
            lesson_id=lesson_id,
            category="interpretation",
            question=prompt,
            answer=answer,
            sentence_index=sentence_index,
            sentence_text=sent["text"],
            start_time=sent["time"],
            language=target_language,
            user_id=user_id,
        )
        state["result"] = item_to_dict(item)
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


def run_interpret_qa_job(
    state,
    lesson_id: str,
    provider_id: str,
    model_id: str,
    question: str,
    sentence_index: Optional[int] = None,
    language: Optional[str] = None,
    answer_language: Optional[str] = None,
    user_id: Optional[str] = None,
) -> None:
    """Offline job: answer a learner question about the lesson."""
    db = get_db()
    try:
        state["message"] = "正在准备问答上下文…"
        state["total"] = 1
        state["progress"] = 5.0
        _check_task_cancelled(state)
        lesson = db.get_course_lesson(lesson_id)
        if not lesson:
            raise HTTPException(status_code=404, detail="课节不存在")
        provider = require_llm_provider(db, provider_id, model_id)
        version_language = resolve_language(lesson, language)
        sentences = get_sentences_for_lesson(db, lesson, version_language)
        # 回答语言默认跟账号默认语言走，与所看字幕版本解耦
        target_language = normalize_code(answer_language) or version_language
        prompt = build_qa_prompt_for(
            db, lesson, sentences, sentence_index, question, target_language
        )

        _check_task_cancelled(state)
        state["message"] = "正在请求大模型回答…"
        state["progress"] = 30.0
        answer = _call_llm(provider, model_id, prompt, "大模型调用失败")

        _check_task_cancelled(state)
        state["message"] = "正在保存问答结果…"
        state["progress"] = 90.0
        item = db.add_interpretation_item(
            lesson_id=lesson_id,
            category="qa",
            question=question,
            answer=answer,
            sentence_index=sentence_index,
            # 记录提问时所在的语言版本，便于按版本过滤；回答语言只体现在提示词里
            language=version_language,
            user_id=user_id,
        )
        state["result"] = item_to_dict(item)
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
