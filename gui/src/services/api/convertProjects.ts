/**
 * 转换工程与人工校对。
 */

import { api } from "./client";
import { LessonLanguageVersion } from "./courses";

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
