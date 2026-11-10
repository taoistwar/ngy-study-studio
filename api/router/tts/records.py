"""离线合成记录：一条记录 + N 个片段任务（可按段重做、重新提交、拼接整段）。"""

import asyncio
import logging
import re
import threading
import uuid
from typing import List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.db.file_manager import get_db
from api.languages import to_tts_name
from api.offline_task_manager import TaskCancelled, enqueue_task, wake_worker
from api.tts.dub import concat_wav_files, mix_timeline_files
from api.tts.model import split_text_for_tts

from .common import _is_synth_segment, _resolve_speed, _save_tts_audio
from .generate import _run_generate_job

router = APIRouter(prefix="/api/tts", tags=["tts"])
logger = logging.getLogger(__name__)


class TTSSynthesisCreateRequest(BaseModel):
    """一次「生成语音」= 一条合成记录 + 按 ~100 字切分的多个片段任务。"""

    text: str
    title: Optional[str] = None
    voice_id: str
    language: Optional[str] = "zh"
    speed: Optional[float] = 1.0
    folder_id: Optional[str] = None
    parent_id: Optional[str] = None
    link_as_child: bool = False
    priority: int = 0


class TTSSynthesisSegmentEdit(BaseModel):
    index: int
    text: str


class TTSSynthesisUpdateRequest(BaseModel):
    title: Optional[str] = None
    segments: Optional[List[TTSSynthesisSegmentEdit]] = None


# 拼接整段音频的进程内互斥：worker 回调与手工「拼接整段」可能同时触发
_compose_lock = threading.Lock()


def _is_dub_record(record: dict) -> bool:
    """配音记录：片段是字幕/歌词的一行，整段音频按起始时间混音而不是首尾拼接。"""
    return (record.get("kind") or "text") == "dub"


def _segment_unit(record: dict) -> str:
    """片段计量单位：配音按行，文本合成按段。"""
    return "行" if _is_dub_record(record) else "段"


def _enqueue_record_segment(db, record: dict, position: int, priority: int = 0) -> dict:
    """为记录的第 position 段提交一个离线合成任务，并把 task_id 写回片段。"""
    segments = list(record["segments"])
    segment = dict(segments[position])
    # 任务标题带上合成记录名称，离线任务页才能看出片段属于哪条记录
    record_title = " ".join((record.get("title") or "").split())[:20]
    prefix = "配音片段" if _is_dub_record(record) else "合成片段"
    label = f"{prefix} {position + 1}/{len(segments)}"
    if record_title:
        label = f"{record_title} · {label}"
    task = enqueue_task(
        "tts_synthesis_segment",
        label,
        payload={
            "record_id": record["id"],
            "segment_index": position,
            "text": segment.get("text") or "",
            "voice_id": record.get("voice_id"),
            "language": record.get("language"),
            "speed": record.get("speed") or 1.0,
            "folder_id": record.get("folder_id"),
        },
        priority=priority,
    )
    segment.update({"status": "pending", "task_id": task["id"], "error": None})
    segments[position] = segment
    return db.update_tts_synthesis_record(record["id"], segments=segments) or record


def _update_record_segment(record_id: str, position: int, **patch) -> Optional[dict]:
    """更新记录中某一段的状态（任务回调写回）。"""
    db = get_db()
    record = db.get_tts_synthesis_record(record_id)
    if not record:
        return None
    segments = list(record["segments"])
    if not 0 <= position < len(segments):
        return record
    segments[position] = {**segments[position], **patch}
    return db.update_tts_synthesis_record(record_id, segments=segments)


def _compose_record_audio(db, record: dict) -> dict:
    """把记录里所有已合成的片段合成整段音频，并把片段登记为其子文件。

    文本合成记录按顺序首尾拼接；字幕/歌词配音记录按每行起始时间混到同一条时间轴上。
    """
    unit = _segment_unit(record)
    segments = sorted(record["segments"], key=lambda s: s.get("index") or 0)
    pieces = []
    for seg in segments:
        file_id = seg.get("file_id")
        file_record = db.get_file(file_id) if file_id else None
        position = (seg.get("index") or 0) + 1
        if not file_record:
            raise HTTPException(status_code=400, detail=f"第 {position} {unit}音频不存在，无法拼接")
        full_path = db.get_full_file_path(file_record.file_path)
        if not full_path.exists():
            raise HTTPException(status_code=400, detail=f"第 {position} {unit}音频文件已丢失，无法拼接")
        pieces.append((seg, full_path))

    if _is_dub_record(record):
        # 每行带自己的时间格终点，长句裁进格内；旧记录没有 end 时保持原来的不裁剪行为
        timeline = []
        for seg, path in pieces:
            start = float(seg.get("start") or 0.0)
            end = seg.get("end")
            timeline.append((start, end, path) if end is not None else (start, path))
        wav_bytes, _ = mix_timeline_files(timeline)
    else:
        wav_bytes, _ = concat_wav_files([path for _seg, path in pieces])
    safe_title = re.sub(r'[\\/:*?"<>|\s]+', "_", record.get("title") or "").strip("_")[:24]
    filename = (
        f"{safe_title}_{uuid.uuid4().hex[:6]}.wav"
        if safe_title
        else f"tts_{uuid.uuid4().hex[:12]}.wav"
    )
    metadata = {
        "tts_voice_id": record.get("voice_id"),
        "tts_speed": record.get("speed"),
        "tts_record_id": record["id"],
        "tts_record_kind": record.get("kind") or "text",
        "tts_composed_from": [s.get("file_id") for s in segments],
        "tts_segment_count": len(pieces),
    }
    if _is_dub_record(record):
        metadata["dubbing_source_file_id"] = record.get("source_file_id")
    composed = _save_tts_audio(
        db,
        wav_bytes,
        filename,
        file_category="child" if (record.get("link_as_child") and record.get("parent_id")) else "raw",
        folder_id=record.get("folder_id"),
        ref_id=record.get("parent_id") if record.get("link_as_child") else None,
        metadata=metadata,
    )
    for seg in segments:
        file_record = db.get_file(seg.get("file_id")) if seg.get("file_id") else None
        if file_record and _is_synth_segment(file_record):
            db.set_file_parent(file_record.id, composed["id"], "child")
    return composed


def _compose_record_once(record_id: str) -> dict:
    """拼接整段音频（加锁 + 幂等：已有整段音频直接复用，避免任务回调与手工拼接撞车）。"""
    db = get_db()
    with _compose_lock:
        record = db.get_tts_synthesis_record(record_id)
        if not record:
            raise HTTPException(status_code=404, detail="合成记录不存在")
        existing_id = record.get("result_file_id")
        if existing_id and db.get_file(existing_id):
            return record
        composed = _compose_record_audio(db, record)
        return db.update_tts_synthesis_record(record_id, result_file_id=composed["id"]) or record


def _sync_record_segments(db, record: dict) -> dict:
    """用片段任务的实际状态校准记录，避免服务重启/任务被取消后记录卡在旧状态。"""
    segments = list(record["segments"])
    changed = False
    for position, seg in enumerate(segments):
        if seg.get("status") not in ("pending", "processing"):
            continue
        task_id = seg.get("task_id")
        if not task_id:
            # 待提交的片段（刚编辑过或还没提交任务），保持原状
            continue
        task = db.get_offline_task(task_id)
        if task is None:
            segments[position] = {**seg, "status": "error", "error": "对应离线任务已不存在"}
            changed = True
        elif task["status"] == "completed":
            file_id = (task.get("result") or {}).get("id")
            if file_id:
                segments[position] = {**seg, "status": "success", "file_id": file_id, "error": None}
            else:
                segments[position] = {**seg, "status": "error", "error": "任务已完成但没有音频文件"}
            changed = True
        elif task["status"] == "failed":
            segments[position] = {**seg, "status": "error", "error": task.get("error") or "合成失败"}
            changed = True
        elif task["status"] == "canceled":
            segments[position] = {**seg, "status": "canceled", "error": "已取消"}
            changed = True
    if changed:
        db.update_tts_synthesis_record(record["id"], segments=segments)
    return db.get_tts_synthesis_record(record["id"]) or record


def _refresh_record_summary(record_id: str, auto_compose: bool = False) -> Optional[dict]:
    """按片段状态重算记录的总段数/已完成数/进度/状态；全段完成时可自动拼接整段。"""
    db = get_db()
    record = db.get_tts_synthesis_record(record_id)
    if not record:
        return None

    segments = record["segments"]
    unit = _segment_unit(record)
    total = len(segments)
    done = sum(1 for s in segments if s.get("status") == "success")
    unfinished = [s for s in segments if s.get("status") in ("pending", "processing")]
    # 有任务号的是已提交排队/合成中；没有任务号的是待提交（编辑过文本或取消后重来）
    queued = [s for s in unfinished if s.get("task_id")]
    waiting = [s for s in unfinished if not s.get("task_id")]
    failed = [s for s in segments if s.get("status") in ("error", "canceled")]
    fields = {
        "total": total,
        "done": done,
        "progress": round(done / total * 100, 1) if total else 0.0,
    }

    if total and done == total:
        if auto_compose and not record.get("result_file_id"):
            try:
                composed_record = _compose_record_once(record_id)
                fields["result_file_id"] = composed_record.get("result_file_id")
                fields["status"] = "completed"
                fields["message"] = (
                    f"已合成 {total} {unit}并按时间轴生成整段配音"
                    if _is_dub_record(record)
                    else f"已合成 {total} {unit}并拼接成整段音频"
                )
                fields["error"] = None
            except HTTPException as e:
                logger.warning("Compose synthesis record failed: %s", e.detail)
                fields["status"] = "partial"
                fields["message"] = "片段已全部合成，但拼接整段失败"
                fields["error"] = e.detail
            except Exception as e:
                logger.exception("Compose synthesis record failed: %s", e)
                fields["status"] = "partial"
                fields["message"] = "片段已全部合成，但拼接整段失败"
                fields["error"] = f"拼接音频失败: {e}"
        else:
            fields["status"] = "completed"
            if record.get("result_file_id"):
                fields["message"] = f"已合成 {total} {unit}"
            elif _is_dub_record(record):
                fields["message"] = f"已合成 {total} {unit}，可按时间轴生成整段配音"
            else:
                fields["message"] = f"已合成 {total} {unit}，可拼接整段音频"
            fields["error"] = None
    elif queued:
        fields["status"] = "processing"
        tail = f"，另有 {len(waiting)} {unit}待提交" if waiting else ""
        fields["message"] = f"已完成 {done}/{total} {unit}，剩余 {len(queued)} {unit}等待合成{tail}"
        fields["error"] = None
    elif waiting:
        fields["status"] = "pending"
        fields["message"] = f"已完成 {done}/{total} {unit}，还有 {len(waiting)} {unit}待提交合成"
        fields["error"] = None
    elif failed:
        if record.get("status") == "canceled":
            fields["status"] = "canceled"
            fields["message"] = "已取消"
            fields["error"] = None
        else:
            fields["status"] = "partial" if done else "failed"
            fields["message"] = f"已完成 {done}/{total} {unit}，{len(failed)} {unit}未完成"
            fields["error"] = "；".join(
                f"第 {(s.get('index') or 0) + 1} {unit}：{s.get('error') or '已取消'}"
                for s in failed[:5]
            )
    else:
        fields["status"] = "pending"
        fields["message"] = "等待提交合成任务"

    return db.update_tts_synthesis_record(record_id, **fields) or record


def _record_summary(record: dict) -> dict:
    """列表返回：省略片段明细，避免几十段的长文本把列表撑大。"""
    return {k: v for k, v in record.items() if k != "segments"}


def _run_synthesis_segment_job(state: dict, payload: dict) -> None:
    """离线任务：合成记录中的一个片段，写回状态；全部完成后自动拼接整段。"""
    record_id = payload["record_id"]
    position = int(payload["segment_index"])
    _update_record_segment(record_id, position, status="processing", error=None)
    try:
        _run_generate_job(
            state,
            payload["text"],
            payload["voice_id"],
            payload.get("language") or "Chinese",
            float(payload.get("speed") or 1.0),
            payload.get("folder_id"),
            None,
            position,
        )
    except TaskCancelled:
        _update_record_segment(record_id, position, status="canceled", error="已取消")
        _refresh_record_summary(record_id)
        raise

    result = state.get("result") or {}
    if state.get("status") == "completed" and result.get("id"):
        _update_record_segment(record_id, position, status="success", file_id=result["id"], error=None)
    elif state.get("status") == "canceled":
        _update_record_segment(record_id, position, status="canceled", error="已取消")
    else:
        _update_record_segment(
            record_id,
            position,
            status="error",
            error=state.get("error") or state.get("message") or "合成失败",
        )
    _refresh_record_summary(record_id, auto_compose=True)


@router.post("/records")
async def create_synthesis_record(req: TTSSynthesisCreateRequest):
    """创建合成记录并立刻为每个片段提交一个离线合成任务。"""
    text = (req.text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="文本不能为空")
    title = (req.title or "").strip()
    if not title:
        raise HTTPException(status_code=400, detail="请输入合成记录名称")
    if len(title) > 100:
        raise HTTPException(status_code=400, detail="名称不能超过 100 字")
    if not req.voice_id:
        raise HTTPException(status_code=400, detail="请选择音色")
    if req.link_as_child and not req.parent_id:
        raise HTTPException(status_code=400, detail="已勾选「关联为子文件」，请先选择父文件")

    db = get_db()
    voice = db.get_tts_voice(req.voice_id)
    if not voice:
        raise HTTPException(status_code=400, detail=f"不支持的音色: {req.voice_id}")

    language = to_tts_name(req.language)
    speed = _resolve_speed(req.speed)
    chunks = split_text_for_tts(text)
    if not chunks:
        raise HTTPException(status_code=400, detail="文本不能为空")

    segments = [
        {
            "index": i,
            "text": chunk,
            "chars": len(chunk),
            "status": "pending",
            "file_id": None,
            "error": None,
            "task_id": None,
        }
        for i, chunk in enumerate(chunks)
    ]
    record = db.add_tts_synthesis_record(
        text=text,
        segments=segments,
        title=title,
        voice_id=voice.id,
        voice_name=voice.name,
        language=language,
        speed=speed,
        folder_id=req.folder_id or None,
        parent_id=req.parent_id or None,
        link_as_child=bool(req.link_as_child),
    )
    for i in range(len(chunks)):
        record = _enqueue_record_segment(db, record, i, priority=req.priority)
    return _refresh_record_summary(record["id"], auto_compose=True) or record


@router.get("/records")
async def list_synthesis_records(
    status: Optional[str] = None,
    search: Optional[str] = None,
    page: int = 1,
    page_size: int = 20,
):
    """分页列出合成记录，最新在前。"""
    db = get_db()
    page = max(page, 1)
    page_size = min(max(page_size, 1), 200)
    total = db.count_tts_synthesis_records(status=status, search=search)
    records = db.list_tts_synthesis_records(
        status=status,
        search=search,
        limit=page_size,
        offset=(page - 1) * page_size,
    )
    return {
        "items": [_record_summary(r) for r in records],
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_pages": (total + page_size - 1) // page_size if total else 1,
    }


@router.get("/records/{record_id}")
async def get_synthesis_record(record_id: str):
    """合成记录详情；顺手用任务状态校准片段，避免记录停在旧状态。

    这里不做自动拼接：整段拼接由最后一段的离线任务在完成后触发，
    查询接口若也去拼接，前端轮询可能和任务回调撞在一起拼出两个文件。
    """
    db = get_db()
    record = db.get_tts_synthesis_record(record_id)
    if not record:
        raise HTTPException(status_code=404, detail="合成记录不存在")
    record = _sync_record_segments(db, record)
    return _refresh_record_summary(record_id) or record


@router.patch("/records/{record_id}")
async def update_synthesis_record(record_id: str, req: TTSSynthesisUpdateRequest):
    """编辑标题与片段文本；片段文本变化后需要重新提交合成。"""
    db = get_db()
    record = db.get_tts_synthesis_record(record_id)
    if not record:
        raise HTTPException(status_code=404, detail="合成记录不存在")
    if any(s.get("status") == "processing" for s in record["segments"]):
        raise HTTPException(status_code=409, detail="有片段正在合成，请等待完成后再编辑")

    fields: dict = {}
    if req.title is not None:
        fields["title"] = req.title.strip() or record["title"]

    if req.segments:
        unit = _segment_unit(record)
        segments = list(record["segments"])
        text_changed = False
        for item in req.segments:
            if not 0 <= item.index < len(segments):
                raise HTTPException(status_code=400, detail=f"片段序号超出范围: {item.index}")
            new_text = (item.text or "").strip()
            if not new_text:
                raise HTTPException(status_code=400, detail=f"第 {item.index + 1} {unit}文本不能为空")
            segment = dict(segments[item.index])
            if new_text != segment.get("text"):
                text_changed = True
                # 该段若还排着旧文本的任务，先取消，避免旧任务把新文本覆盖回去
                old_task_id = segment.get("task_id")
                if old_task_id:
                    old_task = db.get_offline_task(old_task_id)
                    if old_task and old_task["status"] == "pending":
                        db.cancel_offline_task(old_task_id)
                segment.update(
                    {
                        "text": new_text,
                        "chars": len(new_text),
                        "status": "pending",
                        "file_id": None,
                        "error": None,
                        "task_id": None,
                    }
                )
            segments[item.index] = segment
        fields["segments"] = segments
        if text_changed:
            # 片段文本变了，旧的整段音频作废，等重新提交合成后再拼
            fields.update(
                {
                    "result_file_id": None,
                    "status": "pending",
                    "message": "片段文本已修改，请重新提交合成",
                    "error": None,
                }
            )

    if not fields:
        return record
    return db.update_tts_synthesis_record(record_id, **fields) or record


@router.post("/records/{record_id}/submit")
async def submit_synthesis_record(record_id: str):
    """为记录里所有未完成的片段重新提交离线合成任务。"""
    db = get_db()
    record = db.get_tts_synthesis_record(record_id)
    if not record:
        raise HTTPException(status_code=404, detail="合成记录不存在")
    record = _sync_record_segments(db, record)
    positions = [i for i, s in enumerate(record["segments"]) if s.get("status") != "success"]
    if not positions:
        raise HTTPException(status_code=400, detail="所有片段都已合成，无需提交")

    for position in positions:
        record = _enqueue_record_segment(db, record, position)
    wake_worker()
    return _refresh_record_summary(record_id) or record


@router.post("/records/{record_id}/segments/{index}/regenerate")
async def regenerate_synthesis_segment(record_id: str, index: int):
    """单独重做某一段：旧的整段音频作废，完成后自动重新拼接。"""
    db = get_db()
    record = db.get_tts_synthesis_record(record_id)
    if not record:
        raise HTTPException(status_code=404, detail="合成记录不存在")
    if not 0 <= index < len(record["segments"]):
        raise HTTPException(status_code=400, detail="片段序号超出范围")

    segment = record["segments"][index]
    if segment.get("status") == "processing":
        raise HTTPException(status_code=409, detail="该片段正在合成，请稍后再试")

    # 该段若还有排队中的旧任务，先取消，避免同一段被重复合成
    old_task_id = segment.get("task_id")
    if old_task_id:
        old_task = db.get_offline_task(old_task_id)
        if old_task and old_task["status"] == "pending":
            db.cancel_offline_task(old_task_id)

    if record.get("result_file_id"):
        db.update_tts_synthesis_record(record_id, result_file_id=None)
        record = db.get_tts_synthesis_record(record_id) or record

    record = _enqueue_record_segment(db, record, index)
    wake_worker()
    return _refresh_record_summary(record_id) or record


@router.delete("/records/{record_id}/segments/{index}")
async def delete_synthesis_segment(record_id: str, index: int):
    """删除某一段：后续片段重新编号，旧的整段音频作废，需手工重新拼接。"""
    db = get_db()
    record = db.get_tts_synthesis_record(record_id)
    if not record:
        raise HTTPException(status_code=404, detail="合成记录不存在")
    segments = list(record["segments"])
    if not 0 <= index < len(segments):
        raise HTTPException(status_code=400, detail="片段序号超出范围")
    if len(segments) <= 1:
        raise HTTPException(status_code=400, detail="至少保留一个片段，如不需要请删除整条合成记录")

    unit = _segment_unit(record)
    segment = segments[index]
    if segment.get("status") == "processing":
        raise HTTPException(status_code=409, detail=f"第 {index + 1} {unit}正在合成，请稍后再试")
    # 该段若还排着任务，先取消，避免删完后旧任务又写回一个错位片段
    task_id = segment.get("task_id")
    if task_id:
        task = db.get_offline_task(task_id)
        if task and task["status"] == "pending":
            db.cancel_offline_task(task_id)

    remaining = [seg for position, seg in enumerate(segments) if position != index]
    for position, seg in enumerate(remaining):
        seg["index"] = position
    # 输入文本同步去掉这一段的文字，复制/下载文本才与片段列表一致
    separator = "\n" if _is_dub_record(record) else "\n\n"
    text = separator.join(seg.get("text") or "" for seg in remaining)
    db.update_tts_synthesis_record(
        record_id,
        segments=remaining,
        text=text,
        result_file_id=None,
        status="pending",
        message=f"已删除第 {index + 1} {unit}，请重新生成整段音频",
        error=None,
    )
    wake_worker()
    return _refresh_record_summary(record_id) or record


@router.post("/records/{record_id}/compose")
async def compose_synthesis_record(record_id: str):
    """手工把记录里所有片段拼成整段音频（纯 CPU，不占 GPU）。"""
    db = get_db()
    record = db.get_tts_synthesis_record(record_id)
    if not record:
        raise HTTPException(status_code=404, detail="合成记录不存在")
    record = _sync_record_segments(db, record)
    if any(s.get("status") != "success" for s in record["segments"]):
        raise HTTPException(status_code=400, detail="还有片段未合成，无法生成整段音频")

    try:
        # 混音/拼接是 numpy 全量运算，长配音记录能跑几十秒，放线程里避免阻塞事件循环
        await asyncio.to_thread(_compose_record_once, record_id)
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Compose synthesis record failed: %s", e)
        raise HTTPException(status_code=500, detail=f"拼接音频失败: {e}")
    return _refresh_record_summary(record_id) or record


@router.post("/records/{record_id}/cancel")
async def cancel_synthesis_record(record_id: str):
    """取消记录下所有排队/执行中的片段任务。"""
    db = get_db()
    record = db.get_tts_synthesis_record(record_id)
    if not record:
        raise HTTPException(status_code=404, detail="合成记录不存在")

    segments = list(record["segments"])
    for position, segment in enumerate(segments):
        if segment.get("status") not in ("pending", "processing"):
            continue
        if segment.get("task_id"):
            db.cancel_offline_task(segment["task_id"])
        segments[position] = {**segment, "status": "canceled", "error": "已取消"}
    db.update_tts_synthesis_record(record_id, segments=segments, status="canceled", message="已取消")
    wake_worker()
    return _refresh_record_summary(record_id) or record


@router.delete("/records/{record_id}")
async def delete_synthesis_record(record_id: str):
    """删除合成记录（只删记录与排队任务，已生成的音频文件保留在文件管理里）。"""
    db = get_db()
    record = db.get_tts_synthesis_record(record_id)
    if not record:
        raise HTTPException(status_code=404, detail="合成记录不存在")
    for segment in record["segments"]:
        if segment.get("status") in ("pending", "processing") and segment.get("task_id"):
            db.cancel_offline_task(segment["task_id"])
    db.delete_tts_synthesis_record(record_id)
    wake_worker()
    return {"ok": True}
