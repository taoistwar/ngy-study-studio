import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { FileRecord, ASRHistory } from '@/types'
import type { ThemeMode } from '@/theme/antdTheme'
import { authApi, setUnauthorizedHandler, type AuthUser } from '@/services/api'
import { clearAuthToken, getAuthToken, setAuthToken } from '@/services/authToken'
import { normalizeLocale, useLocaleStore } from '@/i18n'

interface AppState {
  // 当前选中的文件
  selectedFile: FileRecord | null
  setSelectedFile: (file: FileRecord | null) => void

  // 侧边栏折叠状态
  sidebarCollapsed: boolean
  toggleSidebar: () => void

  // 全局loading
  loading: boolean
  setLoading: (loading: boolean) => void
}

export const useAppStore = create<AppState>((set) => ({
  selectedFile: null,
  setSelectedFile: (file) => set({ selectedFile: file }),

  sidebarCollapsed: false,
  toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),

  loading: false,
  setLoading: (loading) => set({ loading }),
}))

// 皮肤状态：light / dark，首次进入跟随系统偏好
const THEME_STORAGE_KEY = 'study-studio:theme'

const systemPrefersDark = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-color-scheme: dark)').matches

interface ThemeState {
  mode: ThemeMode
  setMode: (mode: ThemeMode) => void
  toggleMode: () => void
}

export const useThemeStore = create<ThemeState>()(
  persist(
    (set) => ({
      mode: systemPrefersDark() ? 'dark' : 'light',
      setMode: (mode) => set({ mode }),
      toggleMode: () => set((state) => ({ mode: state.mode === 'dark' ? 'light' : 'dark' })),
    }),
    { name: THEME_STORAGE_KEY },
  ),
)

// 文件管理状态
interface FileState {
  files: FileRecord[]
  currentPage: number
  totalPages: number
  total: number
  setFiles: (files: FileRecord[]) => void
  setPage: (page: number, totalPages: number, total: number) => void
}

export const useFileStore = create<FileState>((set) => ({
  files: [],
  currentPage: 1,
  totalPages: 1,
  total: 0,
  setFiles: (files) => set({ files }),
  setPage: (page, totalPages, total) => set({ currentPage: page, totalPages, total }),
}))

// 账号与权限状态：token 单独存 localStorage，避免和主题等持久化混在一起
interface AuthState {
  token: string | null
  user: AuthUser | null
  /** 首次 /me 校验是否已完成，路由守卫用它避免闪一下登录页 */
  ready: boolean
  login: (username: string, password: string) => Promise<void>
  logout: () => Promise<void>
  refresh: () => Promise<void>
  /** 改密后后端会换发新 token，用它同步 store */
  applySession: (token: string, user: AuthUser) => void
  /** 资料被后端更新后（如切换界面语言）同步 store */
  setUser: (user: AuthUser) => void
  clear: () => void
  /** 权限点判断，例如 can('ask') / can('edit_prompt') */
  can: (permission: string) => boolean
}

export const useAuthStore = create<AuthState>((set, get) => ({
  token: getAuthToken(),
  user: null,
  ready: false,

  login: async (username, password) => {
    const res = await authApi.login(username, password)
    setAuthToken(res.token)
    set({ token: res.token, user: res.user, ready: true })
    useLocaleStore.getState().setLocale(normalizeLocale(res.user.default_language))
  },

  logout: async () => {
    try {
      await authApi.logout()
    } catch {
      // 本地登出优先：即使请求失败也要清掉本地会话
    }
    clearAuthToken()
    set({ token: null, user: null, ready: true })
  },

  refresh: async () => {
    if (!get().token) {
      set({ ready: true })
      return
    }
    try {
      const user = await authApi.me()
      set({ user, ready: true })
      // 账号的默认语言是界面语言的权威来源：换设备/换账号后能自动跟上
      useLocaleStore.getState().setLocale(normalizeLocale(user.default_language))
    } catch {
      clearAuthToken()
      set({ token: null, user: null, ready: true })
    }
  },

  applySession: (token, user) => {
    setAuthToken(token)
    set({ token, user, ready: true })
    useLocaleStore.getState().setLocale(normalizeLocale(user.default_language))
  },

  setUser: (user) => {
    set({ user })
    useLocaleStore.getState().setLocale(normalizeLocale(user.default_language))
  },

  clear: () => {
    clearAuthToken()
    set({ token: null, user: null, ready: true })
  },

  can: (permission) => get().user?.permissions.includes(permission) ?? false,
}))

// 任何接口返回 401 都立即清会话，路由守卫随之把用户送回登录页
setUnauthorizedHandler(() => useAuthStore.getState().clear())

// 识别记录状态
interface HistoryState {
  histories: ASRHistory[]
  currentPage: number
  totalPages: number
  total: number
  setHistories: (histories: ASRHistory[]) => void
  setPage: (page: number, totalPages: number, total: number) => void
}

export const useHistoryStore = create<HistoryState>((set) => ({
  histories: [],
  currentPage: 1,
  totalPages: 1,
  total: 0,
  setHistories: (histories) => set({ histories }),
  setPage: (page, totalPages, total) => set({ currentPage: page, totalPages, total }),
}))
