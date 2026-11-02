import type { ApiResponse, ASRHistory, FileRecord, LongAudioASRResult, PaginatedResponse, Record } from "@/types";
import axios, { AxiosError } from "axios";
import { getAuthToken } from "@/services/authToken";

// API基础URL - Electron中指向本地后端
const API_BASE_URL = "http://localhost:7860/api";

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 600000, // 10 minutes for long audio ASR processing
});

/** 401 时由 auth store 注册的回调负责清状态并跳登录页 */
let unauthorizedHandler: (() => void) | null = null;
export const setUnauthorizedHandler = (handler: (() => void) | null) => {
  unauthorizedHandler = handler;
};

api.interceptors.request.use((config) => {
  const token = getAuthToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error?.response?.status === 401) unauthorizedHandler?.();
    return Promise.reject(error);
  }
);

// Error handling helper
const handleApiError = (error: unknown): never => {
  if (axios.isAxiosError(error)) {
    const axiosError = error as AxiosError<{ detail?: string }>;
    const detail = axiosError.response?.data?.detail;
    if (detail) {
      throw new Error(detail);
    }
    if (axiosError.message) {
      throw new Error(axiosError.message);
    }
  }
  if (error instanceof Error) {
    throw error;
  }
  throw new Error("Unknown error");
};

// ==================== 文件管理 API ====================

export interface Folder {
  id: string;
  name: string;
  parent_id: string | null;
  created_at: string;
  children?: Folder[];
}

export interface FolderTreeResponse {
  folders: Folder[];
  all_folders: Folder[];
}

export const fileApi = {
  // 获取文件列表
  getList: async (
    page: number = 1,
    pageSize: number = 20,
    folderId?: string | null,
    options?: {
      search?: string;
      searchId?: string;
      fileType?: string;
      fileCategory?: string;
      media_type?: 'audio' | 'video';
      sortBy?: string;
      sortOrder?: 'asc' | 'desc';
    }
  ): Promise<PaginatedResponse<FileRecord>> => {
    const params: Record<string, string | number> = { page, page_size: pageSize };
    if (folderId !== undefined) {
      params.folder_id = folderId || "null";
    }
    if (options?.search !== undefined && options.search !== '') {
      params.search = options.search;
    }
    if (options?.searchId !== undefined && options.searchId !== '') {
      params.search_id = options.searchId;
    }
    if (options?.fileType) {
      params.file_type = options.fileType;
    }
    if (options?.fileCategory) {
      params.file_category = options.fileCategory;
    }
    if (options?.media_type) {
      params.media_type = options.media_type;
    }
    if (options?.sortBy) {
      params.sort_by = options.sortBy;
    }
    if (options?.sortOrder) {
      params.sort_order = options.sortOrder;
    }
    const response = await api.get(`/files`, { params });
    return response.data;
  },

  // 获取所有目录的原始文件列表（用于媒体合并）
  getAllParents: async (
    page: number = 1,
    pageSize: number = 20,
    options?: { search?: string; media_type?: 'audio' | 'video' }
  ): Promise<PaginatedResponse<FileRecord>> => {
    const params: Record<string, string | number> = { page, page_size: pageSize };
    if (options?.search !== undefined && options.search !== '') {
      params.search = options.search;
    }
    if (options?.media_type) {
      params.media_type = options.media_type;
    }
    const response = await api.get(`/files/all-parents`, { params });
    return response.data;
  },

  // 获取文件详情
  get: async (fileId: string): Promise<FileRecord> => {
    const response = await api.get(`/files/${fileId}`);
    return response.data;
  },

  // 更新文件元数据（如描述）
  update: async (fileId: string, body: { description?: string | null }): Promise<FileRecord> => {
    const response = await api.patch(`/files/${fileId}`, body);
    return response.data;
  },

  // 上传文件，folderId 为左侧目录树当前选中的目录（null/未传为根目录）
  upload: async (file: File, folderId?: string | null, description?: string | null): Promise<FileRecord> => {
    const formData = new FormData();
    formData.append("file", file);
    if (description != null && String(description).trim() !== "") {
      formData.append("description", String(description).trim());
    }
    const params = new URLSearchParams();
    if (folderId !== undefined && folderId !== null && folderId !== "") {
      params.set("folder_id", folderId);
    }
    const query = params.toString();
    const url = query ? `/files/upload?${query}` : "/files/upload";
    const response = await api.post(url, formData, {
      headers: { "Content-Type": "multipart/form-data" },
    });
    return response.data;
  },

  // 批量上传文件，每个文件可有独立描述（descriptions 与 files 顺序一致）
  uploadBatch: async (
    files: File[],
    folderId?: string | null,
    descriptions?: (string | null)[],
  ): Promise<{
    results: Array<{
      id?: string;
      original_filename: string;
      file_size?: number;
      duration?: number;
      description?: string | null;
      already_exists?: boolean;
      message?: string;
      error?: string;
    }>;
  }> => {
    const formData = new FormData();
    files.forEach((file) => formData.append("files", file));
    const descList = descriptions ?? files.map(() => null);
    formData.append("descriptions", JSON.stringify(descList.map((d) => d ?? "")));
    const params = new URLSearchParams();
    if (folderId !== undefined && folderId !== null && folderId !== "") {
      params.set("folder_id", folderId);
    }
    const query = params.toString();
    const url = query ? `/files/upload-batch?${query}` : "/files/upload-batch";
    const response = await api.post(url, formData, {
      headers: { "Content-Type": "multipart/form-data" },
    });
    return response.data;
  },

  // 删除文件
  delete: async (fileId: string): Promise<ApiResponse> => {
    const response = await api.delete(`/files/${fileId}`);
    return response.data;
  },

  // 批量删除文件
  batchDelete: async (fileIds: string[]): Promise<ApiResponse<{ deleted_count: number }>> => {
    const response = await api.post(`/files/batch-delete`, { file_ids: fileIds });
    return response.data;
  },

  // 批量移动文件
  batchMove: async (fileIds: string[], folderId?: string | null): Promise<ApiResponse<{ moved_count: number }>> => {
    const response = await api.post(`/files/batch-move`, { file_ids: fileIds, folder_id: folderId });
    return response.data;
  },

  // 获取子文件
  getChildren: async (fileId: string, fileCategory?: "child" | "related"): Promise<FileRecord[]> => {
    const params = fileCategory ? { file_category: fileCategory } : {};
    const response = await api.get(`/files/${fileId}/children`, { params });
    return response.data;
  },

  // 删除所有子文件
  deleteChildren: async (fileId: string): Promise<ApiResponse<{ deleted_files: number; deleted_history: number }>> => {
    const response = await api.delete(`/files/${fileId}/children`);
    return response.data;
  },

  // 拆分音频（snapSearchSec：达到上限时向前回搜秒数，对齐停顿，0 为硬切）
  split: async (
    fileId: string,
    maxDuration: number = 300,
    snapSearchSec: number = 2.5
  ): Promise<ApiResponse> => {
    const response = await api.post(`/files/${fileId}/split`, {
      max_duration: maxDuration,
      snap_search_sec: snapSearchSec,
    });
    return response.data;
  },

  // 剪切音频
  trim: async (fileId: string, startTime: number, endTime: number): Promise<ApiResponse<{ new_file_id: string; duration: number }>> => {
    const response = await api.post(`/files/${fileId}/trim`, { start_time: startTime, end_time: endTime });
    return response.data;
  },

  // 格式转换
  convert: async (fileId: string, targetFormat: string, bitrate: string = "192k"): Promise<ApiResponse> => {
    const response = await api.post(`/files/${fileId}/convert`, { target_format: targetFormat, bitrate });
    return response.data;
  },

  // 获取音频流URL
  getStreamUrl: (fileId: string): string => {
    return `${API_BASE_URL.replace("/api", "")}/media/${fileId}`;
  },

  // 获取歌词/字幕文件解析内容（仅 lyrics / subtitles 类型）
  getContent: async (
    fileId: string
  ): Promise<{ content: string; lines: { time: number; text: string }[]; format: "lrc" | "srt" }> => {
    const response = await api.get(`/files/${fileId}/content`);
    return response.data;
  },

  // 翻译歌词/字幕为多种目标语言，返回新生成的文件列表
  translate: async (
    fileId: string,
    body: {
      provider_id: string;
      model_id: string;
      source_language: string;
      target_languages: string[];
      bilingual?: boolean;
    }
  ): Promise<{ files: { id: string; original_filename: string }[] }> => {
    const response = await api.post(`/files/${fileId}/translate`, body);
    return response.data;
  },

  // ==================== 文件夹 API ====================

  // 获取文件夹树
  getFolderTree: async (): Promise<FolderTreeResponse> => {
    const response = await api.get(`/files/folders/tree`);
    return response.data;
  },

  // 获取文件夹列表
  getFolders: async (parentId?: string | null): Promise<Folder[]> => {
    const params: Record<string, string> = {};
    if (parentId !== undefined) {
      params.parent_id = parentId || "null";
    }
    const response = await api.get(`/files/folders/list`, { params });
    return response.data;
  },

  // 创建文件夹
  createFolder: async (name: string, parentId?: string | null): Promise<Folder> => {
    const response = await api.post(`/files/folders`, { name, parent_id: parentId });
    return response.data;
  },

  // 获取文件夹详情
  getFolder: async (folderId: string): Promise<Folder> => {
    const response = await api.get(`/files/folders/${folderId}`);
    return response.data;
  },

  // 更新文件夹
  updateFolder: async (folderId: string, name: string): Promise<ApiResponse> => {
    const response = await api.put(`/files/folders/${folderId}`, { name });
    return response.data;
  },

  // 删除文件夹（递归删除子文件夹和文件）
  deleteFolder: async (folderId: string): Promise<ApiResponse<{ deleted_folders: number; deleted_files: number; deleted_children: number; deleted_history: number }>> => {
    const response = await api.delete(`/files/folders/${folderId}`);
    return response.data;
  },

  // 移动文件夹到新父级（parentId 为 null 表示根目录）
  moveFolder: async (folderId: string, parentId?: string | null): Promise<ApiResponse> => {
    const response = await api.put(`/files/folders/${folderId}/move`, { parent_id: parentId });
    return response.data;
  },

  // 移动文件到文件夹
  moveFile: async (fileId: string, folderId?: string | null): Promise<ApiResponse> => {
    const response = await api.post(`/files/${fileId}/move`, { folder_id: folderId });
    return response.data;
  },

  // 把文件设置为另一个文件的子文件（parentId 传 null 表示解除子文件关系）
  setParent: async (
    fileId: string,
    parentId: string | null
  ): Promise<ApiResponse<{ parent_id: string | null }>> => {
    const response = await api.post(`/files/${fileId}/set-parent`, { parent_id: parentId });
    return response.data;
  },
};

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
}

export interface TTSPreviewGenerateParams {
  mode: "all" | "voice" | "one";
  voice_id?: string;
  preview_text_id?: string;
  speed?: number;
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

// ---------- 离线合成记录：一条记录 + N 个片段离线任务 ----------

export type TtsRecordStatus =
  | "pending"
  | "processing"
  | "completed"
  | "partial"
  | "failed"
  | "canceled";

export type TtsRecordSegmentStatus = "pending" | "processing" | "success" | "error" | "canceled";

export interface TtsRecordSegment {
  index: number;
  text: string;
  chars: number;
  /** 配音记录：这一行在源字幕/歌词里的起始时间（秒） */
  start?: number | null;
  status: TtsRecordSegmentStatus;
  file_id?: string | null;
  error?: string | null;
  /** 该片段对应的离线任务 id，可与「离线任务」页对照 */
  task_id?: string | null;
}

/** 记录类型：单句文本合成按顺序拼接，字幕/歌词配音按起始时间混音 */
export type TtsRecordKind = "text" | "dub";

/** 合成记录（列表行，不含片段明细） */
export interface TtsSynthesisRecord {
  id: string;
  title: string;
  text: string;
  voice_id: string | null;
  voice_name: string | null;
  language: string | null;
  speed: number;
  folder_id: string | null;
  parent_id: string | null;
  link_as_child: boolean;
  kind: TtsRecordKind;
  /** 配音记录的字幕/歌词源文件 id */
  source_file_id: string | null;
  status: TtsRecordStatus;
  total: number;
  done: number;
  progress: number;
  message: string;
  error: string | null;
  result_file_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface TtsSynthesisRecordDetail extends TtsSynthesisRecord {
  segments: TtsRecordSegment[];
}

export interface TtsSynthesisRecordListResponse {
  items: TtsSynthesisRecord[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

export const ttsRecordApi = {
  /** 创建合成记录并提交所有片段离线任务，立即返回（不等待合成完成） */
  create: async (params: {
    text: string;
    voice_id: string;
    language?: string;
    speed?: number;
    folder_id?: string | null;
    parent_id?: string | null;
    link_as_child?: boolean;
    title?: string;
    priority?: number;
  }): Promise<TtsSynthesisRecordDetail> => {
    try {
      const response = await api.post("/tts/records", {
        text: params.text,
        voice_id: params.voice_id,
        language: params.language ?? "zh",
        speed: params.speed ?? 1.0,
        folder_id: params.folder_id ?? undefined,
        parent_id: params.parent_id ?? undefined,
        link_as_child: params.link_as_child ?? false,
        title: params.title,
        priority: params.priority ?? 0,
      });
      return response.data;
    } catch (error) {
      return handleApiError(error);
    }
  },

  /** 字幕/歌词配音：每行一个片段任务，全部完成后按行起始时间混成整段配音 */
  createDub: async (params: {
    subtitle_file_id?: string | null;
    lyrics_file_id?: string | null;
    title?: string;
    voice_id: string;
    language?: string;
    speed?: number;
    folder_id?: string | null;
    priority?: number;
  }): Promise<TtsSynthesisRecordDetail> => {
    try {
      const response = await api.post("/tts/dub/records", {
        subtitle_file_id: params.subtitle_file_id ?? undefined,
        lyrics_file_id: params.lyrics_file_id ?? undefined,
        title: params.title,
        voice_id: params.voice_id,
        language: params.language ?? "zh",
        speed: params.speed ?? 1.0,
        folder_id: params.folder_id ?? undefined,
        priority: params.priority ?? 0,
      });
      return response.data;
    } catch (error) {
      return handleApiError(error);
    }
  },

  list: async (params: {
    page?: number;
    page_size?: number;
    status?: string;
    search?: string;
  }): Promise<TtsSynthesisRecordListResponse> => {
    try {
      const response = await api.get("/tts/records", {
        params: {
          page: params.page ?? 1,
          page_size: params.page_size ?? 20,
          status: params.status || undefined,
          search: params.search || undefined,
        },
      });
      return response.data;
    } catch (error) {
      return handleApiError(error);
    }
  },

  get: async (recordId: string): Promise<TtsSynthesisRecordDetail> => {
    try {
      const response = await api.get(`/tts/records/${recordId}`);
      return response.data;
    } catch (error) {
      return handleApiError(error);
    }
  },

  /** 编辑标题与片段文本（文本变化后需要重新提交合成） */
  update: async (
    recordId: string,
    params: { title?: string; segments?: Array<{ index: number; text: string }> }
  ): Promise<TtsSynthesisRecordDetail> => {
    try {
      const response = await api.patch(`/tts/records/${recordId}`, params);
      return response.data;
    } catch (error) {
      return handleApiError(error);
    }
  },

  /** 为所有未完成的片段重新提交离线任务 */
  submit: async (recordId: string): Promise<TtsSynthesisRecordDetail> => {
    try {
      const response = await api.post(`/tts/records/${recordId}/submit`);
      return response.data;
    } catch (error) {
      return handleApiError(error);
    }
  },

  /** 单独重做某一段 */
  regenerateSegment: async (recordId: string, index: number): Promise<TtsSynthesisRecordDetail> => {
    try {
      const response = await api.post(`/tts/records/${recordId}/segments/${index}/regenerate`);
      return response.data;
    } catch (error) {
      return handleApiError(error);
    }
  },

  /** 手工把各段拼成整段音频 */
  compose: async (recordId: string): Promise<TtsSynthesisRecordDetail> => {
    try {
      const response = await api.post(`/tts/records/${recordId}/compose`);
      return response.data;
    } catch (error) {
      return handleApiError(error);
    }
  },

  cancel: async (recordId: string): Promise<TtsSynthesisRecordDetail> => {
    try {
      const response = await api.post(`/tts/records/${recordId}/cancel`);
      return response.data;
    } catch (error) {
      return handleApiError(error);
    }
  },

  remove: async (recordId: string): Promise<void> => {
    try {
      await api.delete(`/tts/records/${recordId}`);
    } catch (error) {
      handleApiError(error);
    }
  },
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

// ==================== 大模型提供方 / 模型 API ====================

export interface LlmModelItem {
  id: string;
  name: string;
  reasoning?: boolean;
  input?: string[];
  cost?: Record<string, number>;
  contextWindow?: number;
  maxTokens?: number;
}

/** 模型管理页用的行：模型 + 所属提供方 */
export interface LlmModelRow extends LlmModelItem {
  provider_id: string;
  provider_name: string;
  base_url: string;
}

export interface LlmProvider {
  id: string;
  name: string;
  base_url: string;
  api_key: string;
  api_type: string;
  /** 提供方级限流：该提供方 + base_url 每分钟最多请求次数，0 表示不限 */
  rpm: number;
  models: LlmModelItem[];
  created_at: string;
}

/** 新增/更新模型时的请求体 */
export interface LlmModelPayload {
  provider_id: string;
  id: string;
  name?: string;
  input?: string[];
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
}

export const llmApi = {
  listProviders: async (): Promise<{ providers: LlmProvider[] }> => {
    const response = await api.get("/llm/providers");
    return response.data;
  },

  getProvider: async (providerId: string): Promise<LlmProvider> => {
    const response = await api.get(`/llm/providers/${providerId}`);
    return response.data;
  },

  createProvider: async (params: {
    name: string;
    base_url: string;
    api_key: string;
    api_type?: string;
    rpm?: number;
    models?: LlmModelItem[] | Record<string, unknown>[];
  }): Promise<LlmProvider> => {
    const response = await api.post("/llm/providers", {
      name: params.name,
      base_url: params.base_url,
      api_key: params.api_key,
      api_type: params.api_type ?? "openai-completions",
      rpm: params.rpm ?? 0,
      models: params.models ?? [],
    });
    return response.data;
  },

  updateProvider: async (
    providerId: string,
    params: Partial<{
      name: string;
      base_url: string;
      api_key: string;
      api_type: string;
      rpm: number;
      models: LlmModelItem[] | Record<string, unknown>[];
    }>
  ): Promise<LlmProvider> => {
    const response = await api.put(`/llm/providers/${providerId}`, params);
    return response.data;
  },

  deleteProvider: async (providerId: string): Promise<{ success: boolean }> => {
    const response = await api.delete(`/llm/providers/${providerId}`);
    return response.data;
  },

  /** 列出所有提供方下的模型（可按提供方过滤） */
  listAllModels: async (providerId?: string): Promise<{ models: LlmModelRow[] }> => {
    const response = await api.get("/llm/models", {
      params: providerId ? { provider_id: providerId } : undefined,
    });
    return response.data;
  },

  createModel: async (params: LlmModelPayload): Promise<LlmModelRow> => {
    const response = await api.post("/llm/models", params);
    return response.data;
  },

  updateModel: async (params: LlmModelPayload): Promise<LlmModelRow> => {
    const response = await api.put("/llm/models", params);
    return response.data;
  },

  /** 模型 id 可能含 "/"，因此走 body 传参 */
  deleteModel: async (params: { provider_id: string; id: string }): Promise<{ success: boolean }> => {
    const response = await api.delete("/llm/models", { data: params });
    return response.data;
  },

  /** 校验 Base URL 和 API Key 是否可用 */
  validateProvider: async (params: { base_url: string; api_key: string }): Promise<{ success: boolean; message?: string }> => {
    const response = await api.post("/llm/providers/validate", params);
    return response.data;
  },

  /** 从提供方拉取可用模型列表 */
  listModels: async (params: { base_url: string; api_key: string }): Promise<{ models: { id: string; name: string }[] }> => {
    const response = await api.post("/llm/providers/list-models", params);
    return response.data;
  },
};

// ==================== 课程 API ====================

/** 语言目录条目：后端 api/languages.py 是唯一来源，前端不再维护语言表 */
export interface LanguageInfo {
  code: string;
  label: string;
  /** 可作为课节转换的目标语言 */
  convertible: boolean;
  /** 可作为课程/课节/TTS 的语言选项 */
  course: boolean;
}

export const languageApi = {
  list: async (): Promise<{ languages: LanguageInfo[] }> => {
    const response = await api.get("/languages");
    return response.data;
  },
};

interface PollableTask {
  status: string;
  progress?: number;
  message?: string;
  done?: number;
  error?: string | null;
}

/**
 * 轮询后台任务直到结束。
 *
 * 后端重启或 worker 卡死时任务会一直停在 pending/processing，所以加两道闸：
 * 连续 10 分钟没有变化、总时长超过 6 小时就报错，避免界面无限转圈。
 */
async function pollOfflineTask<T extends PollableTask>(
  path: string,
  failText: string,
  onProgress?: (task: T) => void
): Promise<T> {
  const startedAt = Date.now();
  let lastChangeAt = startedAt;
  let lastSignature = "";
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const response = await api.get(path);
    const task: T = response.data;
    onProgress?.(task);
    if (task.status === "completed") return task;
    if (task.status === "failed" || task.status === "canceled") {
      throw new Error(task.error || task.message || failText);
    }
    const signature = `${task.status}|${task.done ?? ""}|${task.message ?? ""}`;
    if (signature !== lastSignature) {
      lastSignature = signature;
      lastChangeAt = Date.now();
    }
    if (Date.now() - lastChangeAt > 10 * 60 * 1000) {
      throw new Error(`${failText}：任务长时间没有进展，可能已中断，请到「离线任务」页确认`);
    }
    if (Date.now() - startedAt > 6 * 60 * 60 * 1000) {
      throw new Error(`${failText}：任务超时，请到「离线任务」页确认`);
    }
  }
}

export interface Course {
  id: string;
  name: string;
  introduction: string;
  /** 课程默认语言，其下课节原始版本的语言 */
  language?: string | null;
  /** 课程文件目录（文件管理中的目录 id），课节上传与识别派生的文件都归到这里 */
  folder_id?: string | null;
  created_at: string;
}

/** 更新课程的结果：改文件目录时后端会把课程已有文件一起搬到新目录 */
export interface CourseUpdateResult extends Course {
  /** 本次实际移动的文件数，目录未变时为 0 */
  moved_file_count?: number;
}

export interface CourseChapter {
  id: string;
  course_id: string;
  parent_id: string | null;
  name: string;
  created_at: string;
  sort_order: number;
  children?: CourseChapterTreeItem[];
}

export interface CourseChapterTreeItem {
  id: string;
  course_id: string;
  parent_id: string | null;
  name: string;
  created_at: string;
  sort_order: number;
  /** 直属该章节的课节数（不含子章节） */
  lesson_count: number;
  children: CourseChapterTreeItem[];
}

export interface ChapterOrderItem {
  id: string;
  parent_id: string | null;
  sort_order: number;
}

export interface Lesson {
  id: string;
  course_id: string;
  chapter_id: string;
  name: string;
  introduction: string;
  /** @deprecated 使用 media_file_ids[0] */
  media_file_id: string;
  /** @deprecated 使用 subtitle_file_ids[0] */
  subtitle_file_id: string | null;
  /** @deprecated 使用 lyrics_file_ids[0] */
  lyrics_file_id: string | null;
  media_file_ids: string[];
  subtitle_file_ids: string[];
  lyrics_file_ids: string[];
  /** 媒体（视频/音频）语言 */
  language?: string | null;
  created_at: string;
  /** 所属课程名称（课节详情接口返回，用于学习模式顶部展示） */
  course_name?: string;
  chapter_path?: { id: string; name: string }[];
  /** 新建视频课节且未选字幕时，后端自动创建的字幕生成任务 */
  subtitle_task_id?: string;
  /** 课节的语言版本（列表接口需传 include_versions） */
  versions?: LessonLanguageVersion[];
}

/** 课节的语言版本：某一语言下的字幕/歌词/配音 */
export interface LessonLanguageVersion {
  id: string;
  lesson_id: string;
  language: string;
  subtitle_file_ids: string[];
  lyrics_file_ids: string[];
  dub_file_ids: string[];
  created_at: string;
}

export interface LessonSubtitleTaskProgress {
  task_id: string;
  lesson_id: string;
  status: "pending" | "processing" | "completed" | "failed" | "canceled";
  progress: number;
  message: string;
  total: number;
  done: number;
  subtitle_file_ids: string[];
  errors: string[];
  elapsed: number;
  error?: string | null;
}

/** 课节转换任务进度（数据来自统一离线任务队列） */
export interface LessonConvertTask {
  id: string;
  status: "pending" | "processing" | "completed" | "failed" | "canceled";
  progress: number;
  message: string;
  total: number;
  done: number;
  error?: string | null;
  result?: {
    subtitle_file_ids?: string[];
    lyrics_file_ids?: string[];
    errors?: string[];
  } | null;
}

export interface CourseListParams {
  page?: number;
  page_size?: number;
  search?: string;
  sort_by?: "created_at" | "name";
  sort_order?: "asc" | "desc";
}

export const courseApi = {
  // 课程可能上万：管理页走服务端搜索 + 分页；不传 page 时后端返回全部（供下拉选择用）
  list: async (params?: CourseListParams): Promise<PaginatedResponse<Course>> => {
    const query: { [key: string]: string | number } = {};
    if (params) {
      if (params.page !== undefined) query.page = params.page;
      if (params.page_size !== undefined) query.page_size = params.page_size;
      if (params.search) query.search = params.search;
      if (params.sort_by) query.sort_by = params.sort_by;
      if (params.sort_order) query.sort_order = params.sort_order;
    }
    const response = await api.get("/courses", { params: query });
    return response.data;
  },
  create: async (params: {
    name: string;
    introduction?: string;
    language?: string;
    folder_id?: string | null;
  }): Promise<Course> => {
    const response = await api.post("/courses", params);
    return response.data;
  },
  get: async (courseId: string): Promise<Course> => {
    const response = await api.get(`/courses/${courseId}`);
    return response.data;
  },
  update: async (
    courseId: string,
    params: { name?: string; introduction?: string; language?: string; folder_id?: string | null }
  ): Promise<CourseUpdateResult> => {
    const response = await api.patch(`/courses/${courseId}`, params);
    return response.data;
  },
  delete: async (courseId: string): Promise<{ ok: boolean }> => {
    const response = await api.delete(`/courses/${courseId}`);
    return response.data;
  },
};

export const courseChapterApi = {
  getTree: async (courseId: string): Promise<{ tree: CourseChapterTreeItem[] }> => {
    const response = await api.get(`/courses/${courseId}/chapters/tree`);
    return response.data;
  },
  create: async (
    courseId: string,
    params: { name: string; parent_id?: string | null }
  ): Promise<CourseChapter> => {
    const response = await api.post(`/courses/${courseId}/chapters`, params);
    return response.data;
  },
  get: async (chapterId: string): Promise<CourseChapter> => {
    const response = await api.get(`/courses/chapters/${chapterId}`);
    return response.data;
  },
  update: async (
    chapterId: string,
    params: { name?: string; parent_id?: string | null }
  ): Promise<CourseChapter> => {
    const response = await api.patch(`/courses/chapters/${chapterId}`, params);
    return response.data;
  },
  delete: async (chapterId: string): Promise<{ ok: boolean }> => {
    const response = await api.delete(`/courses/chapters/${chapterId}`);
    return response.data;
  },
  // 拖拽调整顺序/层级后整棵提交，后端一个事务写完并回传新树
  reorder: async (
    courseId: string,
    items: ChapterOrderItem[]
  ): Promise<{ ok: boolean; tree: CourseChapterTreeItem[] }> => {
    const response = await api.put(`/courses/${courseId}/chapters/order`, { items });
    return response.data;
  },
};

export interface LessonListParams {
  page?: number;
  page_size?: number;
  search?: string;
  sort_by?: "created_at" | "name";
  sort_order?: "asc" | "desc";
  /** 分页列表可带上每节课的语言版本（不分页时不建议开，可能上万条） */
  include_versions?: boolean;
}

export const lessonApi = {
  // 一门课程下课节可能上万：详情页走服务端搜索 + 分页；不传 page 时后端返回全部（供下拉选择用）
  listByCourse: async (
    courseId: string,
    chapterId?: string | null,
    params?: LessonListParams
  ): Promise<PaginatedResponse<Lesson>> => {
    const query: { [key: string]: string | number } = {};
    if (chapterId) query.chapter_id = chapterId;
    if (params?.page !== undefined) query.page = params.page;
    if (params?.page_size !== undefined) query.page_size = params.page_size;
    if (params?.search) query.search = params.search;
    if (params?.sort_by) query.sort_by = params.sort_by;
    if (params?.sort_order) query.sort_order = params.sort_order;
    if (params?.include_versions) query.include_versions = 1;
    const response = await api.get(`/courses/${courseId}/lessons`, { params: query });
    return response.data;
  },
  listVersions: async (lessonId: string): Promise<{ versions: LessonLanguageVersion[] }> => {
    const response = await api.get(`/courses/lessons/${lessonId}/versions`);
    return response.data;
  },
  // 删除某个转换语言版本：同时清掉该版本生成的字幕/歌词/配音文件与对应解读
  deleteVersion: async (
    lessonId: string,
    language: string
  ): Promise<{
    ok: boolean;
    language: string;
    deleted_files: number;
    deleted_interpretation_items: number;
  }> => {
    const response = await api.delete(
      `/courses/lessons/${lessonId}/versions/${encodeURIComponent(language)}`
    );
    return response.data;
  },
  create: async (
    courseId: string,
    params: {
      chapter_id: string;
      name: string;
      introduction?: string;
      media_file_ids: string[];
      subtitle_file_ids?: string[];
      lyrics_file_ids?: string[];
      language?: string;
    }
  ): Promise<Lesson> => {
    const response = await api.post(`/courses/${courseId}/lessons`, params);
    return response.data;
  },
  get: async (lessonId: string): Promise<Lesson> => {
    const response = await api.get(`/courses/lessons/${lessonId}`);
    return response.data;
  },
  update: async (
    lessonId: string,
    params: {
      name?: string;
      introduction?: string;
      chapter_id?: string;
      media_file_ids?: string[];
      subtitle_file_ids?: string[];
      lyrics_file_ids?: string[];
      language?: string;
    }
  ): Promise<Lesson> => {
    const response = await api.patch(`/courses/lessons/${lessonId}`, params);
    return response.data;
  },
  delete: async (lessonId: string): Promise<{ ok: boolean }> => {
    const response = await api.delete(`/courses/lessons/${lessonId}`);
    return response.data;
  },
  // 新建视频课节未选字幕时，后端会自动建任务生成字幕；这里轮询到结束
  waitSubtitleTask: async (
    taskId: string,
    onProgress?: (progress: LessonSubtitleTaskProgress) => void
  ): Promise<LessonSubtitleTaskProgress> =>
    pollOfflineTask(`/courses/subtitle-tasks/${taskId}`, "字幕生成失败", onProgress),
  // 转换课节：复用原文字幕/歌词（或先识别）后翻译成目标语言，后台任务执行；
  // dubbed=true 时再按说话人克隆原音色，生成目标语言的配音音轨/换轨视频
  convert: async (
    lessonId: string,
    params: {
      target_language: string;
      provider_id?: string;
      model_id?: string;
      bilingual?: boolean;
      dubbed?: boolean;
    }
  ): Promise<{ task_id: string; status: string; lesson_id: string }> => {
    const response = await api.post(`/courses/lessons/${lessonId}/convert`, params);
    return response.data;
  },
  waitConvertTask: async (
    taskId: string,
    onProgress?: (task: LessonConvertTask) => void
  ): Promise<LessonConvertTask> =>
    pollOfflineTask(`/offline-tasks/${taskId}`, "课节转换失败", onProgress),
};

// ==================== 转换工程 API（转换任务详情 / 人工校对） ====================

/** 转换过程里的一句话：原文、译文、说话人 */
export interface ConvertSegment {
  index: number;
  start: number;
  end: number;
  original: string;
  translated: string;
  speaker?: number | null;
}

export interface ConvertMedia {
  media_id: string;
  name: string;
  file_type: string;
  cues: ConvertSegment[];
}

export interface ConvertProject {
  task_id: string;
  lesson_id: string;
  language: string;
  bilingual: boolean;
  media: ConvertMedia[];
  updated_at: string;
}

export const convertProjectApi = {
  /** 读取逐句过程；任务还没产生工程记录时抛错 */
  get: async (taskId: string): Promise<ConvertProject> => {
    const response = await api.get(`/convert-projects/${taskId}`);
    return response.data;
  },
  /** 改一句译文 */
  updateSegment: async (
    taskId: string,
    mediaId: string,
    index: number,
    translated: string
  ): Promise<void> => {
    await api.patch(`/convert-projects/${taskId}/segments`, {
      media_id: mediaId,
      index,
      translated,
    });
  },
  /** 按当前译文重新生成字幕/歌词文件并替换语言版本 */
  export: async (taskId: string): Promise<{ version: LessonLanguageVersion | null }> => {
    const response = await api.post(`/convert-projects/${taskId}/export`);
    return response.data;
  },
};

// ==================== 解读 API（按课节） ====================

export interface InterpretationSentence {
  index: number;
  time: number;
  text: string;
}

export interface InterpretationItem {
  id: string;
  lesson_id: string;
  /** interpretation = 逐句解读；qa = 用户提问 */
  category: "interpretation" | "qa";
  sentence_index: number | null;
  sentence_text: string | null;
  start_time: number | null;
  /** 解读存完整提示词，提问存用户原话 */
  question: string;
  answer: string;
  created_at: string;
  /** 条目所属的语言版本（解读所依据 / 提问时正在看的字幕版本） */
  language: string;
  user_id: string | null;
}

const waitInterpretationTask = async (taskId: string): Promise<InterpretationItem> => {
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const response = await api.get(`/offline-tasks/${taskId}`);
    const task = response.data;
    if (task.status === "completed") {
      if (!task.result) throw new Error("解读任务已完成但没有返回结果");
      return task.result as InterpretationItem;
    }
    if (task.status === "failed" || task.status === "canceled") {
      throw new Error(task.error || task.message || "解读任务失败");
    }
  }
};

export const interpretationApi = {
  // language 指定语言版本；不传即课节原文版本
  getSentences: async (
    lessonId: string,
    language?: string
  ): Promise<{ sentences: InterpretationSentence[]; language: string }> => {
    const response = await api.get(`/interpretation/lessons/${lessonId}/sentences`, {
      params: language ? { language } : undefined,
    });
    return response.data;
  },

  interpretSentence: async (
    lessonId: string,
    params: {
      provider_id: string;
      model_id: string;
      sentence_index: number;
      /** 要解读的语言版本；解读结果强制用该语言 */
      language?: string;
      priority?: number;
    }
  ): Promise<InterpretationItem> => {
    const response = await api.post(`/interpretation/lessons/${lessonId}/interpret/tasks`, params);
    if (!response.data?.task_id) return response.data;
    return waitInterpretationTask(response.data.task_id);
  },

  // language 只过滤逐句解读，用户提问始终返回
  listItems: async (
    lessonId: string,
    language?: string
  ): Promise<{ items: InterpretationItem[] }> => {
    const response = await api.get(`/interpretation/lessons/${lessonId}/items`, {
      params: language !== undefined ? { language } : undefined,
    });
    return response.data;
  },

  updateItem: async (
    lessonId: string,
    itemId: string,
    params: { question?: string; answer?: string }
  ): Promise<InterpretationItem> => {
    const response = await api.patch(`/interpretation/lessons/${lessonId}/items/${itemId}`, params);
    return response.data;
  },

  deleteItem: async (lessonId: string, itemId: string): Promise<{ ok: boolean }> => {
    const response = await api.delete(`/interpretation/lessons/${lessonId}/items/${itemId}`);
    return response.data;
  },

  addQA: async (
    lessonId: string,
    params: {
      provider_id: string;
      model_id: string;
      question: string;
      sentence_index?: number | null;
      /** 提问时所在的语言版本 */
      language?: string;
      /** 回答语言；不传用当前账号的默认语言 */
      answer_language?: string;
      priority?: number;
    }
  ): Promise<InterpretationItem> => {
    const response = await api.post(`/interpretation/lessons/${lessonId}/qa/tasks`, params);
    if (!response.data?.task_id) return response.data;
    return waitInterpretationTask(response.data.task_id);
  },
};

// ==================== 账号与权限 API ====================

export type UserRole = "user" | "advanced" | "admin" | "superadmin";

export interface AuthUser {
  id: string;
  username: string;
  display_name: string;
  role: UserRole;
  role_label: string;
  /** 账号默认语言：界面国际化与提问作答都用它 */
  default_language: string;
  enabled: boolean;
  created_at: string;
  last_login_at: string | null;
  permissions: string[];
}

export interface RoleMeta {
  value: UserRole;
  label: string;
  permissions: string[];
}

export interface AuthMeta {
  roles: RoleMeta[];
  permissions: { value: string; label: string }[];
  superadmin_role: UserRole;
}

export const authApi = {
  login: async (
    username: string,
    password: string
  ): Promise<{ token: string; user: AuthUser }> => {
    const response = await api.post("/auth/login", { username, password });
    return response.data;
  },

  me: async (): Promise<AuthUser> => {
    const response = await api.get("/auth/me");
    return response.data.user;
  },

  logout: async (): Promise<void> => {
    await api.post("/auth/logout");
  },

  changePassword: async (
    oldPassword: string,
    newPassword: string
  ): Promise<{ token: string; user: AuthUser }> => {
    const response = await api.patch("/auth/password", {
      old_password: oldPassword,
      new_password: newPassword,
    });
    return response.data;
  },

  updateProfile: async (params: {
    display_name?: string;
    default_language?: string;
  }): Promise<AuthUser> => {
    const response = await api.patch("/auth/me", params);
    return response.data.user;
  },

  meta: async (): Promise<AuthMeta> => {
    const response = await api.get("/auth/meta");
    return response.data;
  },
};

export const userApi = {
  list: async (): Promise<{ users: AuthUser[]; current_user_id: string }> => {
    const response = await api.get("/users");
    return response.data;
  },

  create: async (params: {
    username: string;
    password: string;
    role: UserRole;
    display_name?: string;
    default_language?: string;
  }): Promise<AuthUser> => {
    const response = await api.post("/users", params);
    return response.data;
  },

  update: async (
    userId: string,
    params: {
      display_name?: string;
      role?: UserRole;
      default_language?: string;
      enabled?: boolean;
      password?: string;
    }
  ): Promise<AuthUser> => {
    const response = await api.patch(`/users/${userId}`, params);
    return response.data;
  },

  remove: async (userId: string): Promise<void> => {
    await api.delete(`/users/${userId}`);
  },
};

// ==================== 提示词模板 API ====================

export interface PromptPlaceholder {
  name: string;
  desc: string;
}

export interface PromptTemplate {
  id: string;
  key: "interpret" | "qa";
  key_label: string;
  language: string;
  language_label: string;
  title: string;
  content: string;
  is_builtin: boolean;
  updated_at: string;
  updated_by: string | null;
  placeholders: PromptPlaceholder[];
}

export const promptApi = {
  list: async (): Promise<{ templates: PromptTemplate[] }> => {
    const response = await api.get("/prompts");
    return response.data;
  },

  save: async (
    key: string,
    language: string,
    params: { content: string; title?: string }
  ): Promise<PromptTemplate> => {
    const response = await api.put(`/prompts/${key}/${language}`, params);
    return response.data;
  },

  reset: async (key: string, language: string): Promise<PromptTemplate> => {
    const response = await api.post(`/prompts/${key}/${language}/reset`);
    return response.data;
  },
};

// ==================== 识别记录 API ====================

const API_BASE = import.meta.env.VITE_API_BASE || "";

export const historyApi = {
  // 获取识别记录列表
  getList: async (
    page: number = 1,
    pageSize: number = 20,
    startDate?: string,
    endDate?: string,
    searchText?: string
  ): Promise<PaginatedResponse<ASRHistory>> => {
    const params: Record<string, string | number> = { page, page_size: pageSize };
    if (startDate) params.start_date = startDate;
    if (endDate) params.end_date = endDate;
    if (searchText) params.search_text = searchText;
    const response = await api.get(`/history`, { params });
    return response.data;
  },

  // 获取识别记录详情
  get: async (historyId: string): Promise<ASRHistory> => {
    const response = await api.get(`/history/${historyId}`);
    return response.data;
  },

  // 删除识别记录
  delete: async (historyId: string): Promise<ApiResponse> => {
    const response = await api.delete(`/history/${historyId}`);
    return response.data;
  },

  // 获取文件的识别历史
  getByFile: async (fileId: string): Promise<ASRHistory[]> => {
    const response = await api.get(`/history/file/${fileId}`);
    return response.data;
  },

  // 获取歌词文件下载URL
  getLyricsDownloadUrl: (historyId: string): string => {
    return `${API_BASE}/api/history/${historyId}/download/lyrics`;
  },

  // 获取字幕文件下载URL
  getSubtitleDownloadUrl: (historyId: string): string => {
    return `${API_BASE}/api/history/${historyId}/download/subtitle`;
  },

  // 更新识别记录文本
  updateText: async (historyId: string, text: string): Promise<ApiResponse> => {
    const response = await api.put(`/history/${historyId}`, { text });
    return response.data;
  },

  // 更新歌词文件
  updateLyrics: async (historyId: string, content: string): Promise<ApiResponse<{ lyrics_file_id: string; lyrics_file: string }>> => {
    const response = await api.put(`/history/${historyId}/lyrics`, content, {
      headers: { "Content-Type": "text/plain" },
    });
    return response.data;
  },

  // 更新字幕文件
  updateSubtitle: async (historyId: string, content: string): Promise<ApiResponse<{ subtitle_file_id: string; subtitle_file: string }>> => {
    const response = await api.put(`/history/${historyId}/subtitle`, content, {
      headers: { "Content-Type": "text/plain" },
    });
    return response.data;
  },

  // 获取歌词内容
  getLyricsContent: async (historyId: string): Promise<string> => {
    const response = await api.get(`/history/${historyId}/download/lyrics`, {
      responseType: 'text',
    });
    return response.data;
  },

  // 获取字幕内容
  getSubtitleContent: async (historyId: string): Promise<string> => {
    const response = await api.get(`/history/${historyId}/download/subtitle`, {
      responseType: 'text',
    });
    return response.data;
  },
};

// ==================== 帮助系统 API ====================

export interface HelpDocItem {
  id: string;
  title: string;
  path: string;
  category?: string;
  description?: string;
}

export interface HelpDocContent {
  id: string;
  title: string;
  content: string;
  path: string;
  category?: string;
  prev?: HelpDocItem;
  next?: HelpDocItem;
}

export interface HelpDocList {
  items: HelpDocItem[];
  categories: Record<string, string>;
}

export interface HelpSearchResult {
  items: HelpDocItem[];
  query: string;
  total: number;
}

export interface GlossaryItem {
  term: string;
  definition: string;
  category?: string;
}

export interface FAQItem {
  question: string;
  answer: string;
  category?: string;
}

export interface DocTreeNode {
  id: string;
  title: string;
  order?: number;
  children?: DocTreeNode[];
}

export const helpApi = {
  // 获取文档列表
  getDocs: async (): Promise<HelpDocList> => {
    const response = await api.get(`/help/docs`);
    return response.data;
  },

  // 获取文档内容
  getDoc: async (docId: string): Promise<HelpDocContent> => {
    const response = await api.get(`/help/docs/${docId}`);
    return response.data;
  },

  // 搜索文档
  search: async (query: string): Promise<HelpSearchResult> => {
    const response = await api.get(`/help/search`, { params: { q: query } });
    return response.data;
  },

  // 获取术语表
  getGlossary: async (): Promise<{ items: GlossaryItem[]; categories: string[] }> => {
    const response = await api.get(`/help/glossary`);
    return response.data;
  },

  // 获取常见问题
  getFAQ: async (): Promise<{ items: FAQItem[]; categories: string[] }> => {
    const response = await api.get(`/help/faq`);
    return response.data;
  },

  // 获取文档树
  getDocTree: async (): Promise<DocTreeNode> => {
    const response = await api.get(`/help/tree`);
    return response.data;
  },
};

// ==================== 媒体合并 API ====================

export interface MergeRequest {
  file_ids: string[];
  output_format?: string;
  output_filename?: string;
  reencode?: boolean;
  preserve_quality?: boolean;
  audio_bitrate?: string;
  video_bitrate?: string;
  output_resolution?: string;
}

export interface MergeResponse {
  success: boolean;
  message: string;
  task_id?: string;
  output_file_id?: string;
  output_path?: string;
}

export interface MergeProgress {
  task_id: string;
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  message: string;
  output_file_id?: string;
  error?: string;
}

export interface MergeValidationResult {
  valid: boolean;
  message: string;
  files: {
    id: string;
    name: string;
    type: string;
    size: number;
    duration?: number;
  }[];
  errors: string[];
}

export interface ReplaceAudioResult {
  success: boolean;
  message: string;
  new_file_id: string;
  original_filename: string;
}

export interface SupportedFormats {
  audio: {
    extensions: string[];
    description: string;
  };
  video: {
    extensions: string[];
    description: string;
  };
}

export const mergeApi = {
  // 开始合并任务
  startMerge: async (request: MergeRequest): Promise<MergeResponse> => {
    try {
      const response = await api.post(`/merge/start`, request);
      return response.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  // 获取合并进度
  getProgress: async (taskId: string): Promise<MergeProgress> => {
    try {
      const response = await api.get(`/merge/progress/${taskId}`);
      return response.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  // 取消合并任务
  cancelMerge: async (taskId: string): Promise<{ success: boolean; message: string }> => {
    try {
      const response = await api.post(`/merge/cancel/${taskId}`);
      return response.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  // 获取支持的格式
  getSupportedFormats: async (): Promise<SupportedFormats> => {
    try {
      const response = await api.get(`/merge/supported-formats`);
      return response.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  // 把视频文件的音轨替换为指定音频，生成新视频文件
  replaceAudio: async (videoFileId: string, audioFileId: string): Promise<ReplaceAudioResult> => {
    const response = await api.post(`/merge/replace-audio`, {
      video_file_id: videoFileId,
      audio_file_id: audioFileId,
    });
    return response.data;
  },

  // 验证文件是否可以合并
  validateFiles: async (fileIds: string[]): Promise<MergeValidationResult> => {
    try {
      const response = await api.post(`/merge/validate`, fileIds);
      return response.data;
    } catch (error) {
      handleApiError(error);
    }
  },
};

// ==================== 离线任务（统一队列） ====================

export type OfflineTaskStatus = "pending" | "processing" | "completed" | "failed" | "canceled";

export interface OfflineTask {
  id: string;
  type: string;
  type_label?: string;
  title: string;
  status: OfflineTaskStatus;
  priority: number;
  progress: number;
  message: string;
  total: number;
  done: number;
  error?: string | null;
  state?: { [key: string]: unknown };
  /** 任务参数，仅详情接口返回 */
  payload?: { [key: string]: unknown };
  /** handler 写入的执行结果，仅详情接口返回 */
  result?: { [key: string]: unknown } | null;
  cancel_requested?: boolean;
  created_at: string;
  updated_at: string;
  started_at?: string | null;
  finished_at?: string | null;
}

export interface OfflineTaskWorkPeriod {
  start: string;
  end: string;
}

export interface OfflineTaskSettings {
  work_periods: OfflineTaskWorkPeriod[];
  paused_until?: string | null;
  pause_reason?: string | null;
}

export interface OfflineTaskPauseState {
  paused: boolean;
  reason?: "manual" | "schedule" | null;
  until?: string | null;
  seconds_left?: number | null;
  message: string;
}

export interface OfflineTaskWorkerStatus {
  state: "idle" | "running" | "paused";
  running_task_id?: string | null;
  pause: OfflineTaskPauseState;
  running_task?: OfflineTask | null;
}

export interface OfflineTaskListResponse extends PaginatedResponse<OfflineTask> {
  types: Array<{ value: string; label: string }>;
}

export interface OfflineTaskSettingsResponse {
  settings: OfflineTaskSettings;
  worker: OfflineTaskWorkerStatus;
}

export const offlineTaskApi = {
  list: async (params?: {
    /** 单个状态或状态数组，数组会拼成逗号分隔的 status 参数 */
    status?: string | string[];
    type?: string;
    search?: string;
    page?: number;
    page_size?: number;
  }): Promise<OfflineTaskListResponse> => {
    const { status, ...rest } = params ?? {};
    const statusParam = Array.isArray(status)
      ? status.length
        ? status.join(",")
        : undefined
      : status;
    const response = await api.get("/offline-tasks", {
      params: { ...rest, status: statusParam },
    });
    return response.data;
  },
  getSettings: async (): Promise<OfflineTaskSettingsResponse> => {
    const response = await api.get("/offline-tasks/settings");
    return response.data;
  },
  updateSettings: async (workPeriods: OfflineTaskWorkPeriod[]): Promise<OfflineTaskSettingsResponse> => {
    const response = await api.put("/offline-tasks/settings", { work_periods: workPeriods });
    return response.data;
  },
  pause: async (seconds: number, reason?: string): Promise<OfflineTaskSettingsResponse> => {
    const response = await api.post("/offline-tasks/pause", { seconds, reason });
    return response.data;
  },
  resume: async (): Promise<OfflineTaskSettingsResponse> => {
    const response = await api.post("/offline-tasks/resume");
    return response.data;
  },
  getWorker: async (): Promise<OfflineTaskWorkerStatus> => {
    const response = await api.get("/offline-tasks/worker");
    return response.data;
  },
  /** 单个任务详情：比列表多 payload / result，用于排查失败原因 */
  get: async (taskId: string): Promise<OfflineTask> => {
    const response = await api.get(`/offline-tasks/${taskId}`);
    return response.data;
  },
  updatePriority: async (taskId: string, priority: number): Promise<OfflineTask> => {
    const response = await api.patch(`/offline-tasks/${taskId}`, { priority });
    return response.data;
  },
  cancel: async (taskId: string): Promise<OfflineTask> => {
    const response = await api.post(`/offline-tasks/${taskId}/cancel`);
    return response.data;
  },
  retry: async (taskId: string): Promise<OfflineTask> => {
    const response = await api.post(`/offline-tasks/${taskId}/retry`);
    return response.data;
  },
  delete: async (taskId: string): Promise<{ ok: boolean }> => {
    const response = await api.delete(`/offline-tasks/${taskId}`);
    return response.data;
  },
};

// ==================== 全局配置 API ====================

/** GPU 模型驻留策略等应用级开关 */
export interface AppSettings {
  /** 连续一段时间没有任务时，把模型从显存卸载 */
  gpu_idle_unload_enabled: boolean;
  /** 空闲多少分钟后卸载 */
  gpu_idle_unload_minutes: number;
  /** 启动时预热模型（没有排队任务时始终不加载） */
  gpu_startup_load_models: boolean;
}

/** 当前显存占用现状 */
export interface GpuRuntimeStatus {
  loaded_models: string[];
  gpu_busy: boolean;
  idle_seconds: number;
  pending_gpu_tasks: number;
  streaming_sessions: number;
  last_release_at: string | null;
  check_interval_seconds: number;
}

export interface AppSettingsResponse {
  settings: AppSettings;
  gpu: GpuRuntimeStatus;
}

export const settingsApi = {
  get: async (): Promise<AppSettingsResponse> => {
    const response = await api.get("/settings");
    return response.data;
  },
  update: async (patch: Partial<AppSettings>): Promise<AppSettingsResponse> => {
    const response = await api.put("/settings", patch);
    return response.data;
  },
  unloadGpu: async (): Promise<AppSettingsResponse & { released: string[] }> => {
    const response = await api.post("/settings/gpu/unload");
    return response.data;
  },
};

export default api;
