/**
 * 录音识别：后台任务轮询与识别接口。
 */

import type { ASRHistory, LongAudioASRResult } from "@/types";

import { API_BASE_URL, api, handleApiError } from "./client";

// ==================== ASR 识别 API ====================

// 识别是分钟级的活（模型加载 + 逐段推理，长音频更久），后端已改成后台任务：
// POST 只登记任务并立即返回，前端拿 task_id 轮询进度，避免长请求撞上 10 分钟超时、
// 前端误报「识别失败」而后端其实还在跑。
const ASR_TASK_POLL_INTERVAL_MS = 1000;

export interface ASRTaskProgress {
  task_id: string;
  status: "pending" | "processing" | "completed" | "failed" | "canceled";
  progress: number;
  message: string;
  total: number;
  done: number;
  elapsed: number;
  result: LongAudioASRResult | ASRHistory | null;
  error?: string | null;
}

const getRecognizeTaskProgress = async (taskId: string): Promise<ASRTaskProgress> => {
  const response = await api.get(`/asr/tasks/${taskId}`);
  return response.data;
};

const waitRecognizeTask = async <T = LongAudioASRResult>(
  taskId: string,
  onProgress?: (progress: ASRTaskProgress) => void
): Promise<T> => {
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, ASR_TASK_POLL_INTERVAL_MS));
    const progress = await getRecognizeTaskProgress(taskId);
    onProgress?.(progress);
    if (progress.status === "completed") {
      if (!progress.result) throw new Error("识别任务已完成，但没有返回识别结果");
      return progress.result as T;
    }
    if (progress.status === "failed" || progress.status === "canceled") {
      throw new Error(progress.error || progress.message || "识别失败");
    }
  }
};

export const asrApi = {
  // 离线识别 - 已有文件（支持长音频自动拆分；内部走后台任务 + 进度轮询）
  recognizeFile: async (
    fileId: string,
    modelName: string = "Qwen3-ASR-1.7B",
    maxSplitDuration?: number,
    options?: { generateLyrics?: boolean; generateSubtitle?: boolean; generateText?: boolean },
    fileType?: "audio" | "video",
    onProgress?: (progress: ASRTaskProgress) => void
  ): Promise<LongAudioASRResult> => {
    try {
      const payload: {
        model_name: string;
        max_split_duration?: number;
        generate_lyrics?: boolean;
        generate_subtitle?: boolean;
        generate_text?: boolean;
      } = { model_name: modelName };
      if (maxSplitDuration) {
        payload.max_split_duration = maxSplitDuration;
      }
      if (options?.generateLyrics) {
        payload.generate_lyrics = true;
      }
      if (options?.generateSubtitle) {
        payload.generate_subtitle = true;
      }
      if (options?.generateText) {
        payload.generate_text = true;
      }

      let url = `/asr/offline/${fileId}`;
      if (fileType === "audio") {
        url = `/asr/offline/audio/${fileId}`;
      } else if (fileType === "video") {
        url = `/asr/offline/video/${fileId}`;
      }

      const response = await api.post(url, payload);
      const taskId: string | undefined = response.data?.task_id;
      if (!taskId) {
        // 兼容旧版同步返回
        return response.data;
      }
      return await waitRecognizeTask(taskId, onProgress);
    } catch (error) {
      handleApiError(error);
    }
  },

  // 获取长音频合并识别结果
  getMergedResult: async (fileId: string): Promise<LongAudioASRResult> => {
    try {
      const response = await api.get(`/asr/offline/${fileId}/merged`);
      return response.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  // 录音识别 - HTTP上传
  recognizeRealtime: async (
    file: File,
    modelName: string = "Qwen3-ASR-1.7B",
    onProgress?: (progress: ASRTaskProgress) => void
  ): Promise<ASRHistory> => {
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("model_name", modelName);
      const response = await api.post(`/asr/realtime/upload`, formData, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      const taskId: string | undefined = response.data?.task_id;
      if (!taskId) return response.data;
      return await waitRecognizeTask<ASRHistory>(taskId, onProgress);
    } catch (error) {
      handleApiError(error);
    }
  },

  // 流式识别 WebSocket（旧接口，保留避免破坏引用；请使用 streamingAsrApi）
  createRealtimeConnection: (onMessage: (data: { text: string; is_final: boolean }) => void): WebSocket => {
    const ws = new WebSocket(`${API_BASE_URL.replace("http", "ws")}/asr/realtime`);
    ws.onmessage = (event) => {
      const data = JSON.parse(event.data);
      onMessage(data);
    };
    return ws;
  },
};
