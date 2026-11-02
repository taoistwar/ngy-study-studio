/**
 * 登录 token 的本地存储。
 *
 * 单独放一个小模块（而不是塞进 axios 或 store），是为了避免
 * `api.ts` 与 `stores/index.ts` 互相 import 造成循环依赖。
 */

const TOKEN_KEY = "study-studio:token";

export function getAuthToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string): void {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // 隐私模式下写不进去时忽略，本次会话仍可用（内存里还有 store 的 token）
  }
}

export function clearAuthToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore
  }
}
