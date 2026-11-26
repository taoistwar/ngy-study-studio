"""Offline task management API: queue, priority, pause, work windows."""

from typing import List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from api.convert_project import purge as purge_convert_project
from api.db.file_manager import get_db
from api.offline_task_manager import (
    get_settings,
    get_worker_status,
    pause_for,
    resume,
    update_settings,
    wake_worker,
)

router = APIRouter(prefix="/api/offline-tasks", tags=["offline-tasks"])

TASK_TYPE_LABELS = {
    "asr_offline": "离线识别",
    "asr_realtime": "录音识别",
    "tts_generate": "离线合成",
    "tts_synthesis_segment": "合成片段",
    "tts_preview": "音色预览生成",
    "lesson_subtitle": "课节字幕生成",
    "lesson_convert": "课节语言转换",
    "file_translate": "字幕/歌词翻译",
    "media_merge": "媒体文件合并",
    "media_replace_audio": "替换音轨",
    "interpret": "逐句解读",
    "interpret_qa": "解读问答",
}

STATUS_VALUES = ("pending", "processing", "completed", "failed", "canceled")


class WorkPeriod(BaseModel):
    start: str = Field(..., pattern=r"^\d{2}:\d{2}$")
    end: str = Field(..., pattern=r"^\d{2}:\d{2}$")


class UpdateSettingsRequest(BaseModel):
    work_periods: Optional[List[WorkPeriod]] = None


class PauseRequest(BaseModel):
    seconds: float = Field(..., gt=0)
    reason: Optional[str] = None


class UpdateTaskRequest(BaseModel):
    priority: Optional[int] = None


class BatchTaskRequest(BaseModel):
    """批量操作（取消/删除）：指定任务 id，或按列表筛选条件作用于当前筛选结果。"""

    ids: Optional[List[str]] = None
    status: Optional[str] = None
    type: Optional[str] = None
    search: Optional[str] = None
    # 前端在没有任何筛选条件时显式传 true，避免空请求体误解成「操作全部」
    all: bool = False


def _parse_statuses(raw: Optional[str]) -> Optional[List[str]]:
    """Parse comma separated statuses; invalid values raise 400."""
    if not raw or not raw.strip():
        return None
    statuses = [item.strip() for item in raw.split(",") if item.strip()]
    invalid = [item for item in statuses if item not in STATUS_VALUES]
    if invalid:
        raise HTTPException(status_code=400, detail=f"无效的任务状态：{'、'.join(invalid)}")
    return statuses or None


def _batch_statuses(req: BatchTaskRequest) -> Optional[List[str]]:
    """Validate a batch request; returns its parsed statuses."""
    statuses = _parse_statuses(req.status)
    if (
        not req.ids
        and not statuses
        and not req.type
        and not (req.search or "").strip()
        and not req.all
    ):
        raise HTTPException(status_code=400, detail="请选择任务或指定筛选条件")
    return statuses


def _summary(task: dict) -> dict:
    """List response: keep task-specific state but drop potentially huge result."""
    state = task.get("state") or {}
    if "message_log" in state:
        # 执行记录只在详情接口返回，列表每 2.5 秒轮询不必背这份数据
        state = {key: value for key, value in state.items() if key != "message_log"}
    return {
        "id": task["id"],
        "type": task["type"],
        "type_label": TASK_TYPE_LABELS.get(task["type"], task["type"]),
        "title": task["title"],
        "status": task["status"],
        "priority": task["priority"],
        "progress": task["progress"],
        "message": task["message"],
        "total": task["total"],
        "done": task["done"],
        "error": task["error"],
        "state": state,
        "cancel_requested": task["cancel_requested"],
        "created_at": task["created_at"],
        "updated_at": task["updated_at"],
        "started_at": task["started_at"],
        "finished_at": task["finished_at"],
    }


@router.get("")
async def list_offline_tasks(
    status: Optional[str] = None,
    type: Optional[str] = None,
    search: Optional[str] = None,
    page: int = 1,
    page_size: int = 20,
):
    """List offline tasks, newest first. Supports multiple statuses/type/keyword filters."""
    statuses = _parse_statuses(status)
    db = get_db()
    page = max(page, 1)
    page_size = min(max(page_size, 1), 200)
    total = db.count_offline_tasks(statuses=statuses, task_type=type, search=search)
    tasks = db.list_offline_tasks(
        statuses=statuses,
        task_type=type,
        search=search,
        limit=page_size,
        offset=(page - 1) * page_size,
    )
    return {
        "items": [_summary(t) for t in tasks],
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_pages": (total + page_size - 1) // page_size if total else 1,
        "types": [{"value": k, "label": v} for k, v in TASK_TYPE_LABELS.items()],
    }


@router.get("/settings")
async def get_offline_task_settings():
    return {
        "settings": get_settings(),
        "worker": get_worker_status(),
    }


@router.put("/settings")
async def update_offline_task_settings(req: UpdateSettingsRequest):
    periods = (
        [p.model_dump() for p in req.work_periods]
        if req.work_periods is not None
        else None
    )
    settings = update_settings(work_periods=periods)
    return {"settings": settings, "worker": get_worker_status()}


@router.post("/pause")
async def pause_offline_tasks(req: PauseRequest):
    settings = pause_for(req.seconds, req.reason)
    return {"settings": settings, "worker": get_worker_status()}


@router.post("/resume")
async def resume_offline_tasks():
    settings = resume()
    return {"settings": settings, "worker": get_worker_status()}


@router.get("/worker")
async def offline_task_worker_status():
    worker = get_worker_status()
    running = None
    if worker.get("running_task_id"):
        task = get_db().get_offline_task(worker["running_task_id"])
        running = _summary(task) if task else None
    return {**worker, "running_task": running}


@router.post("/cancel-batch")
async def cancel_offline_tasks(req: BatchTaskRequest):
    """批量取消：排队中的直接置为已取消，执行中的提交取消请求。"""
    result = get_db().cancel_offline_tasks(
        task_ids=req.ids,
        statuses=_batch_statuses(req),
        task_type=req.type,
        search=req.search,
    )
    if result["requested"]:
        wake_worker()
    return result


@router.post("/delete-batch")
async def delete_offline_tasks(req: BatchTaskRequest):
    """批量删除已结束的任务记录；排队中/执行中的任务不会被删掉。"""
    result = get_db().delete_offline_tasks(
        task_ids=req.ids,
        statuses=_batch_statuses(req),
        task_type=req.type,
        search=req.search,
    )
    # 任务没了，逐句工程和配音片段缓存也没必要留着
    for task_id in result.pop("ids", []):
        purge_convert_project(task_id)
    return result


@router.get("/{task_id}")
async def get_offline_task(task_id: str):
    task = get_db().get_offline_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    return task


@router.patch("/{task_id}")
async def update_offline_task(task_id: str, req: UpdateTaskRequest):
    if req.priority is None:
        raise HTTPException(status_code=400, detail="没有需要更新的字段")
    task = get_db().get_offline_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    updated = get_db().update_offline_task_priority(task_id, req.priority)
    wake_worker()
    return updated


@router.post("/{task_id}/cancel")
async def cancel_offline_task(task_id: str):
    task = get_db().cancel_offline_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    wake_worker()
    return _summary(task)


@router.post("/{task_id}/retry")
async def retry_offline_task(task_id: str):
    task = get_db().retry_offline_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    if task["status"] != "pending":
        raise HTTPException(status_code=400, detail="只有失败/已取消的任务可以重试")
    wake_worker()
    return _summary(task)


@router.delete("/{task_id}")
async def delete_offline_task(task_id: str):
    if not get_db().delete_offline_task(task_id):
        raise HTTPException(status_code=400, detail="任务不存在或仍在排队/执行中，无法删除")
    # 任务没了，逐句工程和配音片段缓存也没必要留着
    purge_convert_project(task_id)
    return {"ok": True}
