/**
 * 大模型提供方与模型列表。
 */

import type { Record } from "@/types";

import { api } from "./client";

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
