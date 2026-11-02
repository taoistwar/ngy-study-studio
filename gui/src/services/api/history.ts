/**
 * 识别记录。
 */

import type { ApiResponse, ASRHistory, PaginatedResponse, Record } from "@/types";

import { api } from "./client";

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
