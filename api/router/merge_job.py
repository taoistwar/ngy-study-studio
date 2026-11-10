"""媒体合并 / 替换音轨的离线任务执行体。

HTTP 层只做校验与入队（见 ``merge.py``）：ffmpeg 合并、进度回写、取消
都在这里由后台 worker 执行，任务状态持久化在 SQLite 队列里。
"""

import logging
import tempfile
import threading
from pathlib import Path

from api.db.file_manager import get_db
from api.media_merger.core import MediaMerger, MergeOptions
from api.media_merger.exceptions import CancelledError
from api.media_merger.file_manager import FileManager
from api.media_merger.replace_audio import replace_audio_track
from api.offline_task_manager import TaskCancelled
from api.utils import format_duration

from .merge import get_file_info, get_video_resolution

logger = logging.getLogger(__name__)


def _check_cancelled(state) -> None:
    checker = getattr(state, "check_cancelled", None)
    if callable(checker):
        checker()


def _start_cancel_watcher(state, merger: MediaMerger) -> threading.Event:
    """取消请求存在 DB 里，另起线程轮询并及时终止正在跑的 ffmpeg。

    ffmpeg 的 communicate() 是阻塞的，只靠进度回调无法在编码途中响应取消。
    """
    stop = threading.Event()
    task_id = getattr(state, "_task_id", "")
    if not task_id:
        return stop

    def _watch() -> None:
        while not stop.wait(1.0):
            try:
                if get_db().is_offline_task_cancel_requested(task_id):
                    merger.cancel()
                    return
            except Exception:
                logger.exception("检查合并取消状态失败：%s", task_id)
                return

    threading.Thread(target=_watch, daemon=True, name="merge-cancel-watch").start()
    return stop


def run_media_merge_job(state: dict, payload: dict) -> None:
    """按顺序合并文件，产物入库并把 output_file_id 写进任务结果。"""
    db = get_db()
    file_ids = payload.get("file_ids") or []
    options = MergeOptions(
        output_format=payload.get("output_format"),
        output_resolution=payload.get("output_resolution"),
        audio_bitrate=payload.get("audio_bitrate"),
        video_bitrate=payload.get("video_bitrate"),
        preserve_quality=bool(payload.get("preserve_quality", True)),
        reencode=bool(payload.get("reencode", False)),
    )
    output_filename = payload.get("output_filename")
    merger = MediaMerger()
    file_manager = FileManager()

    state.set_stage("merge", "媒体合并")
    state["total"] = 100
    state["done"] = 0
    state["progress"] = 0.0
    state["message"] = "正在准备文件…"

    files = []
    for file_id in file_ids:
        _check_cancelled(state)
        info = get_file_info(file_id)
        if info:
            files.append(info)
            file_manager.files.append(info)
    if len(files) < 2:
        raise RuntimeError("至少需要两个文件才能合并")
    if len({f.file_type for f in files}) > 1:
        raise RuntimeError("不能合并不同类型的文件（音频和视频不能混合）")

    # 格式或分辨率不同时，即使用户未勾选重新编码，后台也强制重新编码
    if len({f.extension for f in files}) > 1:
        options.reencode = True
    if files[0].file_type == "video":
        resolutions = []
        for f in files:
            res = get_video_resolution(f.path)
            if res:
                resolutions.append(res)
        if len(resolutions) >= 2 and len(set(resolutions)) > 1:
            options.reencode = True

    ext = file_manager.get_common_extension()
    if options.output_format:
        ext = f".{options.output_format}"
    output_name = (
        f"{output_filename}{ext}"
        if output_filename
        else file_manager.generate_output_filename("merged")
    )
    temp_dir = Path(tempfile.gettempdir()) / "media_merge"
    temp_dir.mkdir(exist_ok=True)
    temp_output_path = temp_dir / output_name

    def on_progress(percent: float, message: str) -> None:
        value = min(max(float(percent), 0.0), 99.0)  # 100 留给产物入库之后
        state["progress"] = round(value, 1)
        state["done"] = int(value)
        state["message"] = message

    stop = _start_cancel_watcher(state, merger)
    try:
        merger.file_manager = file_manager
        result_path = merger.merge(
            str(temp_output_path), options=options, progress_callback=on_progress
        )
    except CancelledError as exc:
        raise TaskCancelled("任务已取消") from exc
    finally:
        stop.set()

    _check_cancelled(state)
    result_file = db.add_file(
        source_path=result_path,
        file_type=files[0].file_type,
        file_category="merge",
    )
    state["progress"] = 100.0
    state["done"] = 100
    state["message"] = "合并完成"
    state["result"] = {
        "output_file_id": result_file.id,
        "output_path": str(result_path),
    }


def run_replace_audio_job(state: dict, payload: dict) -> None:
    """替换视频音轨，产物入库并把新文件 id 写进任务结果。"""
    db = get_db()
    video = db.get_file(payload["video_file_id"])
    if not video:
        raise RuntimeError("视频文件不存在")
    if video.file_type != "video":
        raise RuntimeError("只能替换视频文件的音轨")
    audio = db.get_file(payload["audio_file_id"])
    if not audio:
        raise RuntimeError("音频文件不存在")
    if audio.file_type != "audio":
        raise RuntimeError("请选择音频文件作为新音轨")

    state.set_stage("replace_audio", "替换音轨")
    state["total"] = 1
    state["done"] = 0
    state["progress"] = 10.0
    state["message"] = "正在替换音轨（ffmpeg 可能耗时数分钟）…"
    _check_cancelled(state)

    video_path = db.get_full_file_path(video.file_path)
    audio_path = db.get_full_file_path(audio.file_path)
    ext = Path(video.original_filename).suffix.lower() or ".mp4"
    stem = Path(video.original_filename).stem or video.id

    task_id = getattr(state, "_task_id", "")

    def _cancel_requested() -> bool:
        return bool(task_id) and db.is_offline_task_cancel_requested(task_id)

    with tempfile.TemporaryDirectory(prefix="replace_audio_") as temp_dir:
        temp_output = Path(temp_dir) / f"{video.id}{ext}"
        try:
            # ffmpeg 最长跑 10 分钟，按取消请求随时杀掉子进程
            error = replace_audio_track(
                str(video_path),
                str(audio_path),
                str(temp_output),
                should_cancel=_cancel_requested,
            )
        except CancelledError as exc:
            raise TaskCancelled("任务已取消") from exc
        if error:
            raise RuntimeError(f"替换音频失败：{error}")
        _check_cancelled(state)
        new_file = db.add_file(
            source_path=str(temp_output),
            original_filename=f"{stem}_替换音频{ext}",
            file_type="video",
            file_category="convert",
            ref_id=video.id,
            folder_id=video.folder_id,
        )

    state["progress"] = 100.0
    state["done"] = 1
    message = f"音频替换完成，时长 {format_duration(new_file.duration)}"
    state["message"] = message
    state["result"] = {
        "new_file_id": new_file.id,
        "original_filename": new_file.original_filename,
        "message": message,
    }
