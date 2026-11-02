/**
 * 课节：语言版本、字幕生成、转换任务。
 */

import type { PaginatedResponse } from "@/types";

import { api } from "./client";
import { Lesson, LessonConvertTask, LessonLanguageVersion, LessonSubtitleTaskProgress } from "./courses";
import { pollOfflineTask } from "./polling";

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
