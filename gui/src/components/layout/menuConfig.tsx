import type { ReactNode } from 'react'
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
  ApiOutlined,
  BulbOutlined,
  BookOutlined,
  UserOutlined,
  PlayCircleOutlined,
  CustomerServiceOutlined,
  ScheduleOutlined,
  AppstoreOutlined,
  SettingOutlined,
  FileTextOutlined,
  UserSwitchOutlined,
} from '@ant-design/icons'

/** Menu key -> path (items sharing a path use unique keys) */
export const KEY_TO_PATH: { [key: string]: string } = {
  '/': '/',
  '/offline': '/offline',
  '/offline-tasks': '/offline-tasks',
  '/realtime': '/realtime',
  '/streaming': '/streaming',
  '/history': '/history',
  '/files': '/files',
  '/voices': '/voices',
  '/voice-preview': '/voice-preview',
  '/tts-records': '/tts-records',
  '/courses': '/courses',
  '/interpretation': '/interpretation',
  '/llm/providers': '/llm/providers',
  '/llm/models': '/llm/models',
  'audio-merge': '/merge',
  '/settings': '/settings',
  '/users': '/users',
  '/prompts': '/prompts',
  '/help': '/help',
  '/about': '/about',
}

export type MenuSpec = {
  key: string
  labelKey: string
  icon?: ReactNode
  /** 需要的权限点；没写就是所有登录账号可见 */
  permission?: string
  children?: MenuSpec[]
}

export const MENU_SPEC: MenuSpec[] = [
  { key: '/', labelKey: 'nav.home', icon: <HomeOutlined /> },
  {
    key: 'study',
    labelKey: 'nav.studyPlatform',
    icon: <BookOutlined />,
    children: [
      { key: '/courses', labelKey: 'nav.courses', icon: <BookOutlined /> },
      { key: '/interpretation', labelKey: 'nav.interpretation', icon: <BulbOutlined /> },
    ],
  },
  { key: '/files', labelKey: 'nav.fileManager', icon: <FolderOutlined /> },
  { key: '/offline-tasks', labelKey: 'nav.offlineTasks', icon: <ScheduleOutlined /> },
  {
    key: 'media',
    labelKey: 'nav.media',
    icon: <AppstoreOutlined />,
    children: [
      {
        key: 'asr',
        labelKey: 'nav.asr',
        icon: <AudioOutlined />,
        children: [
          { key: '/offline', labelKey: 'nav.offlineAsr', icon: <AudioOutlined /> },
          { key: '/realtime', labelKey: 'nav.realtimeAsr', icon: <SoundOutlined /> },
          { key: '/streaming', labelKey: 'nav.streamingAsr', icon: <ThunderboltOutlined /> },
          { key: '/history', labelKey: 'nav.asrHistory', icon: <HistoryOutlined /> },
        ],
      },
      {
        key: 'tts',
        labelKey: 'nav.tts',
        icon: <CustomerServiceOutlined />,
        children: [
          { key: '/voices', labelKey: 'nav.voices', icon: <TeamOutlined /> },
          { key: '/voice-preview', labelKey: 'nav.voicePreview', icon: <PlayCircleOutlined /> },
          { key: '/offline-tts', labelKey: 'nav.offlineTts', icon: <AudioOutlined /> },
          { key: '/tts-records', labelKey: 'nav.synthesisRecords', icon: <HistoryOutlined /> },
        ],
      },
      { key: 'audio-merge', labelKey: 'nav.merge', icon: <MergeCellsOutlined /> },
    ],
  },
  {
    key: 'system',
    labelKey: 'nav.system',
    icon: <SettingOutlined />,
    children: [
      { key: '/llm/providers', labelKey: 'nav.providers', icon: <ApiOutlined /> },
      { key: '/llm/models', labelKey: 'nav.models', icon: <RobotOutlined /> },
      { key: '/prompts', labelKey: 'nav.prompts', icon: <FileTextOutlined /> },
      {
        key: '/users',
        labelKey: 'nav.users',
        icon: <UserSwitchOutlined />,
        permission: 'manage_users',
      },
      { key: '/settings', labelKey: 'nav.settings', icon: <SettingOutlined /> },
    ],
  },
  { key: '/help', labelKey: 'nav.help', icon: <QuestionCircleOutlined /> },
  { key: '/about', labelKey: 'nav.about', icon: <UserOutlined /> },
]

/** 按当前账号的权限点裁剪菜单；父级菜单被裁空后自动消失 */
export function filterMenu(
  nodes: MenuSpec[],
  can: (permission: string) => boolean,
): MenuSpec[] {
  return nodes.flatMap((node) => {
    if (node.permission && !can(node.permission)) return []
    if (node.children) {
      const children = filterMenu(node.children, can)
      return children.length > 0 ? [{ ...node, children }] : []
    }
    return [node]
  })
}

export function buildMenuItems(
  nodes: MenuSpec[],
  t: (key: string) => string,
): NonNullable<MenuProps['items']> {
  return nodes.map((node) => ({
    key: node.key,
    icon: node.icon,
    label: t(node.labelKey),
    ...(node.children ? { children: buildMenuItems(node.children, t) } : {}),
  }))
}

/** Path -> 菜单中真实存在的 key（同一路径有多个入口时取菜单树里第一个） */
const PATH_TO_KEY: { [key: string]: string } = {}
;(function collectPathKeys(nodes: MenuSpec[]) {
  nodes.forEach((node) => {
    const path = KEY_TO_PATH[node.key]
    if (path && !node.children && PATH_TO_KEY[path] == null) PATH_TO_KEY[path] = node.key
    if (node.children) collectPathKeys(node.children)
  })
})(MENU_SPEC)

/** 在菜单树中查找 key，返回从根到该节点的节点路径 */
export function findSpecPath(
  nodes: MenuSpec[],
  target: string,
  trail: MenuSpec[] = [],
): MenuSpec[] | null {
  for (const node of nodes) {
    const nextTrail = [...trail, node]
    if (node.key === target) return nextTrail
    if (node.children && node.children.length > 0) {
      const found = findSpecPath(node.children, target, nextTrail)
      if (found) return found
    }
  }
  return null
}

export function resolveSelectedKey(pathname: string): string {
  if (PATH_TO_KEY[pathname]) return PATH_TO_KEY[pathname]
  if (pathname.startsWith('/tts-records')) return PATH_TO_KEY['/tts-records']
  if (pathname.startsWith('/files')) return PATH_TO_KEY['/files']
  if (pathname.startsWith('/merge')) return PATH_TO_KEY['/merge']
  if (pathname.startsWith('/courses') || pathname.startsWith('/study')) {
    return PATH_TO_KEY['/courses']
  }
  return pathname
}

/** 顶栏标题：按路径前缀匹配，最长优先 */
const PAGE_META: Array<{ match: string; titleKey: string; subtitleKey?: string }> = [
  { match: '/', titleKey: 'page.home', subtitleKey: 'page.homeSub' },
  { match: '/courses', titleKey: 'page.courses', subtitleKey: 'page.coursesSub' },
  { match: '/study', titleKey: 'page.study', subtitleKey: 'page.studySub' },
  {
    match: '/interpretation',
    titleKey: 'page.interpretation',
    subtitleKey: 'page.interpretationSub',
  },
  { match: '/llm/providers', titleKey: 'page.providers', subtitleKey: 'page.providersSub' },
  { match: '/llm/models', titleKey: 'page.models', subtitleKey: 'page.modelsSub' },
  { match: '/files/translate', titleKey: 'page.translate', subtitleKey: 'page.translateSub' },
  { match: '/files/dub', titleKey: 'page.dub', subtitleKey: 'page.dubSub' },
  { match: '/files/child', titleKey: 'page.childFile', subtitleKey: 'page.childFileSub' },
  { match: '/files', titleKey: 'page.files', subtitleKey: 'page.filesSub' },
  { match: '/merge', titleKey: 'nav.merge', subtitleKey: 'page.mergeSub' },
  { match: '/offline', titleKey: 'nav.offlineAsr', subtitleKey: 'page.offlineSub' },
  { match: '/realtime', titleKey: 'nav.realtimeAsr', subtitleKey: 'page.realtimeSub' },
  { match: '/streaming', titleKey: 'nav.streamingAsr', subtitleKey: 'page.streamingSub' },
  { match: '/history', titleKey: 'nav.asrHistory', subtitleKey: 'page.historySub' },
  { match: '/voices', titleKey: 'nav.voices', subtitleKey: 'page.voicesSub' },
  { match: '/voice-preview', titleKey: 'nav.voicePreview', subtitleKey: 'page.voicePreviewSub' },
  { match: '/offline-tts', titleKey: 'nav.offlineTts', subtitleKey: 'page.offlineTtsSub' },
  { match: '/tts-records', titleKey: 'nav.synthesisRecords', subtitleKey: 'page.ttsRecordsSub' },
  { match: '/offline-tasks', titleKey: 'nav.offlineTasks', subtitleKey: 'page.offlineTasksSub' },
  { match: '/settings', titleKey: 'page.settings', subtitleKey: 'page.settingsSub' },
  { match: '/users', titleKey: 'page.users', subtitleKey: 'page.usersSub' },
  { match: '/prompts', titleKey: 'page.prompts', subtitleKey: 'page.promptsSub' },
  { match: '/help', titleKey: 'page.help', subtitleKey: 'page.helpSub' },
  { match: '/about', titleKey: 'page.about', subtitleKey: 'page.aboutSub' },
]

export function resolvePageMeta(pathname: string) {
  return (
    [...PAGE_META]
      .sort((a, b) => b.match.length - a.match.length)
      .find((item) => (item.match === '/' ? pathname === '/' : pathname.startsWith(item.match))) ?? {
      titleKey: 'nav.brandSubtitle',
      subtitleKey: '',
    }
  )
}
