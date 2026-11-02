/**
 * axios 实例、鉴权拦截器、401 回调与统一错误处理。
 */

import axios, { AxiosError } from "axios";
import { getAuthToken } from "@/services/authToken";

// API基础URL - Electron中指向本地后端
export const API_BASE_URL = "http://localhost:7860/api";

export const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 600000, // 10 minutes for long audio ASR processing
});

/** 401 时由 auth store 注册的回调负责清状态并跳登录页 */
let unauthorizedHandler: (() => void) | null = null;
export const setUnauthorizedHandler = (handler: (() => void) | null) => {
  unauthorizedHandler = handler;
};

api.interceptors.request.use((config) => {
  const token = getAuthToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error?.response?.status === 401) unauthorizedHandler?.();
    return Promise.reject(error);
  }
);

// Error handling helper
// 用函数声明而不是 const 箭头函数：TS 只对「函数声明」做 never 返回值控制流分析，
// 否则调用方 catch 里调它仍会被判定为缺少 return。
export function handleApiError(error: unknown): never {
  if (axios.isAxiosError(error)) {
    const axiosError = error as AxiosError<{ detail?: string }>;
    const detail = axiosError.response?.data?.detail;
    if (detail) {
      throw new Error(detail);
    }
    if (axiosError.message) {
      throw new Error(axiosError.message);
    }
  }
  if (error instanceof Error) {
    throw error;
  }
  throw new Error("Unknown error");
}

export default api;
