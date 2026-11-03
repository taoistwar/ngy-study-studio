/**
 * 离线合成记录：一条记录 + N 个片段任务。
 */

import { api, handleApiError } from "./client";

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

  /** 删除某一段：后续片段重新编号，整段音频需手工重新生成 */
  deleteSegment: async (recordId: string, index: number): Promise<TtsSynthesisRecordDetail> => {
    try {
      const response = await api.delete(`/tts/records/${recordId}/segments/${index}`);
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
