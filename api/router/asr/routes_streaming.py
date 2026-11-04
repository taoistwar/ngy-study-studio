"""录音上传与流式识别的入口。"""

import asyncio
import json
import logging
import shutil
import tempfile
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, File, Form, UploadFile
from fastapi.websockets import WebSocket, WebSocketDisconnect
from opentelemetry import context as otel_context
from opentelemetry import trace

from api.db.file_manager import get_db
from api.offline_task_manager import enqueue_task
from api.telemetry import get_tracer, record_exception

logger = logging.getLogger(__name__)

router = APIRouter()


@router.post("/realtime/upload")
async def realtime_upload(
    file: UploadFile = File(...),
    model_name: str = Form("Qwen3-ASR-1.7B"),
    priority: int = Form(0),
):
    """Upload a recording and enqueue it as an offline recognition task."""
    db = get_db()
    suffix = Path(file.filename or "recording.wav").suffix or ".wav"
    temp_path = ""
    try:
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
            shutil.copyfileobj(file.file, tmp)
            temp_path = tmp.name
        file_record = db.add_file(
            source_path=temp_path,
            original_filename=file.filename or f"recording{suffix}",
            file_type="audio",
        )
    finally:
        if temp_path:
            Path(temp_path).unlink(missing_ok=True)

    task = enqueue_task(
        "asr_realtime",
        f"录音识别 · {file_record.original_filename}",
        payload={"file_id": file_record.id, "model_name": model_name},
        priority=priority,
    )
    return {
        "task_id": task["id"],
        "status": "pending",
        "file_id": file_record.id,
        "source_type": "realtime",
    }


@router.websocket("/realtime")
async def realtime_streaming(websocket: WebSocket):
    """实时流式识别（vLLM backend，16k mono float32 PCM 分块输入）。

    协议：
      客户端 → 服务端（文本帧 JSON）:
        {"type": "start", "language": null, "chunk_size_sec": 2.0}
        {"type": "stop"}
      客户端 → 服务端（二进制帧）: 16k mono float32 PCM（任意长度分块）
      服务端 → 客户端（文本帧 JSON）:
        {"type": "loading", "message": "..."}   # 引擎首次加载中（约 2 分钟）
        {"type": "ready"}                       # 可以开始发送音频
        {"type": "partial", "text": "...", "language": "..."}
        {"type": "final", "text": "...", "duration": 12.3, "file_id": "...", "history_id": "..."}
        {"type": "error", "message": "..."}
    """
    import numpy as np

    from api.asr import streaming as streaming_asr

    await websocket.accept()
    session: Optional[streaming_asr.StreamingSession] = None
    # 一次 start→stop 算一个会话 span；不按音频帧建 span，否则记录量会失控
    session_span: Optional[trace.Span] = None
    session_token = None

    try:
        while True:
            message = await websocket.receive()
            if message.get("type") == "websocket.disconnect":
                break

            # ---------- 二进制帧：PCM 分块 ----------
            if message.get("bytes") is not None:
                if session is None:
                    await websocket.send_json({"type": "error", "message": "请先发送 start 消息"})
                    continue
                pcm = np.frombuffer(message["bytes"], dtype=np.float32)
                if pcm.size == 0:
                    continue
                text_before = session.text
                try:
                    await asyncio.to_thread(streaming_asr.sessions.feed, session, pcm)
                except Exception as e:
                    logger.error(f"流式识别解码失败: {e}")
                    await websocket.send_json({"type": "error", "message": f"识别失败: {e}"})
                    continue
                # 仅当本次解码产出新文本时才推送（每 250ms 一个 PCM 帧，避免刷屏）
                if session.text != text_before:
                    await websocket.send_json(
                        {
                            "type": "partial",
                            "text": session.text,
                            "language": session.detected_language,
                        }
                    )
                continue

            # ---------- 文本帧：控制消息 ----------
            if message.get("text") is None:
                continue
            try:
                payload = json.loads(message["text"] or "{}")
            except json.JSONDecodeError:
                await websocket.send_json({"type": "error", "message": "消息不是合法 JSON"})
                continue

            msg_type = payload.get("type")

            if msg_type == "start":
                if session is not None:
                    await websocket.send_json({"type": "error", "message": "会话已开始"})
                    continue
                if not streaming_asr.engine.is_loaded:
                    await websocket.send_json(
                        {"type": "loading", "message": "正在加载流式识别引擎（首次约 2 分钟）..."}
                    )
                try:
                    chunk_size_sec = float(payload.get("chunk_size_sec") or 2.0)
                except (TypeError, ValueError):
                    chunk_size_sec = 2.0
                chunk_size_sec = max(0.5, min(chunk_size_sec, 10.0))
                session_span = get_tracer(__name__).start_span(
                    "ws.asr.session",
                    attributes={
                        "asr.model": streaming_asr.MODEL_KEY,
                        "asr.chunk_size_sec": chunk_size_sec,
                        "asr.language": payload.get("language") or "",
                    },
                )
                session_token = otel_context.attach(
                    trace.set_span_in_context(session_span)
                )
                try:
                    session = await asyncio.to_thread(
                        streaming_asr.sessions.create,
                        payload.get("language") or None,
                        chunk_size_sec,
                    )
                    session_span.set_attribute("asr.session_id", session.session_id)
                except Exception as e:
                    session = None
                    record_exception(e)
                    session_span.end()
                    otel_context.detach(session_token)
                    session_span = None
                    session_token = None
                    logger.error(f"流式识别引擎启动失败: {e}")
                    await websocket.send_json({"type": "error", "message": f"引擎启动失败: {e}"})
                    continue
                await websocket.send_json({"type": "ready"})

            elif msg_type == "stop":
                if session is None:
                    await websocket.send_json({"type": "error", "message": "没有进行中的识别"})
                    continue
                finished = session
                session = None
                duration = len(finished.audio) / streaming_asr.SAMPLE_RATE
                try:
                    await asyncio.to_thread(streaming_asr.sessions.finish, finished)
                    file_id, history_id = await asyncio.to_thread(
                        streaming_asr.save_session_audio, finished, get_db()
                    )
                except Exception as e:
                    record_exception(e)
                    logger.error(f"流式识别收尾失败: {e}")
                    await websocket.send_json({"type": "error", "message": f"保存结果失败: {e}"})
                    continue
                finally:
                    if session_span is not None:
                        session_span.set_attribute(
                            "asr.audio.duration_s", round(duration, 2)
                        )
                        session_span.set_attribute(
                            "asr.text_chars", len(finished.text or "")
                        )
                        session_span.end()
                        if session_token is not None:
                            otel_context.detach(session_token)
                        session_span = None
                        session_token = None
                await websocket.send_json(
                    {
                        "type": "final",
                        "text": finished.text,
                        "language": finished.detected_language,
                        "duration": round(duration, 2),
                        "file_id": file_id,
                        "history_id": history_id,
                    }
                )

            else:
                await websocket.send_json({"type": "error", "message": f"未知消息类型: {msg_type}"})

    except WebSocketDisconnect:
        pass
    except Exception as e:
        record_exception(e)
        logger.error(f"流式识别连接异常: {e}")
        try:
            await websocket.close(code=1011, reason=str(e)[:120])
        except Exception:
            pass
    finally:
        if session_span is not None:
            session_span.set_attribute("asr.session.aborted", True)
            session_span.end()
            if session_token is not None:
                otel_context.detach(session_token)
        if session is not None:
            streaming_asr.sessions.drop(session)
