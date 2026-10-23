"""OpenTelemetry tracing 与标准 logging 的统一初始化入口。

设计约定：
- trace 只写本地 ``logs/traces.jsonl``（零外部依赖）；``OTEL_TRACE_CONSOLE=1`` 时额外打到控制台。
- 日志仍是人可读文本，由 ``TraceContextFilter`` 注入 ``trace_id`` / ``span_id``，便于与追踪互查。
- ``OTEL_ENABLED=0`` 时不注册任何 provider，tracer 保持 no-op。
"""

import json
import logging
import os
import sys
import threading
import time
from datetime import datetime, timezone
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Any, Dict, List, Optional

from opentelemetry import propagate, trace
from opentelemetry.sdk.trace.export import SpanExporter, SpanExportResult

LOGS_DIR = Path(__file__).resolve().parent.parent / "logs"
LOG_FILE = LOGS_DIR / "asr_app.log"
TRACE_FILE = LOGS_DIR / "traces.jsonl"

LOG_FORMAT = (
    "%(asctime)s - %(name)s - %(levelname)s "
    "- [trace=%(trace_id)s span=%(span_id)s] %(message)s"
)

# 第三方库日志过多，统一压到 WARNING，避免淹没业务日志
_NOISY_LOGGERS = (
    "httpx",
    "httpcore",
    "urllib3",
    "vllm",
    "torch",
    "transformers",
    "huggingface_hub",
    "modelscope",
    "matplotlib",
    "numba",
    "PIL",
)

_logging_ready = False
_provider: Optional[Any] = None


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def sql_logging_enabled() -> bool:
    """是否输出 SQL 明细（默认关闭，避免每句查询都刷一条带 trace_id 的日志）。"""
    return _env_bool("LOG_SQL", False)


class TraceContextFilter(logging.Filter):
    """把当前 span 的 trace_id / span_id 注入日志记录。"""

    def filter(self, record: logging.LogRecord) -> bool:
        span_context = trace.get_current_span().get_span_context()
        if span_context.is_valid:
            record.trace_id = format(span_context.trace_id, "032x")
            record.span_id = format(span_context.span_id, "016x")
        else:
            record.trace_id = "-"
            record.span_id = "-"
        return True


def _build_handlers() -> List[logging.Handler]:
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    formatter = logging.Formatter(LOG_FORMAT)

    console = logging.StreamHandler(sys.stderr)
    console.setFormatter(formatter)

    file_handler = RotatingFileHandler(
        LOG_FILE,
        maxBytes=10 * 1024 * 1024,
        backupCount=5,
        encoding="utf-8",
    )
    file_handler.setFormatter(formatter)

    for handler in (console, file_handler):
        handler.addFilter(TraceContextFilter())
    return [console, file_handler]


def setup_logging() -> None:
    """初始化根日志（控制台 + 滚动文件），重复调用无副作用。"""
    global _logging_ready
    if _logging_ready:
        return
    _logging_ready = True

    root = logging.getLogger()
    level_name = (os.environ.get("LOG_LEVEL") or "INFO").upper()
    root.setLevel(getattr(logging, level_name, logging.INFO))

    # 只挂自己的 handler，保留宿主（uvicorn 等）已配置的
    if not any(getattr(h, "_study_studio_handler", False) for h in root.handlers):
        for handler in _build_handlers():
            handler._study_studio_handler = True  # type: ignore[attr-defined]
            root.addHandler(handler)

    for name in _NOISY_LOGGERS:
        logging.getLogger(name).setLevel(logging.WARNING)

    if sql_logging_enabled():
        logging.getLogger("api.db.file_manager").setLevel(logging.DEBUG)


class JsonlSpanExporter(SpanExporter):
    """把 span 以每行一条 JSON 写入本地文件，超过上限自动轮转。"""

    def __init__(
        self,
        path: Path = TRACE_FILE,
        max_bytes: int = 50 * 1024 * 1024,
        backup_count: int = 3,
    ) -> None:
        self._path = path
        self._max_bytes = max_bytes
        self._backup_count = backup_count
        self._lock = threading.Lock()
        self._last_warn = 0.0

    def _rotate(self, incoming_bytes: int) -> None:
        try:
            if not self._path.exists():
                return
            if self._path.stat().st_size + incoming_bytes <= self._max_bytes:
                return
        except OSError:
            return
        for index in range(self._backup_count - 1, 0, -1):
            src = self._path.with_name(f"{self._path.name}.{index}")
            dst = self._path.with_name(f"{self._path.name}.{index + 1}")
            if src.exists():
                os.replace(src, dst)
        os.replace(self._path, self._path.with_name(f"{self._path.name}.1"))

    @staticmethod
    def _iso(nanoseconds: int) -> str:
        return datetime.fromtimestamp(
            nanoseconds / 1e9, tz=timezone.utc
        ).isoformat(timespec="milliseconds")

    def _to_record(self, span: Any) -> Dict[str, Any]:
        context = span.context
        parent_span_id = (
            format(span.parent.span_id, "016x") if span.parent is not None else None
        )
        return {
            "timestamp": self._iso(span.end_time),
            "trace_id": format(context.trace_id, "032x"),
            "span_id": format(context.span_id, "016x"),
            "parent_span_id": parent_span_id,
            "name": span.name,
            "kind": span.kind.name,
            "start_time": self._iso(span.start_time),
            "end_time": self._iso(span.end_time),
            "duration_ms": round((span.end_time - span.start_time) / 1e6, 3),
            "status": span.status.status_code.name,
            "status_description": span.status.description,
            "attributes": dict(span.attributes or {}),
            "events": [
                {
                    "name": event.name,
                    "timestamp": self._iso(event.timestamp),
                    "attributes": dict(event.attributes or {}),
                }
                for event in span.events
            ],
            "links": [
                {
                    "trace_id": format(link.context.trace_id, "032x"),
                    "span_id": format(link.context.span_id, "016x"),
                }
                for link in span.links
            ],
            "resource": dict(span.resource.attributes),
        }

    def _warn_once(self, exc: Exception) -> None:
        now = time.monotonic()
        if now - self._last_warn < 60:
            return
        self._last_warn = now
        logging.getLogger(__name__).warning("写入 trace 文件失败：%s", exc)

    def export(self, spans) -> SpanExportResult:
        try:
            payload = "".join(
                json.dumps(self._to_record(span), ensure_ascii=False, default=str) + "\n"
                for span in spans
            ).encode("utf-8")
            with self._lock:
                self._path.parent.mkdir(parents=True, exist_ok=True)
                self._rotate(len(payload))
                with open(self._path, "ab") as fh:
                    fh.write(payload)
            return SpanExportResult.SUCCESS
        except Exception as exc:  # noqa: BLE001 - 导出失败绝不能影响业务
            self._warn_once(exc)
            return SpanExportResult.FAILURE

    def shutdown(self) -> None:
        return None

    def force_flush(self, timeout_millis: int = 30000) -> bool:
        return True


def setup_telemetry(app: Optional[Any] = None) -> None:
    """初始化 TracerProvider、本地导出器与自动埋点，重复调用无副作用。"""
    global _provider
    if _provider is not None or not _env_bool("OTEL_ENABLED", True):
        return

    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import (
        BatchSpanProcessor,
        ConsoleSpanExporter,
        SimpleSpanProcessor,
    )
    from opentelemetry.sdk.trace.sampling import (
        ParentBased,
        TraceIdRatioBased,
    )

    try:
        ratio = float(os.environ.get("OTEL_TRACES_SAMPLER_ARG") or 1.0)
    except ValueError:
        ratio = 1.0
    ratio = min(max(ratio, 0.0), 1.0)

    resource = Resource.create(
        {
            "service.name": os.environ.get("OTEL_SERVICE_NAME") or "study-studio",
            "service.version": "2.0.0",
            "deployment.environment": "local",
        }
    )
    provider = TracerProvider(
        resource=resource,
        sampler=ParentBased(TraceIdRatioBased(ratio)),
    )
    provider.add_span_processor(
        BatchSpanProcessor(
            JsonlSpanExporter(),
            max_queue_size=4096,
            schedule_delay_millis=2000,
            max_export_batch_size=512,
        )
    )
    if _env_bool("OTEL_TRACE_CONSOLE", False):
        provider.add_span_processor(SimpleSpanProcessor(ConsoleSpanExporter()))

    trace.set_tracer_provider(provider)
    _provider = provider

    # 模型下载走 huggingface_hub / modelscope，不希望在追踪里出现
    os.environ.setdefault(
        "OTEL_PYTHON_HTTPX_EXCLUDED_URLS",
        "huggingface.co,hf-mirror.com,modelscope.cn",
    )
    try:
        from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor

        HTTPXClientInstrumentor().instrument()
    except Exception as exc:  # noqa: BLE001 - 埋点失败不影响服务
        logging.getLogger(__name__).warning("httpx 自动埋点失败：%s", exc)

    if app is not None:
        try:
            from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor

            FastAPIInstrumentor.instrument_app(
                app,
                # 播放/静态资源会产生分钟级长 span，且频率高
                excluded_urls="media/,static/",
                # 每个请求的 receive/send 子 span 只是噪声，保留 SERVER span 即可
                exclude_spans=["receive", "send"],
            )
        except Exception as exc:  # noqa: BLE001
            logging.getLogger(__name__).warning("FastAPI 自动埋点失败：%s", exc)


def shutdown_telemetry() -> None:
    """刷新并关闭 TracerProvider（服务退出前调用）。"""
    global _provider
    if _provider is None:
        return
    try:
        _provider.shutdown()
    except Exception as exc:  # noqa: BLE001
        logging.getLogger(__name__).warning("关闭 tracer 失败：%s", exc)
    finally:
        _provider = None


def get_tracer(name: str = "study-studio") -> trace.Tracer:
    """返回 tracer；未初始化时是 no-op tracer。"""
    return trace.get_tracer(name)


def record_exception(exception: BaseException) -> None:
    """把异常记录到当前 span（未处于 span 中时是空操作）。"""
    span = trace.get_current_span()
    if not span.is_recording():
        return
    span.record_exception(exception)
    span.set_status(trace.Status(trace.StatusCode.ERROR, str(exception)))


def inject_trace_context(payload: Dict[str, Any]) -> Dict[str, Any]:
    """把当前 trace 上下文写进任务 payload，供跨线程关联（Link）。"""
    carrier: Dict[str, str] = {}
    try:
        propagate.inject(carrier)
    except Exception:  # noqa: BLE001
        return payload
    if carrier.get("traceparent"):
        payload["traceparent"] = carrier["traceparent"]
        if carrier.get("tracestate"):
            payload["tracestate"] = carrier["tracestate"]
    return payload


def link_from_payload(payload: Dict[str, Any]) -> List[trace.Link]:
    """从任务 payload 还原发起时的 span，作为 Link 挂在任务 span 上。"""
    traceparent = (payload or {}).get("traceparent")
    if not traceparent:
        return []
    try:
        carrier = {"traceparent": traceparent}
        if payload.get("tracestate"):
            carrier["tracestate"] = payload["tracestate"]
        context = propagate.extract(carrier)
        span_context = trace.get_current_span(context).get_span_context()
    except Exception:  # noqa: BLE001
        return []
    return [trace.Link(span_context)] if span_context.is_valid else []
