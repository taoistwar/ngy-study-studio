"""课节转换接口：校验后登记离线任务，识别与翻译都在后台跑。"""

from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import get_db
from api.languages import CONVERTIBLE_CODES, label as language_label, normalize_code
from api.offline_task_manager import enqueue_task

from .convert_common import find_active_convert_task, resolve_translate_model

router = APIRouter()


class ConvertLessonRequest(BaseModel):
    target_language: str
    provider_id: Optional[str] = None
    model_id: Optional[str] = None
    bilingual: bool = True  # 生成「原文 + 译文」的双语文件
    dubbed: bool = False  # 同时生成目标语言配音：按说话人克隆原音色逐句合成
    keep_background: bool = True  # 配音时保留背景音乐/音效（demucs 分离人声后再混音）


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
    active = find_active_convert_task(db, lesson_id)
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
    provider, model_id = resolve_translate_model(db, req.provider_id, req.model_id)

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
