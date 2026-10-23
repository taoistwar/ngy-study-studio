import { useMemo } from 'react'
import { Outlet } from 'react-router-dom'
import { Layout as AntLayout, Menu } from 'antd'
import type { MenuProps } from 'antd'
import {
  HomeOutlined,
  AudioOutlined,
  SoundOutlined,
  ThunderboltOutlined,
  HistoryOutlined,
  FolderOutlined,
  QuestionCircleOutlined,
  MergeCellsOutlined,
  TeamOutlined,
  RobotOutlined,
  BulbOutlined,
  BookOutlined,
  UserOutlined,
  PlayCircleOutlined,
  CustomerServiceOutlined,
  ScheduleOutlined,
  AppstoreOutlined,
} from '@ant-design/icons'
import { useNavigate, useLocation } from 'react-router-dom'

const { Header, Content } = AntLayout

/** Menu key -> path (for items that share same path we use unique keys) */
const KEY_TO_PATH: Record<string, string> = {
  '/': '/',
  '/offline': '/offline',
  '/offline-tasks': '/offline-tasks',
  '/realtime': '/realtime',
  '/streaming': '/streaming',
  '/history': '/history',
  'asr-files': '/files',
  '/voices': '/voices',
  '/voice-preview': '/voice-preview',
  'tts-files': '/files',
  '/courses': '/courses',
  '/interpretation': '/interpretation',
  '/llm': '/llm',
  'study-files': '/files',
  'audio-merge': '/merge',
  'audio-files': '/files',
  'video-merge': '/merge',
  'video-files': '/files',
  '/help': '/help',
  '/about': '/about',
}

/** Path -> first menu key that points to it (for selectedKeys when path has multiple keys) */
const PATH_TO_KEY: Record<string, string> = {}
Object.entries(KEY_TO_PATH).forEach(([key, path]) => {
  if (PATH_TO_KEY[path] == null) PATH_TO_KEY[path] = key
})

const menuItems: MenuProps['items'] = [
  { key: '/', icon: <HomeOutlined />, label: '首页' },
  {
    key: 'media',
    icon: <AppstoreOutlined />,
    label: '媒体处理',
    children: [
      { key: '/offline-tasks', icon: <ScheduleOutlined />, label: '离线任务' },
      {
        key: 'asr',
        icon: <AudioOutlined />,
        label: '语音识别',
        children: [
          { key: '/offline', icon: <AudioOutlined />, label: '离线识别' },
          { key: '/realtime', icon: <SoundOutlined />, label: '录音识别' },
          { key: '/streaming', icon: <ThunderboltOutlined />, label: '流式识别' },
          { key: '/history', icon: <HistoryOutlined />, label: '识别记录' },
          { key: 'asr-files', icon: <FolderOutlined />, label: '文件管理' },
        ],
      },
      {
        key: 'tts',
        icon: <CustomerServiceOutlined />,
        label: '语音合成',
        children: [
          { key: '/voices', icon: <TeamOutlined />, label: '音色管理' },
          { key: '/voice-preview', icon: <PlayCircleOutlined />, label: '音色预览' },
          { key: '/offline-tts', icon: <AudioOutlined />, label: '离线合成' },
          { key: 'tts-files', icon: <FolderOutlined />, label: '文件管理' },
        ],
      },
      {
        key: 'audio',
        icon: <MergeCellsOutlined />,
        label: '音频处理',
        children: [
          { key: 'audio-merge', icon: <MergeCellsOutlined />, label: '媒体合并' },
          { key: 'audio-files', icon: <FolderOutlined />, label: '文件管理' },
        ],
      },
      {
        key: 'video',
        icon: <MergeCellsOutlined />,
        label: '视频处理',
        children: [
          { key: 'video-merge', icon: <MergeCellsOutlined />, label: '媒体合并' },
          { key: 'video-files', icon: <FolderOutlined />, label: '文件管理' },
        ],
      },
    ],
  },
  {
    key: 'study',
    icon: <BookOutlined />,
    label: '学习平台',
    children: [
      { key: '/courses', icon: <BookOutlined />, label: '课程' },
      { key: '/interpretation', icon: <BulbOutlined />, label: '解读' },
      { key: '/llm', icon: <RobotOutlined />, label: '大模型管理' },
      { key: 'study-files', icon: <FolderOutlined />, label: '文件管理' },
    ],
  },
  { key: '/help', icon: <QuestionCircleOutlined />, label: '帮助中心' },
  { key: '/about', icon: <UserOutlined />, label: '关于' },
]

export default function Layout() {
  const navigate = useNavigate()
  const location = useLocation()

  const selectedKeys = useMemo(() => {
    const path = location.pathname
    if (PATH_TO_KEY[path]) return [PATH_TO_KEY[path]]
    if (path.startsWith('/files')) return [PATH_TO_KEY['/files']]
    if (path.startsWith('/merge')) return [PATH_TO_KEY['/merge']]
    if (path.startsWith('/courses') || path.startsWith('/study')) return [PATH_TO_KEY['/courses']]
    return [path]
  }, [location.pathname])

  const handleMenuClick: MenuProps['onClick'] = ({ key }) => {
    const path = KEY_TO_PATH[key as string] ?? key
    navigate(path)
  }

  return (
    <AntLayout className="min-h-screen">
      <Header className="bg-white border-b border-gray-200 flex items-center px-6">
        <div className="flex-shrink-0 mr-8">
          <h1 className="text-lg font-bold text-blue-600">ASR 应用</h1>
        </div>
        <Menu
          mode="horizontal"
          selectedKeys={selectedKeys}
          items={menuItems}
          onClick={handleMenuClick}
          triggerSubMenuAction="hover"
          className="border-none flex-1 bg-transparent min-w-0"
          style={{ flex: 1, minWidth: 0 }}
        />
      </Header>
      <Content className="p-6 bg-gray-50 overflow-auto">
        <Outlet />
      </Content>
    </AntLayout>
  )
}
