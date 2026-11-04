"""字幕/歌词配音：与单句合成一样落成「合成记录 + 每行一个片段任务」。

每行是一个片段，按它的起始时间对齐；全部行合成完成后自动按时间轴混成整段配音音频。
记录与片段状态都落库，刷新页面、重启服务后仍可在「合成记录」页查看进度、重做单行。
"""

from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import get_db
from api.languages import to_tts_name
from api.utils.subtitle_parser import parse_lrc, parse_srt_cues

from .common import _resolve_speed
from .records import _enqueue_record_segment, _refresh_record_summary

router = APIRouter(prefix="/api/tts", tags=["tts"])


class TTSDubRecordRequest(BaseModel):
    """一次字幕/歌词配音 = 一条配音记录 + 每行一个片段任务。"""

    subtitle_file_id: Optional[str] = None
    lyrics_file_id: Optional[str] = None
    title: Optional[str] = None
    voice_id: str
    language: Optional[str] = "zh"  # 语言代码，进模型前转成语言名
    speed: Optional[float] = 1.0  # 语速倍率，1.0 为原始速度
    folder_id: Optional[str] = None
    priority: int = 0


# 歌词文件没有结束时间，最后一行给一个默认格宽
_LRC_LAST_LINE_SECONDS = 5.0


def _load_dub_lines(db, req: TTSDubRecordRequest):
    """校验源文件并解析出 (文件记录, 有文本的行[(起始秒, 结束秒, 文本)])。

    SRT 用原始 cue 结束时间；LRC 用下一行起始时间当格结束，末行给默认格宽。
    相邻行重叠时夹紧到下一行起始时间，避免两行配音叠在一起。
    """
    if not req.subtitle_file_id and not req.lyrics_file_id:
        raise HTTPException(status_code=400, detail="请选择字幕文件或歌词文件（二选一）")
    if req.subtitle_file_id and req.lyrics_file_id:
        raise HTTPException(status_code=400, detail="只能选择字幕或歌词其一，不能同时选择")

    file_id = req.subtitle_file_id or req.lyrics_file_id
    file_record = db.get_file(file_id)
    if not file_record:
        raise HTTPException(status_code=404, detail="字幕/歌词文件不存在")

    path = db.get_full_file_path(file_record.file_path)
    if not path.exists():
        raise HTTPException(status_code=404, detail="字幕/歌词文件路径不存在")

    suffix = (path.suffix or "").lower()
    if req.subtitle_file_id and suffix != ".srt":
        raise HTTPException(status_code=400, detail="请选择 .srt 字幕文件")
    if req.lyrics_file_id and suffix != ".lrc":
        raise HTTPException(status_code=400, detail="请选择 .lrc 歌词文件")

    content = path.read_text(encoding="utf-8", errors="replace")
    if suffix == ".srt":
        parsed = [
            {"start": cue["start"], "end": cue["end"], "text": cue["text"]}
            for cue in parse_srt_cues(content)
        ]
    else:
        lrc_lines = parse_lrc(content)
        parsed = []
        for index, item in enumerate(lrc_lines):
            start = float(item["time"])
            next_start = (
                float(lrc_lines[index + 1]["time"])
                if index + 1 < len(lrc_lines)
                else start + _LRC_LAST_LINE_SECONDS
            )
            parsed.append({"start": start, "end": max(start, next_start), "text": item["text"]})

    valid = []
    for item in parsed:
        text = (item.get("text") or "").strip()
        if not text:
            continue
        start = max(0.0, float(item["start"]))
        valid.append((start, max(float(item.get("end") or start), start), text))

    lines = [
        (
            start,
            min(end, max(start, valid[index + 1][0])) if index + 1 < len(valid) else end,
            text,
        )
        for index, (start, end, text) in enumerate(valid)
    ]
    if not lines:
        raise HTTPException(status_code=400, detail="字幕/歌词中没有有效文本行")
    return file_record, lines


@router.post("/dub/records")
async def create_dub_record(req: TTSDubRecordRequest):
    """创建配音记录并为每一行提交一个离线合成任务，立即返回（不等待合成完成）。"""
    db = get_db()
    if not req.voice_id:
        raise HTTPException(status_code=400, detail="请选择音色")
    voice = db.get_tts_voice(req.voice_id)
    if not voice:
        raise HTTPException(status_code=400, detail=f"不支持的音色: {req.voice_id}")

    file_record, lines = _load_dub_lines(db, req)
    language = to_tts_name(req.language)
    speed = _resolve_speed(req.speed)

    title = (req.title or "").strip()
    if not title:
        # 默认用源文件名当记录名称，用户之后可在记录详情里改
        base_name = Path(file_record.original_filename or "").stem or "配音"
        title = f"{base_name} 配音"[:100]

    segments = [
        {
            "index": i,
            "text": text,
            "chars": len(text),
            "start": round(start_sec, 3),
            "end": round(end_sec, 3),
            "status": "pending",
            "file_id": None,
            "error": None,
            "task_id": None,
        }
        for i, (start_sec, end_sec, text) in enumerate(lines)
    ]
    record = db.add_tts_synthesis_record(
        text="\n".join(text for _start, _end, text in lines),
        segments=segments,
        title=title,
        voice_id=voice.id,
        voice_name=voice.name,
        language=language,
        speed=speed,
        folder_id=req.folder_id or None,
        kind="dub",
        source_file_id=file_record.id,
    )
    for i in range(len(segments)):
        record = _enqueue_record_segment(db, record, i, priority=req.priority)
    return _refresh_record_summary(record["id"], auto_compose=True) or record
