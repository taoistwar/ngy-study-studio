"""
媒体文件合并 API 路由
支持音频和视频文件的合并功能
"""

import json
import os
import subprocess
import tempfile
import shutil
from pathlib import Path
from typing import List, Optional, Tuple
from datetime import datetime

from fastapi import APIRouter, HTTPException, BackgroundTasks, Query
from pydantic import BaseModel, Field

from api.media_merger.core import MediaMerger, MergeOptions
from api.media_merger.file_manager import FileManager, MediaFile
from api.media_merger.exceptions import MergeError, CancelledError, UnsupportedFormatError
from api.media_merger.replace_audio import replace_audio_track
from api.db.file_manager import get_db
from api.telemetry import get_tracer, record_exception
from api.utils import format_duration

router = APIRouter(prefix="/api/merge", tags=["merge"])

# 存储正在进行的合并任务
_merge_tasks: dict = {}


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

def _get_file_info(file_id: str) -> Optional[MediaFile]:
    """从数据库获取文件信息并转换为 MediaFile"""
    db = get_db()
    file_record = db.get_file(file_id)
    if not file_record:
        return None
    
    # 确定文件类型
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


def _generate_task_id() -> str:
    """生成任务ID"""
    return f"merge_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{os.urandom(4).hex()}"


def _get_video_resolution(file_path: str) -> Optional[Tuple[int, int]]:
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


def _perform_merge(
    task_id: str,
    file_ids: List[str],
    options: MergeOptions,
    output_filename: Optional[str]
):
    """在后台执行合并任务"""
    merger = MediaMerger()
    file_manager = FileManager()
    span = get_tracer(__name__).start_span(
        "media.merge",
        attributes={
            "media.task_id": task_id,
            "media.input_count": len(file_ids),
            "media.output_filename": output_filename or "",
            "media.reencode": bool(options.reencode),
        },
    )

    try:
        # 更新任务状态
        _merge_tasks[task_id]["status"] = "processing"
        _merge_tasks[task_id]["progress"] = 5
        _merge_tasks[task_id]["message"] = "正在准备文件..."
        
        # 添加文件到管理器
        files = []
        for file_id in file_ids:
            file_info = _get_file_info(file_id)
            if file_info:
                files.append(file_info)
                file_manager.files.append(file_info)
        
        if len(files) < 2:
            _merge_tasks[task_id]["status"] = "failed"
            _merge_tasks[task_id]["error"] = "至少需要两个文件才能合并"
            return
        
        # 检查文件类型一致性
        file_types = set(f.file_type for f in files)
        if len(file_types) > 1:
            _merge_tasks[task_id]["status"] = "failed"
            _merge_tasks[task_id]["error"] = "不能合并不同类型的文件（音频和视频不能混合）"
            return

        # 格式或分辨率不同时，即使用户未勾选重新编码，后台也强制重新编码
        extensions = [f.extension for f in files]
        if len(set(extensions)) > 1:
            options.reencode = True
        if files[0].file_type == "video":
            resolutions = []
            for f in files:
                res = _get_video_resolution(f.path)
                if res:
                    resolutions.append(res)
            if len(resolutions) >= 2 and len(set(resolutions)) > 1:
                options.reencode = True
        
        # 生成输出路径
        db = get_db()
        ext = file_manager.get_common_extension()
        if options.output_format:
            ext = f".{options.output_format}"
        
        if output_filename:
            output_name = f"{output_filename}{ext}"
        else:
            output_name = file_manager.generate_output_filename("merged")
        
        # 使用临时目录
        temp_dir = Path(tempfile.gettempdir()) / "media_merge"
        temp_dir.mkdir(exist_ok=True)
        temp_output_path = temp_dir / output_name
        
        # 进度回调
        def progress_callback(percent: float, message: str):
            _merge_tasks[task_id]["progress"] = percent
            _merge_tasks[task_id]["message"] = message
        
        # 执行合并
        merger.file_manager = file_manager
        result_path = merger.merge(
            str(temp_output_path),
            options=options,
            progress_callback=progress_callback
        )
        
        # 将结果文件添加到数据库
        result_file = db.add_file(
            source_path=result_path,
            file_type=files[0].file_type,
            file_category="merge"
        )
        
        # 更新任务状态
        _merge_tasks[task_id]["status"] = "completed"
        _merge_tasks[task_id]["progress"] = 100
        _merge_tasks[task_id]["message"] = "合并完成"
        _merge_tasks[task_id]["output_file_id"] = result_file.id
        _merge_tasks[task_id]["output_path"] = str(result_path)
        
    except CancelledError:
        _merge_tasks[task_id]["status"] = "cancelled"
        _merge_tasks[task_id]["message"] = "已取消"
    except Exception as e:
        record_exception(e)
        _merge_tasks[task_id]["status"] = "failed"
        _merge_tasks[task_id]["error"] = str(e)
        _merge_tasks[task_id]["message"] = f"合并失败: {str(e)}"
    finally:
        span.set_attribute(
            "media.status", _merge_tasks[task_id].get("status") or "unknown"
        )
        span.set_attribute(
            "media.progress", float(_merge_tasks[task_id].get("progress") or 0)
        )
        span.end()


# ============== Routes ==============

@router.post("/start", response_model=MergeResponse)
async def start_merge(
    request: MergeRequest,
    background_tasks: BackgroundTasks
):
    """
    开始合并任务
    
    - file_ids: 要合并的文件ID列表（按顺序）
    - output_format: 输出格式（可选）
    - output_filename: 输出文件名（不含扩展名，可选）
    - reencode: 是否重新编码（处理不同格式/分辨率时启用）
    - preserve_quality: 是否保持原始质量
    """
    if len(request.file_ids) < 2:
        raise HTTPException(status_code=400, detail="至少需要两个文件才能合并")
    
    # 验证所有文件是否存在
    db = get_db()
    for file_id in request.file_ids:
        file_record = db.get_file(file_id)
        if not file_record:
            raise HTTPException(status_code=404, detail=f"文件不存在: {file_id}")
    
    # 生成任务ID
    task_id = _generate_task_id()
    
    # 初始化任务状态
    _merge_tasks[task_id] = {
        "task_id": task_id,
        "status": "pending",
        "progress": 0,
        "message": "等待开始...",
        "output_file_id": None,
        "error": None
    }
    
    # 准备合并选项
    options = MergeOptions(
        output_format=request.output_format,
        reencode=request.reencode,
        preserve_quality=request.preserve_quality,
        audio_bitrate=request.audio_bitrate,
        video_bitrate=request.video_bitrate,
        output_resolution=request.output_resolution
    )
    
    # 在后台执行合并
    background_tasks.add_task(
        _perform_merge,
        task_id,
        request.file_ids,
        options,
        request.output_filename
    )
    
    return MergeResponse(
        success=True,
        message="合并任务已启动",
        task_id=task_id
    )


@router.get("/progress/{task_id}", response_model=MergeProgress)
async def get_progress(task_id: str):
    """获取合并任务进度"""
    if task_id not in _merge_tasks:
        raise HTTPException(status_code=404, detail="任务不存在")
    
    task = _merge_tasks[task_id]
    return MergeProgress(
        task_id=task_id,
        status=task["status"],
        progress=task["progress"],
        message=task["message"],
        output_file_id=task.get("output_file_id"),
        error=task.get("error")
    )


@router.post("/cancel/{task_id}")
async def cancel_merge(task_id: str):
    """取消合并任务"""
    if task_id not in _merge_tasks:
        raise HTTPException(status_code=404, detail="任务不存在")
    
    task = _merge_tasks[task_id]
    if task["status"] in ["completed", "failed", "cancelled"]:
        raise HTTPException(status_code=400, detail=f"任务已{task['status']}，无法取消")
    
    # 标记为取消（后台任务会检查此状态）
    task["status"] = "cancelled"
    task["message"] = "正在取消..."
    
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
    """
    验证文件是否可以合并
    
    检查：
    - 所有文件是否存在
    - 文件类型是否一致（不能混音频和视频）
    - 文件格式是否支持
    """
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
        
        file_info = _get_file_info(file_id)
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
    
    # 检查类型一致性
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
    """
    把视频文件的音轨替换为指定音频，生成一个新的视频文件

    - 视频画面直接流复制，不重新编码
    - 输出容器沿用原视频扩展名，音频按容器重新编码
    - 时长以视频为准：音频不足补静音，超出部分被截断
    - 原视频保持不变，新文件归类为 convert

    （同步函数：ffmpeg 会在 FastAPI 线程池里跑，不阻塞事件循环）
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

    video_path = db.get_full_file_path(video.file_path)
    audio_path = db.get_full_file_path(audio.file_path)
    ext = Path(video.original_filename).suffix.lower() or ".mp4"
    stem = Path(video.original_filename).stem or video.id

    with tempfile.TemporaryDirectory(prefix="replace_audio_") as temp_dir:
        temp_output = Path(temp_dir) / f"{video.id}{ext}"
        error = replace_audio_track(str(video_path), str(audio_path), str(temp_output))
        if error:
            raise HTTPException(status_code=400, detail=f"替换音频失败：{error}")

        new_file = db.add_file(
            source_path=str(temp_output),
            original_filename=f"{stem}_替换音频{ext}",
            file_type="video",
            file_category="convert",
            ref_id=video.id,
            folder_id=video.folder_id,
        )

    return {
        "success": True,
        "message": f"音频替换完成，时长 {format_duration(new_file.duration)}",
        "new_file_id": new_file.id,
        "original_filename": new_file.original_filename,
    }
