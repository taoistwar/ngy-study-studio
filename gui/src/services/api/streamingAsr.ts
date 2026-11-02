/**
 * 流式识别：WebSocket 增量 PCM → 增量文本。
 */

import { API_BASE_URL } from "./client";

// ==================== 流式识别 API（WebSocket：增量 PCM → 增量文本） ====================

export interface StreamingAsrFinal {
  text: string;
  language?: string;
  duration?: number;
  file_id?: string | null;
  history_id?: string | null;
}

export interface StreamingAsrCallbacks {
  /** 引擎首次加载中（约 2 分钟） */
  onLoading?: (message: string) => void;
  /** 会话就绪，可以开始发送音频 */
  onReady?: () => void;
  /** 增量识别文本（每次为全量覆盖） */
  onPartial?: (text: string, language: string) => void;
  /** 服务端已收尾并保存结果 */
  onFinal?: (result: StreamingAsrFinal) => void;
  onError?: (message: string) => void;
  onClose?: () => void;
}

export interface StreamingAsrConnection {
  start: (options?: { language?: string | null; chunkSizeSec?: number }) => void;
  /** 发送 16k 单声道 float32 PCM 分块 */
  sendAudio: (pcm: Float32Array) => void;
  stop: () => void;
  close: () => void;
}

export const streamingAsrApi = {
  createConnection(callbacks: StreamingAsrCallbacks): StreamingAsrConnection {
    const ws = new WebSocket(`${API_BASE_URL.replace("http", "ws")}/asr/realtime`);
    ws.binaryType = "arraybuffer";

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data as string);
        switch (data.type) {
          case "loading":
            callbacks.onLoading?.(data.message || "正在加载流式识别引擎...");
            break;
          case "ready":
            callbacks.onReady?.();
            break;
          case "partial":
            callbacks.onPartial?.(data.text ?? "", data.language ?? "");
            break;
          case "final":
            callbacks.onFinal?.(data as StreamingAsrFinal);
            break;
          case "error":
            callbacks.onError?.(data.message || "未知错误");
            break;
          default:
            break;
        }
      } catch {
        // 忽略非 JSON 消息
      }
    };
    // WebSocket 是异步连接：CONNECTING 阶段先缓冲消息，onopen 后按序补发
    let opened = false;
    const queue: Array<string | ArrayBufferView> = [];
    const sendOrQueue = (message: string | ArrayBufferView) => {
      if (opened && ws.readyState === WebSocket.OPEN) {
        ws.send(message);
      } else if (ws.readyState === WebSocket.CONNECTING) {
        queue.push(message);
      }
      // CLOSING / CLOSED：丢弃
    };

    ws.onopen = () => {
      opened = true;
      const buffered = queue.splice(0);
      for (const message of buffered) {
        if (ws.readyState !== WebSocket.OPEN) break;
        ws.send(message);
      }
    };
    ws.onclose = () => callbacks.onClose?.();
    ws.onerror = () => callbacks.onError?.("WebSocket 连接出错，请确认后端服务已启动");

    return {
      start: (options) =>
        sendOrQueue(
          JSON.stringify({
            type: "start",
            language: options?.language ?? null,
            chunk_size_sec: options?.chunkSizeSec ?? 2.0,
          })
        ),
      sendAudio: (pcm) => {
        // 复制一份独立内存再发送（slice 结果为独立 buffer，避免 byteOffset 差异）
        sendOrQueue(pcm.slice());
      },
      stop: () => sendOrQueue(JSON.stringify({ type: "stop" })),
      close: () => ws.close(),
    };
  },
};
