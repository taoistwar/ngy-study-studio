import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { FileRecord, ASRHistory } from '@/types'
import type { ThemeMode } from '@/theme/antdTheme'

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
