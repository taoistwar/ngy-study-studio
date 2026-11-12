/**
 * 语音合成：音色、试听、拆分、合成与配音。
 */

import type { FileRecord } from "@/types";

import { api } from "./client";

// ==================== TTS API ====================

export interface TTSSpeaker {
  id: string;
  name: string;
}

export interface TTSVoice {
  id: string;
  name: string;
  type: "builtin" | "cloned" | "designed";
  ref_audio_file_id?: string | null;
  ref_text?: string | null;
  instruct?: string | null;
  created_at?: string;
  /** 克隆音色的参考音频已被删除，合成会失败 */
  ref_audio_missing?: boolean;
}

export interface TTSPreviewText {
  id: string;
  text: string;
  sort_order: number;
  created_at: string;
}

export interface TTSPreviewStatusItem {
  voice_id: string;
  preview_text_id: string;
  file_id: string;
  speed?: number | null;
  language?: string | null;
}

export interface TTSAuditionItem {
  preview_text_id: string;
  take_index: number;
  file_id: string;
  seed: number;
}

export interface TTSAuditionParams {
  preview_text_id?: string;
  language?: string;
  n?: number;
  base_seed?: number;
}

export interface TTSPreviewGenerateParams {
  mode: "all" | "voice" | "one" | "texts";
  voice_id?: string;
  preview_text_id?: string;
  preview_text_ids?: string[];
  language?: string;
  speed?: number;
  priority?: number;
}

export interface TTSPreviewGenerateProgress {
  task_id: string;
  status: "pending" | "processing" | "completed" | "failed" | "canceled";
  progress: number;
  message: string;
  total: number;
  generated: number;
  skipped: number;
  errors?: Array<{ voice_id: string; preview_text_id: string; error: string }>;
  error?: string | null;
}

// 预览合成单条就要数分钟，后端已改为后台任务：启动后拿 task_id，再轮询进度。
const PREVIEW_POLL_INTERVAL_MS = 1000;

const startPreviewGenerate = async (
  params: TTSPreviewGenerateParams
): Promise<{ task_id: string; status: string; total: number }> => {
  const response = await api.post("/tts/preview/generate", params);
  return response.data;
};

const getPreviewGenerateProgress = async (
  taskId: string
): Promise<TTSPreviewGenerateProgress> => {
  const response = await api.get(`/tts/preview/generate/progress/${taskId}`);
  return response.data;
};

export interface TTSTaskProgress {
  task_id: string;
  status: "pending" | "processing" | "completed" | "failed" | "canceled";
  progress: number;
  message: string;
  total: number;
  done: number;
  elapsed: number;
  result: FileRecord | null;
  error?: string | null;
}

export interface TTSSplitChunk {
  index: number;
  text: string;
  chars: number;
}

export interface TTSSplitResult {
  max_chars: number;
  total: number;
  chunks: TTSSplitChunk[];
}

// 单句合成与配音也可能跑十几分钟，后端同样改成了后台任务：启动后轮询进度，
// 避免单个长请求撞上 10 分钟超时，前端误报「合成失败」而后端其实还在跑。
const TASK_POLL_INTERVAL_MS = 1000;

const getTtsTaskProgress = async (taskId: string): Promise<TTSTaskProgress> => {
  const response = await api.get(`/tts/tasks/${taskId}`);
  return response.data;
};

const waitTtsTask = async (
  taskId: string,
  onProgress?: (progress: TTSTaskProgress) => void
): Promise<FileRecord> => {
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, TASK_POLL_INTERVAL_MS));
    const progress = await getTtsTaskProgress(taskId);
    onProgress?.(progress);
    if (progress.status === "completed") {
      if (!progress.result) throw new Error("任务已完成，但没有返回生成的文件");
      return progress.result;
    }
    if (progress.status === "failed" || progress.status === "canceled") {
      throw new Error(progress.error || progress.message || "合成失败");
    }
  }
};


export const ttsApi = {
  getSpeakers: async (): Promise<{ speakers: TTSSpeaker[] }> => {
    const response = await api.get("/tts/speakers");
    return response.data;
  },

  getVoices: async (): Promise<{ voices: TTSVoice[] }> => {
    const response = await api.get("/tts/voices");
    return response.data;
  },

  cloneVoice: async (params: {
    name: string;
    ref_audio_file_id: string;
    ref_text?: string;
  }): Promise<TTSVoice> => {
    const response = await api.post("/tts/voices/clone", {
      name: params.name,
      ref_audio_file_id: params.ref_audio_file_id,
      ref_text: params.ref_text ?? "",
    });
    return response.data;
  },

  designVoice: async (params: { name: string; instruct: string }): Promise<TTSVoice> => {
    const response = await api.post("/tts/voices/design", {
      name: params.name,
      instruct: params.instruct,
    });
    return response.data;
  },

  // 编辑克隆/设计音色：克隆改名称/参考音频/参考文本，设计改名称/语音描述
  updateVoice: async (
    voiceId: string,
    params: {
      name?: string;
      ref_audio_file_id?: string;
      ref_text?: string;
      instruct?: string;
    }
  ): Promise<TTSVoice> => {
    const response = await api.put(`/tts/voices/${voiceId}`, params);
    return response.data;
  },

  deleteVoice: async (voiceId: string): Promise<void> => {
    await api.delete(`/tts/voices/${voiceId}`);
  },

  // 单句合成：启动后台任务并轮询，直到生成完成返回文件
  generate: async (
    params: {
      text: string;
      voice_id: string;
      language?: string;
      speed?: number;
      folder_id?: string | null;
      parent_id?: string | null;
      /** 分段合成流程里单独重做某一段时传入，结果按「片段音频」单独落库 */
      segment_index?: number;
    },
    onProgress?: (progress: TTSTaskProgress) => void
  ): Promise<FileRecord> => {
    const response = await api.post("/tts/generate", {
      text: params.text,
      voice_id: params.voice_id,
      language: params.language ?? "zh",
      speed: params.speed ?? 1.0,
      folder_id: params.folder_id ?? undefined,
      parent_id: params.parent_id ?? undefined,
      segment_index: params.segment_index,
    });
    return waitTtsTask(response.data.task_id, onProgress);
  },

  /** 按合成时的分段规则取回文本分段，供页面列出每段文本并逐段合成 */
  splitText: async (text: string, maxChars?: number): Promise<TTSSplitResult> => {
    const response = await api.post("/tts/split", { text, max_chars: maxChars });
    return response.data;
  },

  /** 手工把若干段音频按顺序拼成整段（片段重新生成后由用户触发） */
  compose: async (params: {
    file_ids: string[];
    filename?: string;
    folder_id?: string | null;
    parent_id?: string | null;
  }): Promise<FileRecord> => {
    const response = await api.post("/tts/compose", {
      file_ids: params.file_ids,
      filename: params.filename,
      folder_id: params.folder_id ?? undefined,
      parent_id: params.parent_id ?? undefined,
    });
    return response.data;
  },

  getTaskProgress: getTtsTaskProgress,

  // ---------- TTS voice preview ----------
  previewTexts: {
    list: async (): Promise<{ items: TTSPreviewText[] }> => {
      const response = await api.get("/tts/preview-texts");
      return response.data;
    },
    create: async (params: { text: string; sort_order?: number }): Promise<TTSPreviewText> => {
      const response = await api.post("/tts/preview-texts", {
        text: params.text,
        sort_order: params.sort_order ?? 0,
      });
      return response.data;
    },
    update: async (
      id: string,
      params: { text?: string; sort_order?: number }
    ): Promise<TTSPreviewText> => {
      const response = await api.put(`/tts/preview-texts/${id}`, params);
      return response.data;
    },
    delete: async (id: string): Promise<void> => {
      await api.delete(`/tts/preview-texts/${id}`);
    },
  },
  getPreviewStatus: async (): Promise<{ items: TTSPreviewStatusItem[] }> => {
    const response = await api.get("/tts/preview/status");
    return response.data;
  },

  // 设计音色「候选试听」：提交后台任务生成多版不同种子的候选，轮询进度复用预览任务接口
  auditionVoice: async (
    voiceId: string,
    params: TTSAuditionParams
  ): Promise<{ task_id: string; status: string; total: number }> => {
    const response = await api.post(`/tts/voices/${voiceId}/audition`, {
      preview_text_id: params.preview_text_id ?? undefined,
      language: params.language ?? "zh",
      n: params.n ?? 3,
      base_seed: params.base_seed ?? 0,
    });
    return response.data;
  },

  // 查询某设计音色的候选试听列表（不传 preview_text_id 返回全部预览文本的候选）
  getAuditions: async (
    voiceId: string,
    previewTextId?: string
  ): Promise<{ items: TTSAuditionItem[] }> => {
    const response = await api.get(`/tts/voices/${voiceId}/auditions`, {
      params: previewTextId ? { preview_text_id: previewTextId } : {},
    });
    return response.data;
  },

  // 把设计音色锁定为克隆：用挑中的候选试听音频作为参考音频，后续合成走克隆路径，音色长期稳定
  lockVoice: async (
    voiceId: string,
    params: { preview_file_id: string; preview_text_id?: string }
  ): Promise<TTSVoice> => {
    const response = await api.post(`/tts/voices/${voiceId}/lock`, {
      preview_file_id: params.preview_file_id,
      preview_text_id: params.preview_text_id ?? undefined,
    });
    return response.data;
  },
  startPreviewGenerate,
  getPreviewGenerateProgress,
  // 启动生成任务并轮询到结束；onProgress 每次轮询回调，最终返回汇总结果
  generatePreviewAudios: async (
    params: TTSPreviewGenerateParams,
    onProgress?: (progress: TTSPreviewGenerateProgress) => void
  ): Promise<TTSPreviewGenerateProgress> => {
    const { task_id } = await startPreviewGenerate(params);
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, PREVIEW_POLL_INTERVAL_MS));
      const progress = await getPreviewGenerateProgress(task_id);
      onProgress?.(progress);
      if (progress.status === "completed") return progress;
      if (progress.status === "failed" || progress.status === "canceled") {
        throw new Error(progress.error || progress.message || "生成任务失败");
      }
    }
  },
};
