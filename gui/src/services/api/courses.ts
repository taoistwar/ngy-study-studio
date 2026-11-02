/**
 * 课程、章节与语言目录。
 */

import type { PaginatedResponse } from "@/types";

import { api } from "./client";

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
