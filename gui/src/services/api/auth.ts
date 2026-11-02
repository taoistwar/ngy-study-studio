/**
 * 账号、角色与用户管理。
 */

import { api } from "./client";

// ==================== 账号与权限 API ====================

export type UserRole = "user" | "advanced" | "admin" | "superadmin";

export interface AuthUser {
  id: string;
  username: string;
  display_name: string;
  role: UserRole;
  role_label: string;
  /** 账号默认语言：界面国际化与提问作答都用它 */
  default_language: string;
  enabled: boolean;
  created_at: string;
  last_login_at: string | null;
  permissions: string[];
}

export interface RoleMeta {
  value: UserRole;
  label: string;
  permissions: string[];
}

export interface AuthMeta {
  roles: RoleMeta[];
  permissions: { value: string; label: string }[];
  superadmin_role: UserRole;
}

export const authApi = {
  login: async (
    username: string,
    password: string
  ): Promise<{ token: string; user: AuthUser }> => {
    const response = await api.post("/auth/login", { username, password });
    return response.data;
  },

  me: async (): Promise<AuthUser> => {
    const response = await api.get("/auth/me");
    return response.data.user;
  },

  logout: async (): Promise<void> => {
    await api.post("/auth/logout");
  },

  changePassword: async (
    oldPassword: string,
    newPassword: string
  ): Promise<{ token: string; user: AuthUser }> => {
    const response = await api.patch("/auth/password", {
      old_password: oldPassword,
      new_password: newPassword,
    });
    return response.data;
  },

  updateProfile: async (params: {
    display_name?: string;
    default_language?: string;
  }): Promise<AuthUser> => {
    const response = await api.patch("/auth/me", params);
    return response.data.user;
  },

  meta: async (): Promise<AuthMeta> => {
    const response = await api.get("/auth/meta");
    return response.data;
  },
};

export const userApi = {
  list: async (): Promise<{ users: AuthUser[]; current_user_id: string }> => {
    const response = await api.get("/users");
    return response.data;
  },

  create: async (params: {
    username: string;
    password: string;
    role: UserRole;
    display_name?: string;
    default_language?: string;
  }): Promise<AuthUser> => {
    const response = await api.post("/users", params);
    return response.data;
  },

  update: async (
    userId: string,
    params: {
      display_name?: string;
      role?: UserRole;
      default_language?: string;
      enabled?: boolean;
      password?: string;
    }
  ): Promise<AuthUser> => {
    const response = await api.patch(`/users/${userId}`, params);
    return response.data;
  },

  remove: async (userId: string): Promise<void> => {
    await api.delete(`/users/${userId}`);
  },
};
