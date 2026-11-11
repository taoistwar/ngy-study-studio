"""
Main application entry point.

FastAPI server providing REST API for React/Electron frontend.
"""

import logging
import os
import traceback
import warnings
from contextlib import asynccontextmanager
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from api.telemetry import (
    record_exception,
    setup_logging,
    setup_telemetry,
    shutdown_telemetry,
)

# 日志必须在导入业务模块前初始化，才能覆盖各模块的 import 期日志
setup_logging()
logger = logging.getLogger(__name__)

# Suppress library warnings
warnings.filterwarnings("ignore", message="PySoundFile failed.*")
warnings.filterwarnings("ignore", message=".*__audioread_load.*Deprecated")

# Import REST API routers
from api.auth import ensure_bootstrap_superadmin, purge_expired_sessions, resolve_user_from_request  # noqa: E402
from api.db.file_manager import FILES_DIR, get_db  # noqa: E402
from api.prompts import ensure_templates  # noqa: E402
from api.router import asr_router, auth_router, convert_projects_router, courses_router, files_router, help_router, history_router, interpretation_router, languages_router, lesson_versions_router, llm_router, merge_router, offline_tasks_router, prompts_router, settings_router, tts_router, users_router  # noqa: E402
from api.utils import CHUNK_SIZE, get_mime_type  # noqa: E402


def _content_disposition_attachment(filename: str) -> str:
    """Build Content-Disposition header value; use RFC 5987 filename* for non-ASCII (HTTP headers must be latin-1)."""
    try:
        filename.encode("ascii")
        return f'attachment; filename="{filename}"'
    except UnicodeEncodeError:
        fallback = "download"
        if "." in filename:
            ext = filename.rsplit(".", 1)[-1]
            fallback = f"download.{ext}"
        return f'attachment; filename="{fallback}"; filename*=UTF-8\'\'{quote(filename)}'


# ============== Application Lifespan ==============


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan handler."""
    logger.info("Starting ASR Service...")
    try:
        get_db()
        logger.info("Database initialized successfully")
    except Exception as e:
        logger.error(f"Failed to initialize database: {e}\n{traceback.format_exc()}")
        raise
    # 首次启动建初始超级管理员；补齐全语言的内置提示词模板（已有编辑不动）
    ensure_bootstrap_superadmin()
    ensure_templates(get_db())
    purge_expired_sessions()
    # 流式识别引擎不做启动预热：显存可能被 TTS / 离线识别占用，预热会失败并白占显存，
    # 改为首个流式会话（WebSocket start）到来时才懒加载（见 api/asr/streaming.py）。
    # GPU 驻留策略：默认启动不加载模型；空闲 N 分钟（全局配置，默认 5）自动卸载释放显存。
    from api.gpu_idle import start_idle_watcher, stop_idle_watcher, warmup_on_startup

    warmup_on_startup()
    start_idle_watcher()
    # 离线任务 worker：统一消费识别/合成/预览等长任务
    from api.offline_task_manager import start_worker, stop_worker

    start_worker()
    logger.info("Offline task worker scheduled")
    yield
    stop_idle_watcher()
    stop_worker()
    shutdown_telemetry()
    logger.info("Shutting down ASR Service...")


# ============== FastAPI App ==============


app = FastAPI(
    title="ASR Service",
    description="语音识别服务",
    version="2.0.0",
    lifespan=lifespan,
)

# 必须早于中间件栈构建：instrument_app 会改写 build_middleware_stack
setup_telemetry(app)


# ============== Exception Handlers ==============


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    """Handle HTTP exceptions with detailed logging."""
    logger.warning(
        "HTTP %s error on %s %s: %s",
        exc.status_code,
        request.method,
        request.url,
        exc.detail,
    )
    if exc.status_code >= 500:
        record_exception(exc)
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail},
    )


@app.exception_handler(Exception)
async def general_exception_handler(request: Request, exc: Exception):
    """Handle all uncaught exceptions with detailed logging."""
    record_exception(exc)
    logger.error(
        "Unhandled exception on %s %s:\nException: %s: %s\nTraceback:\n%s",
        request.method,
        request.url,
        type(exc).__name__,
        exc,
        traceback.format_exc(),
    )
    return JSONResponse(
        status_code=500,
        content={"detail": f"Internal server error: {str(exc)}"},
    )


# ============== 登录鉴权 ==============

# 只有登录接口匿名可访问；其余 /api/* 都要求有效会话。
# 注意：这里必须在 CORS 之前注册，Starlette 后注册的中间件在外层，
# 否则 401 响应会绕过 CORS，浏览器只能看到跨域错误而看不到「未登录」。
PUBLIC_API_PATHS = {"/api/auth/login"}


@app.middleware("http")
async def authenticate_request(request: Request, call_next):
    """Require a valid session for every /api/* call and expose it as request.state.user."""
    path = request.url.path
    if request.method == "OPTIONS" or not path.startswith("/api/") or path in PUBLIC_API_PATHS:
        return await call_next(request)
    if not resolve_user_from_request(request):
        return JSONResponse(status_code=401, content={"detail": "未登录或登录已过期"})
    return await call_next(request)


# CORS middleware for React frontend
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # In production, specify the actual origin
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# Mount static files for audio storage
app.mount("/static/files", StaticFiles(directory=str(FILES_DIR)), name="files")

# Mount REST API routers
app.include_router(files_router)
app.include_router(courses_router)
app.include_router(lesson_versions_router)
app.include_router(convert_projects_router)
app.include_router(asr_router)
app.include_router(history_router)
app.include_router(help_router)
app.include_router(merge_router)
app.include_router(offline_tasks_router)
app.include_router(settings_router)
app.include_router(tts_router)
app.include_router(interpretation_router)
app.include_router(llm_router)
app.include_router(languages_router)
app.include_router(auth_router)
app.include_router(users_router)
app.include_router(prompts_router)


# ============== Streaming Audio Endpoints ==============


@app.get("/media/{file_id}")
async def stream_media(file_id: str, request: Request, download: bool = False):
    """Stream media file with Range request support."""
    db = get_db()
    file_record = db.get_file(file_id)

    if not file_record:
        raise HTTPException(status_code=404, detail="文件不存在")

    file_path = db.get_full_file_path(file_record.file_path)
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="文件路径不存在")

    file_size = file_path.stat().st_size
    mime_type = get_mime_type(file_record.original_filename)

    range_header = request.headers.get("range")

    if range_header:
        range_match = range_header.replace("bytes=", "").split("-")
        start = int(range_match[0]) if range_match[0] else 0
        end = int(range_match[1]) if range_match[1] else file_size - 1

        if start >= file_size:
            raise HTTPException(status_code=416, detail="Requested range not satisfiable")

        end = min(end, file_size - 1)
        content_length = end - start + 1

        def iter_file():
            with open(file_path, "rb") as f:
                f.seek(start)
                remaining = content_length
                while remaining > 0:
                    chunk_size = min(CHUNK_SIZE, remaining)
                    data = f.read(chunk_size)
                    if not data:
                        break
                    remaining -= len(data)
                    yield data

        headers = {
            "Content-Range": f"bytes {start}-{end}/{file_size}",
            "Accept-Ranges": "bytes",
            "Content-Length": str(content_length),
            "Content-Type": mime_type,
        }

        if download:
            headers["Content-Disposition"] = _content_disposition_attachment(file_record.original_filename)

        return StreamingResponse(
            iter_file(),
            status_code=206,
            headers=headers,
            media_type=mime_type,
        )

    else:

        def iter_file():
            with open(file_path, "rb") as f:
                while True:
                    data = f.read(CHUNK_SIZE)
                    if not data:
                        break
                    yield data

        headers = {
            "Accept-Ranges": "bytes",
            "Content-Length": str(file_size),
            "Content-Type": mime_type,
        }

        if download:
            headers["Content-Disposition"] = _content_disposition_attachment(file_record.original_filename)

        return StreamingResponse(
            iter_file(),
            headers=headers,
            media_type=mime_type,
        )


@app.get("/media/{file_id}/info")
async def get_media_info_api(file_id: str):
    """Get media file information."""
    db = get_db()
    file_record = db.get_file(file_id)

    if not file_record:
        raise HTTPException(status_code=404, detail="文件不存在")

    file_path = db.get_full_file_path(file_record.file_path)
    file_size = file_path.stat().st_size if file_path.exists() else 0

    return {
        "id": file_record.id,
        "filename": file_record.original_filename,
        "file_type": file_record.file_type,
        "mime_type": get_mime_type(file_record.original_filename),
        "size": file_size,
        "duration": file_record.duration,
        "sample_rate": file_record.sample_rate,
        "channels": file_record.channels,
        "stream_url": f"/media/{file_id}",
    }


# ============== Main Entry Point ==============


if __name__ == "__main__":
    import argparse

    import uvicorn

    parser = argparse.ArgumentParser(description="Study Studio 后端服务")
    parser.add_argument(
        "--reload",
        action="store_true",
        help="监听 .py 改动自动重载，仅用于开发调试",
    )
    parser.add_argument(
        "--client",
        action="store_true",
        help="客户端模式：模型加载后空闲一段时间自动卸载，释放显存与内存（启动不预热）",
    )
    args = parser.parse_args()

    # 客户端模式开关：写入环境变量（reload 子进程靠它继承），再显式设置给空闲回收模块
    from api.gpu_idle import set_client_mode

    os.environ["STUDY_CLIENT_MODE"] = "1" if args.client else "0"
    set_client_mode(args.client)
    if args.client:
        logger.info("已开启客户端模式：模型空闲后将自动卸载，避免长期占用显存 / 内存")

    if args.reload:
        # watchfiles 会对 logs/、data/ 的写入也打 INFO（离线任务 worker 持续写库时刷屏），
        # 关掉它自己的日志；真正的重载提示仍由 uvicorn 的 "Reloading..." 输出。
        logging.getLogger("watchfiles").setLevel(logging.WARNING)
        # reload 模式必须传导入字符串，uvicorn 才能在子进程里重建 app；
        # 默认只监听当前目录下的 *.py（.venv、__pycache__ 已由 uvicorn 排除），
        # 因此 data/ 里的 SQLite 写入和 logs/ 日志不会触发重载。
        uvicorn.run("main:app", host="0.0.0.0", port=7860, reload=True)
    else:
        uvicorn.run(app, host="0.0.0.0", port=7860)
