"""流式识别（vLLM backend）+ 会话管理。

背景与约束：
- Qwen3-ASR 的流式推理只有 vLLM backend 支持（transformers backend 调
  `streaming_transcribe` 会直接抛 ValueError），因此这里单独维护一套 vLLM 引擎。
- 引擎常驻显存（权重约 3.9GB + KV cache），与 TTS / 离线识别（transformers backend）
  在 10G 卡上不能共存：TTS 或离线识别加载模型前必须先调用 `release_streaming_engine()`
  （已挂到 api/asr/__init__.py 与 api/tts/model.py 的释放钩子里）。
- 引擎加载约 2 分钟（读 3.9GB 权重 + vLLM 初始化），不做启动预热：显存被 TTS /
  离线识别占着时预热必然失败，因此改为首个流式会话（`start` 消息）到来时才懒加载。

协议入口见 api/router/asr.py 的 WebSocket `/api/asr/realtime`。
"""

from __future__ import annotations

import logging
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, Optional

import numpy as np

from api.config import MODELS_DIR
from api.gpu import GPU_LOCK, free_cuda_cache
from api.telemetry import get_tracer

logger = logging.getLogger(__name__)

SAMPLE_RATE = 16000
MODEL_KEY = "Qwen3-ASR-1.7B"
MODEL_ID = "Qwen/Qwen3-ASR-1.7B"

# 会话超过该时长无活动则回收（不落库）
SESSION_IDLE_TIMEOUT_SEC = 30 * 60


def _model_dir() -> str:
    return str(MODELS_DIR / "Qwen" / "Qwen3-ASR-1.7B")


def _pick_engine_params() -> dict:
    """按当前可用显存选择 KV cache 大小与序列长度上限。

    本机是 WSL + 10G 卡且显存会被宿主机占用一部分，vLLM 的
    `gpu_memory_utilization`（按总显存比例估算）在这里不可靠，因此显式指定
    `kv_cache_memory_bytes`；`gpu_memory_utilization` 只用于通过 vLLM 的启动前检查。
    """
    import torch

    free_bytes, total_bytes = torch.cuda.mem_get_info()
    free_gib = free_bytes / (1024 ** 3)
    if free_gib >= 7.5:
        kv_bytes, max_len = 2 * 1024 ** 3, 16384
    elif free_gib >= 6.2:
        kv_bytes, max_len = 1 * 1024 ** 3, 8192
    elif free_gib >= 5.2:
        kv_bytes, max_len = 512 * 1024 ** 2, 4352
    else:
        raise RuntimeError(
            f"可用显存不足（{free_gib:.1f} GiB），无法启动流式识别引擎；"
            "请等待 TTS/离线识别任务结束后重试"
        )
    total_gib = total_bytes / (1024 ** 3)
    util = min(0.6, max(0.3, (free_gib - 0.8) / total_gib))
    return {
        "gpu_memory_utilization": round(util, 2),
        "kv_cache_memory_bytes": kv_bytes,
        "max_model_len": max_len,
    }


class StreamingEngine:
    """vLLM 流式 ASR 引擎（单例；懒加载 + 显式释放）。"""

    _instance: Optional["StreamingEngine"] = None
    _instance_lock = threading.Lock()

    def __new__(cls) -> "StreamingEngine":
        if cls._instance is None:
            with cls._instance_lock:
                if cls._instance is None:
                    inst = super().__new__(cls)
                    inst._model = None
                    inst._load_lock = threading.RLock()
                    cls._instance = inst
        return cls._instance

    @property
    def is_loaded(self) -> bool:
        return self._model is not None

    def ensure_loaded(self, progress=None):
        """加载（或复用）引擎。首次加载约 2 分钟，期间持有 GPU_LOCK。

        只在真正需要解码时调用（首个流式会话的 start / feed），不做启动预热：
        启动时显存可能被 TTS 或离线识别占着，预热必然失败且会白白挤掉别的模型。

        Args:
            progress: 可选回调，用于向前端推送加载阶段说明。
        """
        with self._load_lock:
            if self._model is not None:
                return self._model
            with GPU_LOCK:
                if self._model is not None:
                    return self._model
                # 10G 卡放不下多套模型：先释放 TTS 与 transformers ASR 的显存
                self._release_other_models()
                params = _pick_engine_params()
                if progress:
                    progress(f"启动 vLLM 引擎（KV {params['kv_cache_memory_bytes'] // 1024 // 1024}MB，"
                             f"最长 {params['max_model_len']} tokens）...")
                logger.info("启动 vLLM 流式引擎: %s", params)
                from qwen_asr import Qwen3ASRModel

                with get_tracer(__name__).start_as_current_span(
                    "stream.engine.load",
                    attributes={
                        "model.name": MODEL_KEY,
                        "model.id": MODEL_ID,
                        "vllm.max_model_len": params.get("max_model_len", 0),
                    },
                ):
                    self._model = Qwen3ASRModel.LLM(
                        model=_model_dir(),
                        max_inference_batch_size=16,
                        max_new_tokens=256,
                        enforce_eager=True,
                        **params,
                    )
                logger.info("流式识别引擎加载完成")
                return self._model

    @staticmethod
    def _release_other_models() -> None:
        try:
            from api.tts.model import release_tts_models

            release_tts_models()
        except Exception:
            pass
        try:
            from api.asr import ASRModel

            ASRModel.release()
        except Exception:
            pass

    def release(self, only_if_idle: bool = False) -> bool:
        """释放引擎显存；调用方需保证没有活跃解码（会话侧由解码锁串行化）。

        only_if_idle=True（空闲回收用）时，先确认没有进行中的会话再释放：
        会话状态挂在引擎实例上，释放后那条会话就断了。判定放在 _load_lock 内，
        避免「刚判断完就有新会话用上即将被释放的引擎」。

        Returns:
            本次是否真的释放了显存。
        """
        with self._load_lock:
            if only_if_idle and sessions.active_count() > 0:
                return False
            if self._model is None:
                return False
            with GPU_LOCK:
                model = self._model
                self._model = None
                del model
                free_cuda_cache()
                logger.info("已释放流式识别引擎显存")
                return True

    def start_state(self, language: Optional[str], chunk_size_sec: float):
        with GPU_LOCK:
            model = self.ensure_loaded()
            return model.init_streaming_state(language=language, chunk_size_sec=chunk_size_sec)

    def decode(self, state, pcm: np.ndarray):
        with GPU_LOCK:
            model = self.ensure_loaded()
            return model.streaming_transcribe(pcm, state)

    def finish_state(self, state):
        with GPU_LOCK:
            model = self.ensure_loaded()
            return model.finish_streaming_transcribe(state)


@dataclass
class StreamingSession:
    session_id: str
    state: object
    language: Optional[str] = None
    created_at: float = field(default_factory=time.time)
    last_active: float = field(default_factory=time.time)

    @property
    def text(self) -> str:
        return getattr(self.state, "text", "") or ""

    @property
    def detected_language(self) -> str:
        return getattr(self.state, "language", "") or ""

    @property
    def audio(self) -> np.ndarray:
        audio = getattr(self.state, "audio_accum", None)
        if audio is None:
            return np.zeros((0,), dtype=np.float32)
        return audio


class StreamingSessionManager:
    """会话注册表 + 全局解码锁（vLLM 流式限制单流，同一时刻只解一个会话）。"""

    def __init__(self) -> None:
        self._sessions: Dict[str, StreamingSession] = {}
        self._lock = threading.Lock()
        self._decode_lock = threading.Lock()

    def create(
        self,
        language: Optional[str] = None,
        chunk_size_sec: float = 2.0,
    ) -> StreamingSession:
        self.sweep()
        state = engine.start_state(language=language, chunk_size_sec=chunk_size_sec)
        session = StreamingSession(
            session_id=uuid.uuid4().hex,
            state=state,
            language=language,
        )
        with self._lock:
            self._sessions[session.session_id] = session
        return session

    def feed(self, session: StreamingSession, pcm: np.ndarray) -> StreamingSession:
        """喂入一块 16k mono PCM；到齐一个 chunk 时会增量解码并更新 state.text。"""
        with self._decode_lock:
            session.state = engine.decode(session.state, pcm)
        session.last_active = time.time()
        return session

    def finish(self, session: StreamingSession) -> StreamingSession:
        with self._decode_lock:
            session.state = engine.finish_state(session.state)
        session.last_active = time.time()
        with self._lock:
            self._sessions.pop(session.session_id, None)
        return session

    def drop(self, session: StreamingSession) -> None:
        """丢弃会话（未正常 stop，不落库）。"""
        with self._lock:
            self._sessions.pop(session.session_id, None)

    def active_count(self) -> int:
        """当前未结束的会话数：有会话时不释放引擎，否则进行中的会话会断。"""
        with self._lock:
            return len(self._sessions)

    def sweep(self) -> None:
        now = time.time()
        with self._lock:
            stale = [
                s for s in self._sessions.values()
                if now - s.last_active > SESSION_IDLE_TIMEOUT_SEC
            ]
            for s in stale:
                self._sessions.pop(s.session_id, None)


def save_session_audio(session: StreamingSession, db) -> tuple[Optional[str], Optional[str]]:
    """把会话音频与文本落成「文件 + 识别历史」，返回 (file_id, history_id)。

    与录音识别（/api/asr/realtime/upload）一致：source_type 记为 realtime，
    文件进入文件管理，记录进入识别记录。
    """
    audio = session.audio
    text = session.text
    if audio is None or len(audio) == 0 or not text.strip():
        return None, None

    import soundfile as sf

    tmp_path = Path(tempfile.gettempdir()) / f"streaming_{session.session_id}.wav"
    sf.write(str(tmp_path), audio.astype(np.float32), SAMPLE_RATE)
    try:
        file_record = db.add_file(source_path=str(tmp_path), file_type="audio")
        history_id = db.add_asr_history(
            file_id=file_record.id,
            text=text,
            language=session.detected_language or None,
            model_name=MODEL_KEY,
            source_type="realtime",
        )
        return file_record.id, history_id
    finally:
        try:
            tmp_path.unlink()
        except OSError:
            pass


engine = StreamingEngine()
sessions = StreamingSessionManager()


def release_streaming_engine() -> None:
    """供 TTS / 离线识别加载模型前调用（见 api/asr/__init__.py 与 api/tts/model.py）。"""
    engine.release()
