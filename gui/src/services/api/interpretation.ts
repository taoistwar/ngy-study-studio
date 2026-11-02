/**
 * 按课节的逐句解读与问答。
 */

import { api } from "./client";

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
