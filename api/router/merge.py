"""媒体文件合并 API：校验后把 ffmpeg 任务交给离线队列，兼容旧前端的进度/取消接口。"""

import json
import subprocess
from pathlib import Path
from typing import List, Optional, Tuple

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from api.db.file_manager import get_db
from api.media_merger.file_manager import MediaFile
from api.offline_task_manager import enqueue_task

router = APIRouter(prefix="/api/merge", tags=["merge"])

# 任务状态统一存在离线任务队列里，这里只保留对旧前端的进度/取消适配
MERGE_TASK_TYPES = ("media_merge", "media_replace_audio")


# ============== Pydantic Models ==============

class MergeRequest(BaseModel):
    """合并请求"""
    file_ids: List[str] = Field(..., description="要合并的文件ID列表，按顺序")
    output_format: Optional[str] = Field(None, description="输出格式 (mp3, wav, flac, mp4, avi, mkv 等)")
    output_filename: Optional[str] = Field(None, description="输出文件名（不含扩展名）")
    reencode: bool = Field(False, description="是否重新编码")
    preserve_quality: bool = Field(True, description="是否保持原始质量")
    audio_bitrate: Optional[str] = Field(None, description="音频比特率 (如 192k)")
    video_bitrate: Optional[str] = Field(None, description="视频比特率 (如 5000k)")
    output_resolution: Optional[str] = Field(None, description="输出分辨率 (如 1920x1080)")


class MergeResponse(BaseModel):
    """合并响应"""
    success: bool
    message: str
    task_id: Optional[str] = None
    output_file_id: Optional[str] = None
    output_path: Optional[str] = None


class MergeProgress(BaseModel):
    """合并进度"""
    task_id: str
    status: str  # pending, processing, completed, failed, cancelled
    progress: float  # 0-100
    message: str
    output_file_id: Optional[str] = None
    error: Optional[str] = None


class FileInfo(BaseModel):
    """文件信息"""
    id: str
    name: str
    path: str
    type: str  # audio 或 video
    size: int
    duration: Optional[float] = None


class ReplaceAudioRequest(BaseModel):
    """替换视频音轨请求"""
    video_file_id: str = Field(..., description="要替换音轨的视频文件 ID")
    audio_file_id: str = Field(..., description="提供新音轨的音频文件 ID")


# ============== Helper Functions ==============

def get_file_info(file_id: str) -> Optional[MediaFile]:
    """从数据库获取文件信息并转换为 MediaFile"""
    db = get_db()
    file_record = db.get_file(file_id)
    if not file_record:
        return None

    ext = Path(file_record.original_filename).suffix.lower()
    if ext in ['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a', '.wma', '.opus']:
        file_type = 'audio'
    elif ext in ['.mp4', '.avi', '.mkv', '.mov', '.wmv', '.flv', '.webm', '.m4v', '.mpg', '.mpeg']:
        file_type = 'video'
    else:
        return None

    full_path = db.get_full_file_path(file_record.file_path)

    return MediaFile(
        path=str(full_path),
        name=file_record.original_filename,
        extension=ext,
        file_type=file_type,
        size=file_record.file_size,
        duration=file_record.duration
    )


def get_video_resolution(file_path: str) -> Optional[Tuple[int, int]]:
    """用 ffprobe 获取视频分辨率 (width, height)，失败返回 None"""
    try:
        cmd = [
            "ffprobe", "-v", "quiet", "-print_format", "json",
            "-select_streams", "v:0", "-show_entries", "stream=width,height",
            file_path,
        ]
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
        if result.returncode != 0:
            return None
        data = json.loads(result.stdout)
        streams = data.get("streams") or []
        if not streams:
            return None
        w = streams[0].get("width")
        h = streams[0].get("height")
        if w is not None and h is not None:
            return (int(w), int(h))
        return None
    except Exception:
        return None


def _load_merge_task(task_id: str) -> dict:
    """进度/取消接口统一从离线队列读任务；非合并类任务视作不存在。"""
    task = get_db().get_offline_task(task_id)
    if not task or task.get("type") not in MERGE_TASK_TYPES:
        raise HTTPException(status_code=404, detail="任务不存在")
    return task


# ============== Routes ==============

@router.post("/start", response_model=MergeResponse)
async def start_merge(request: MergeRequest):
    """校验后把合并交给离线任务队列，立即返回 task_id。

    ffmpeg 合并可能跑几分钟，不能再挂在 HTTP 请求的 BackgroundTasks 上：
    进程重启会丢任务，也没有优先级、暂停与统一取消。
    """
    if len(request.file_ids) < 2:
        raise HTTPException(status_code=400, detail="至少需要两个文件才能合并")

    db = get_db()
    for file_id in request.file_ids:
        if not db.get_file(file_id):
            raise HTTPException(status_code=404, detail=f"文件不存在: {file_id}")

    task = enqueue_task(
        "media_merge",
        "媒体文件合并",
        payload={
            "file_ids": request.file_ids,
            "output_format": request.output_format,
            "output_filename": request.output_filename,
            "reencode": request.reencode,
            "preserve_quality": request.preserve_quality,
            "audio_bitrate": request.audio_bitrate,
            "video_bitrate": request.video_bitrate,
            "output_resolution": request.output_resolution,
        },
    )
    return MergeResponse(success=True, message="合并任务已启动", task_id=task["id"])


@router.get("/progress/{task_id}", response_model=MergeProgress)
async def get_progress(task_id: str):
    """把离线任务状态映射成旧前端的合并进度结构。"""
    task = _load_merge_task(task_id)
    result = task.get("result") or {}
    # 队列状态是 canceled，旧前端契约是 cancelled
    status = "cancelled" if task["status"] == "canceled" else task["status"]
    return MergeProgress(
        task_id=task_id,
        status=status,
        progress=float(task.get("progress") or 0),
        message=task.get("message") or "",
        output_file_id=result.get("output_file_id"),
        error=task.get("error"),
    )


@router.post("/cancel/{task_id}")
async def cancel_merge(task_id: str):
    """通过离线队列取消：排队中直接取消，执行中由 worker 感知取消请求。"""
    task = _load_merge_task(task_id)
    if task["status"] in ("completed", "failed", "canceled"):
        raise HTTPException(status_code=400, detail=f"任务已{task['status']}，无法取消")
    get_db().cancel_offline_task(task_id)
    return {"success": True, "message": "已发送取消请求"}


@router.get("/supported-formats")
async def get_supported_formats():
    """获取支持的文件格式"""
    return {
        "audio": {
            "extensions": [".mp3", ".wav", ".flac", ".aac", ".ogg", ".m4a", ".wma", ".opus"],
            "description": "支持的音频格式"
        },
        "video": {
            "extensions": [".mp4", ".avi", ".mkv", ".mov", ".wmv", ".flv", ".webm", ".m4v", ".mpg", ".mpeg"],
            "description": "支持的视频格式"
        }
    }


@router.post("/validate")
async def validate_files(file_ids: List[str]):
    """验证文件是否可以合并（存在、类型一致、格式支持）。"""
    if len(file_ids) < 2:
        return {
            "valid": False,
            "message": "至少需要两个文件",
            "files": []
        }

    db = get_db()
    files = []
    errors = []

    for file_id in file_ids:
        file_record = db.get_file(file_id)
        if not file_record:
            errors.append(f"文件不存在: {file_id}")
            continue

        file_info = get_file_info(file_id)
        if not file_info:
            errors.append(f"不支持的文件格式: {file_record.original_filename}")
            continue

        files.append({
            "id": file_id,
            "name": file_info.name,
            "type": file_info.file_type,
            "size": file_info.size,
            "duration": file_info.duration
        })

    if len(files) >= 2:
        file_types = set(f["type"] for f in files)
        if len(file_types) > 1:
            errors.append("不能合并不同类型的文件（音频和视频不能混合）")

    return {
        "valid": len(errors) == 0 and len(files) >= 2,
        "message": "; ".join(errors) if errors else "验证通过",
        "files": files,
        "errors": errors
    }


# ============== 替换视频音轨 ==============

@router.post("/replace-audio")
def replace_audio(request: ReplaceAudioRequest):
    """校验后把替换音轨交给离线任务队列，返回 task_id 供前端轮询。

    ffmpeg 最长可跑 10 分钟，不能让 HTTP 请求一直等到结束。
    """
    db = get_db()

    video = db.get_file(request.video_file_id)
    if not video:
        raise HTTPException(status_code=404, detail="视频文件不存在")
    if video.file_type != "video":
        raise HTTPException(status_code=400, detail="只能替换视频文件的音轨")

    audio = db.get_file(request.audio_file_id)
    if not audio:
        raise HTTPException(status_code=404, detail="音频文件不存在")
    if audio.file_type != "audio":
        raise HTTPException(status_code=400, detail="请选择音频文件作为新音轨")

    task = enqueue_task(
        "media_replace_audio",
        f"替换音轨 · {video.original_filename}",
        payload={
            "video_file_id": request.video_file_id,
            "audio_file_id": request.audio_file_id,
        },
    )
    return {"task_id": task["id"], "status": "pending"}
