/**
 * 提示词模板。
 */

import { api } from "./client";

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
