import { Routes, Route, Navigate } from 'react-router-dom'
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

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Layout />}>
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
        <Route path="/settings" element={<Settings />} />
        <Route path="/about" element={<About />} />
      </Route>
    </Routes>
  )
}
