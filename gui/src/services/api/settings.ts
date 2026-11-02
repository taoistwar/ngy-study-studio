/**
 * 全局配置与 GPU 运行状态。
 */

import { api } from "./client";

// ==================== 全局配置 API ====================

/** GPU 模型驻留策略等应用级开关 */
export interface AppSettings {
  /** 连续一段时间没有任务时，把模型从显存卸载 */
  gpu_idle_unload_enabled: boolean;
  /** 空闲多少分钟后卸载 */
  gpu_idle_unload_minutes: number;
  /** 启动时预热模型（没有排队任务时始终不加载） */
  gpu_startup_load_models: boolean;
}

/** 当前显存占用现状 */
export interface GpuRuntimeStatus {
  loaded_models: string[];
  gpu_busy: boolean;
  idle_seconds: number;
  pending_gpu_tasks: number;
  streaming_sessions: number;
  last_release_at: string | null;
  check_interval_seconds: number;
}

export interface AppSettingsResponse {
  settings: AppSettings;
  gpu: GpuRuntimeStatus;
}

export const settingsApi = {
  get: async (): Promise<AppSettingsResponse> => {
    const response = await api.get("/settings");
    return response.data;
  },
  update: async (patch: Partial<AppSettings>): Promise<AppSettingsResponse> => {
    const response = await api.put("/settings", patch);
    return response.data;
  },
  unloadGpu: async (): Promise<AppSettingsResponse & { released: string[] }> => {
    const response = await api.post("/settings/gpu/unload");
    return response.data;
  },
};
