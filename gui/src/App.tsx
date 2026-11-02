import { useEffect } from 'react'
import type { ReactNode } from 'react'
import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { Spin } from 'antd'
import Layout from './components/Layout'
import Home from './pages/Home'
import FileManager from './pages/FileManager'
import FileDetail from './pages/FileDetail'
import ChildFileDetail from './pages/ChildFileDetail'
import HelpCenter from './pages/HelpCenter'
import OfflineASR from './pages/OfflineASR'
import OfflineTTS from './pages/OfflineTTS'
import TtsRecords from './pages/TtsRecords'
import TtsRecordDetail from './pages/TtsRecordDetail'
import OfflineTasks from './pages/OfflineTasks'
import ConvertTaskDetail from './pages/ConvertTaskDetail'
import Realtime from './pages/Realtime'
import StreamingAsr from './pages/StreamingAsr'
import History from './pages/History'
import MediaMerge from './pages/MediaMerge'
import VoiceManagement from './pages/VoiceManagement'
import VoicePreview from './pages/VoicePreview'
import LlmProviders from './pages/LlmProviders'
import LlmModels from './pages/LlmModels'
import Interpretation from './pages/Interpretation'
import Study from './pages/Study'
import CourseManagement from './pages/CourseManagement'
import CourseDetail from './pages/CourseDetail'
import TranslateLyrics from './pages/TranslateLyrics'
import DubFromFile from './pages/DubFromFile'
import Settings from './pages/Settings'
import About from './pages/About'
import Login from './pages/Login'
import Users from './pages/Users'
import Prompts from './pages/Prompts'
import { useAuthStore } from '@/stores'

/** 未登录一律送回登录页；首次 /me 校验完成前只显示 loading，避免闪一下登录页 */
function RequireAuth({ children }: { children: ReactNode }) {
  const token = useAuthStore((s) => s.token)
  const ready = useAuthStore((s) => s.ready)
  const location = useLocation()

  if (!ready) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Spin size="large" />
      </div>
    )
  }
  if (!token) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />
  }
  return <>{children}</>
}

export default function App() {
  const token = useAuthStore((s) => s.token)
  const refresh = useAuthStore((s) => s.refresh)

  // 刷新页面后用本地 token 换回最新账号与权限（角色可能已被管理员调整）
  useEffect(() => {
    void refresh()
  }, [refresh, token])

  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route
        path="/"
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        <Route index path="/" element={<Home />} />
        <Route path="/courses" element={<CourseManagement />} />
        <Route path="/courses/:courseId" element={<CourseDetail />} />
        <Route path="/files" element={<FileManager />} />
        <Route path="/files/translate/:fileId" element={<TranslateLyrics />} />
        <Route path="/files/dub/:fileId" element={<DubFromFile />} />
        <Route path="/files/child/:fileId" element={<ChildFileDetail />} />
        <Route path="/files/:fileId" element={<FileDetail />} />
        <Route path="/merge" element={<MediaMerge />} />
        <Route path="/help" element={<HelpCenter />} />
        <Route path="/offline" element={<OfflineASR />} />
        <Route path="/offline-tasks" element={<OfflineTasks />} />
        <Route path="/offline-tasks/:taskId" element={<ConvertTaskDetail />} />
        <Route path="/offline-tts" element={<OfflineTTS />} />
        <Route path="/tts-records" element={<TtsRecords />} />
        <Route path="/tts-records/:recordId" element={<TtsRecordDetail />} />
        <Route path="/voices" element={<VoiceManagement />} />
        <Route path="/voice-preview" element={<VoicePreview />} />
        <Route path="/llm" element={<Navigate to="/llm/providers" replace />} />
        <Route path="/llm/providers" element={<LlmProviders />} />
        <Route path="/llm/models" element={<LlmModels />} />
        <Route path="/interpretation" element={<Interpretation />} />
        <Route path="/study/:lessonId" element={<Study />} />
        <Route path="/realtime" element={<Realtime />} />
        <Route path="/streaming" element={<StreamingAsr />} />
        <Route path="/history" element={<History />} />
        <Route path="/users" element={<Users />} />
        <Route path="/prompts" element={<Prompts />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/about" element={<About />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
