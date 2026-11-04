"""离线识别的 HTTP 入口：任务进度查询与三种发起方式。"""

from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException

from api.db.file_manager import get_db

from .jobs import _start_offline_task
from .models import RecognizeRequest

router = APIRouter()


@router.get("/tasks/{task_id}")
async def asr_task_progress(task_id: str):
    """查询后台识别任务进度，完成后从 result 取识别结果与生成的歌词/字幕文件。"""
    task = get_db().get_offline_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    started = task.get("started_at") or task["created_at"]
    finished = task.get("finished_at") or datetime.now(timezone.utc).isoformat()
    try:
        elapsed = (
            datetime.fromisoformat(finished.replace("Z", "+00:00"))
            - datetime.fromisoformat(started.replace("Z", "+00:00"))
        ).total_seconds()
    except (TypeError, ValueError):
        elapsed = 0.0
    return {
        "task_id": task["id"],
        "status": task["status"],
        "progress": task["progress"],
        "message": task["message"],
        "total": task["total"],
        "done": task["done"],
        "elapsed": round(max(elapsed, 0.0), 1),
        "result": task.get("result"),
        "error": task.get("error"),
    }


@router.post("/offline/audio/{file_id}")
async def recognize_audio(file_id: str, request: RecognizeRequest):
    """识别已有音频文件：立即返回 task_id，进度用 GET /asr/tasks/{task_id} 轮询。"""
    return await _start_offline_task(file_id, request, expect_video=False)


@router.post("/offline/video/{file_id}")
async def recognize_video(file_id: str, request: RecognizeRequest):
    """识别已有视频文件：立即返回 task_id，进度用 GET /asr/tasks/{task_id} 轮询。"""
    return await _start_offline_task(file_id, request, expect_video=True)


@router.post("/offline/{file_id}")
async def recognize_file(file_id: str, request: RecognizeRequest):
    """Legacy endpoint preserved for compatibility.

    This route inspects the file type in the database and forwards the
    request to the appropriate audio or video handler.  It will eventually be
    deprecated once clients have migrated to the explicit
    ``/offline/audio`` and ``/offline/video`` endpoints.
    """
    db = get_db()
    file = db.get_file(file_id)
    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")

    if file.file_type == "video":
        return await _start_offline_task(file_id, request, expect_video=True)
    if file.file_type == "audio":
        return await _start_offline_task(file_id, request, expect_video=False)
    raise HTTPException(status_code=400, detail="只能识别音频或视频文件")
