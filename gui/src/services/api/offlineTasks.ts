/**
 * 离线任务队列：列表、优先级、暂停、worker 状态。
 */

import type { PaginatedResponse } from "@/types";

import { api } from "./client";

// ==================== 离线任务（统一队列） ====================

export type OfflineTaskStatus = "pending" | "processing" | "completed" | "failed" | "canceled";

export interface OfflineTask {
  id: string;
  type: string;
  type_label?: string;
  title: string;
  status: OfflineTaskStatus;
  priority: number;
  progress: number;
  message: string;
  total: number;
  done: number;
  error?: string | null;
  state?: { [key: string]: unknown };
  /** 任务参数，仅详情接口返回 */
  payload?: { [key: string]: unknown };
  /** handler 写入的执行结果，仅详情接口返回 */
  result?: { [key: string]: unknown } | null;
  cancel_requested?: boolean;
  created_at: string;
  updated_at: string;
  started_at?: string | null;
  finished_at?: string | null;
}

export interface OfflineTaskWorkPeriod {
  start: string;
  end: string;
}

export interface OfflineTaskSettings {
  work_periods: OfflineTaskWorkPeriod[];
  paused_until?: string | null;
  pause_reason?: string | null;
}

export interface OfflineTaskPauseState {
  paused: boolean;
  reason?: "manual" | "schedule" | null;
  until?: string | null;
  seconds_left?: number | null;
  message: string;
}

export interface OfflineTaskWorkerStatus {
  state: "idle" | "running" | "paused";
  running_task_id?: string | null;
  pause: OfflineTaskPauseState;
  running_task?: OfflineTask | null;
}

export interface OfflineTaskListResponse extends PaginatedResponse<OfflineTask> {
  types: Array<{ value: string; label: string }>;
}

export interface OfflineTaskSettingsResponse {
  settings: OfflineTaskSettings;
  worker: OfflineTaskWorkerStatus;
}

export interface OfflineTaskBatchCancelResult {
  /** 排队中直接取消的任务数 */
  canceled: number;
  /** 执行中、已提交取消请求的任务数 */
  requested: number;
  total: number;
}

export const offlineTaskApi = {
  list: async (params?: {
    /** 单个状态或状态数组，数组会拼成逗号分隔的 status 参数 */
    status?: string | string[];
    type?: string;
    search?: string;
    page?: number;
    page_size?: number;
  }): Promise<OfflineTaskListResponse> => {
    const { status, ...rest } = params ?? {};
    const statusParam = Array.isArray(status)
      ? status.length
        ? status.join(",")
        : undefined
      : status;
    const response = await api.get("/offline-tasks", {
      params: { ...rest, status: statusParam },
    });
    return response.data;
  },
  getSettings: async (): Promise<OfflineTaskSettingsResponse> => {
    const response = await api.get("/offline-tasks/settings");
    return response.data;
  },
  updateSettings: async (workPeriods: OfflineTaskWorkPeriod[]): Promise<OfflineTaskSettingsResponse> => {
    const response = await api.put("/offline-tasks/settings", { work_periods: workPeriods });
    return response.data;
  },
  pause: async (seconds: number, reason?: string): Promise<OfflineTaskSettingsResponse> => {
    const response = await api.post("/offline-tasks/pause", { seconds, reason });
    return response.data;
  },
  resume: async (): Promise<OfflineTaskSettingsResponse> => {
    const response = await api.post("/offline-tasks/resume");
    return response.data;
  },
  getWorker: async (): Promise<OfflineTaskWorkerStatus> => {
    const response = await api.get("/offline-tasks/worker");
    return response.data;
  },
  /** 单个任务详情：比列表多 payload / result，用于排查失败原因 */
  get: async (taskId: string): Promise<OfflineTask> => {
    const response = await api.get(`/offline-tasks/${taskId}`);
    return response.data;
  },
  updatePriority: async (taskId: string, priority: number): Promise<OfflineTask> => {
    const response = await api.patch(`/offline-tasks/${taskId}`, { priority });
    return response.data;
  },
  cancel: async (taskId: string): Promise<OfflineTask> => {
    const response = await api.post(`/offline-tasks/${taskId}/cancel`);
    return response.data;
  },
  /** 批量取消：传 ids 取消勾选的任务；或按筛选条件取消当前筛选下全部可取消任务 */
  cancelBatch: async (params: {
    ids?: string[];
    status?: string | string[];
    type?: string;
    search?: string;
    /** 无筛选条件时显式确认「全部任务」 */
    all?: boolean;
  }): Promise<OfflineTaskBatchCancelResult> => {
    const { status, ...rest } = params;
    const statusParam = Array.isArray(status) ? (status.length ? status.join(",") : undefined) : status;
    const response = await api.post("/offline-tasks/cancel-batch", {
      ...rest,
      status: statusParam,
    });
    return response.data;
  },
  /** 批量删除：只有已完成/失败/已取消的任务会被删除，返回实际删除条数 */
  deleteBatch: async (params: {
    ids?: string[];
    status?: string | string[];
    type?: string;
    search?: string;
    /** 无筛选条件时显式确认「全部已结束任务」 */
    all?: boolean;
  }): Promise<{ deleted: number }> => {
    const { status, ...rest } = params;
    const statusParam = Array.isArray(status) ? (status.length ? status.join(",") : undefined) : status;
    const response = await api.post("/offline-tasks/delete-batch", {
      ...rest,
      status: statusParam,
    });
    return response.data;
  },
  retry: async (taskId: string): Promise<OfflineTask> => {
    const response = await api.post(`/offline-tasks/${taskId}/retry`);
    return response.data;
  },
  delete: async (taskId: string): Promise<{ ok: boolean }> => {
    const response = await api.delete(`/offline-tasks/${taskId}`);
    return response.data;
  },
};
