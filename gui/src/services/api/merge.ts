/**
 * 音视频合并、替换音轨、格式支持查询。
 */

import { api, handleApiError } from "./client";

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
