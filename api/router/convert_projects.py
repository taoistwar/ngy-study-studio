"""课节转换工程 API：查看逐句过程、改译文、按编辑结果重新导出字幕/歌词。

对应「转换任务详情」页面：一节课的转换被拆成「识别 → 翻译 → 配音」三步，
这里把每句的原文、译文、说话人暴露出来，允许人工修正后重新导出。
"""

import logging

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.convert_project import load as load_project
from api.convert_project import media_cues, update_segment
from api.db.file_manager import get_db

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/convert-projects", tags=["convert-projects"])


class UpdateSegmentRequest(BaseModel):
    media_id: str
    index: int
    translated: str


@router.get("/{task_id}")
async def get_project(task_id: str):
    """返回转换工程（逐句原文/译文/说话人）。"""
    project = load_project(task_id)
    if not project:
        raise HTTPException(status_code=404, detail="没有找到该任务的转换过程记录")
    return project


@router.patch("/{task_id}/segments")
async def patch_segment(task_id: str, req: UpdateSegmentRequest):
    """修改某一句的译文。"""
    project = update_segment(task_id, req.media_id, req.index, req.translated)
    if not project:
        raise HTTPException(status_code=404, detail="没有找到对应的媒体或句子")
    return {"ok": True, "updated_at": project.get("updated_at", "")}


@router.post("/{task_id}/export")
async def export_project(task_id: str):
    """用工程里的译文重新生成字幕/歌词文件，并替换该语言版本。

    配音文件保持不变（逐句重合成需要 TTS，属于另一个操作）。
    """
    from api.convert_files import write_converted_file
    from api.router.lesson_versions import version_to_item

    project = load_project(task_id)
    if not project:
        raise HTTPException(status_code=404, detail="没有找到该任务的转换过程记录")

    # 任务失败时工程里只有部分译文，导出的字幕会缺句，先挡住
    missing = sum(
        1
        for item in project.get("media", [])
        for row in item.get("cues", [])
        if not (row.get("translated") or "").strip()
    )
    if missing:
        raise HTTPException(
            status_code=400, detail=f"还有 {missing} 句没翻译完，等任务跑完再导出"
        )

    db = get_db()
    lesson = db.get_course_lesson(project.get("lesson_id", ""))
    if not lesson:
        raise HTTPException(status_code=404, detail="课节不存在")

    language = project.get("language") or ""
    bilingual = bool(project.get("bilingual", True))
    subtitle_ids = []
    lyrics_ids = []
    for item in project.get("media", []):
        media = db.get_file(item.get("media_id", ""))
        if not media:
            continue
        pair = media_cues(project, media.id)
        if not pair:
            continue
        cues, translated = pair
        record = write_converted_file(db, media, cues, translated, language, bilingual)
        if media.file_type == "video":
            subtitle_ids.append(record.id)
        else:
            lyrics_ids.append(record.id)

    if not subtitle_ids and not lyrics_ids:
        raise HTTPException(status_code=400, detail="工程里没有可导出的字幕/歌词")

    # 配音产物沿用原版本，避免导出时把配音一起清掉
    existing = next((v for v in (lesson.versions or []) if v.language == language), None)
    version = db.upsert_lesson_version(
        lesson.id,
        language,
        subtitle_file_ids=subtitle_ids,
        lyrics_file_ids=lyrics_ids,
        dub_file_ids=list(getattr(existing, "dub_file_ids", []) or []),
        replace=True,
    )
    logger.info("转换工程重新导出：task=%s lesson=%s 字幕 %d / 歌词 %d", task_id, lesson.id, len(subtitle_ids), len(lyrics_ids))
    return {"version": version_to_item(version) if version else None}
