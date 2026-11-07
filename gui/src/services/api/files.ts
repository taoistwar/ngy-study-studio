/**
 * 文件与目录：上传、列表、移动、删除、裁剪、转码、拆分。
 */

import type { ApiResponse, FileRecord, PaginatedResponse } from "@/types";

import { API_BASE_URL, api, handleApiError } from "./client";
import { pollOfflineTask } from "./polling";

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

/** 文件翻译任务：进度字段 + handler 写入的生成文件列表 */
export interface FileTranslateTask {
  status: string;
  progress?: number;
  message?: string;
  done?: number;
  error?: string | null;
  result?: { files?: { id: string; original_filename: string }[] } | null;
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
    try {
      const response = await api.post(`/files/${fileId}/split`, {
        max_duration: maxDuration,
        snap_search_sec: snapSearchSec,
      });
      return response.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  // 剪切音频
  trim: async (fileId: string, startTime: number, endTime: number): Promise<ApiResponse<{ new_file_id: string; duration: number }>> => {
    try {
      const response = await api.post(`/files/${fileId}/trim`, { start_time: startTime, end_time: endTime });
      return response.data;
    } catch (error) {
      handleApiError(error);
    }
  },

  // 格式转换
  convert: async (fileId: string, targetFormat: string, bitrate: string = "192k"): Promise<ApiResponse> => {
    try {
      const response = await api.post(`/files/${fileId}/convert`, { target_format: targetFormat, bitrate });
      return response.data;
    } catch (error) {
      handleApiError(error);
    }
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

  // 翻译歌词/字幕：分钟级调用交给离线任务，这里只拿任务号
  translate: async (
    fileId: string,
    body: {
      provider_id: string;
      model_id: string;
      source_language: string;
      target_languages: string[];
      bilingual?: boolean;
    }
  ): Promise<{ task_id: string; status: string; reused?: boolean }> => {
    const response = await api.post(`/files/${fileId}/translate`, body);
    return response.data;
  },
  // 轮询到结束，从任务 result 里取生成的文件
  waitTranslateTask: async (
    taskId: string,
    onProgress?: (task: FileTranslateTask) => void
  ): Promise<FileTranslateTask> =>
    pollOfflineTask(`/offline-tasks/${taskId}`, "字幕/歌词翻译失败", onProgress),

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
