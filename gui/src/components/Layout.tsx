import { useEffect, useMemo, useState } from 'react'
import type { Key } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  Layout as AntLayout,
  Button,
  Dropdown,
  Form,
  Input,
  Menu,
  Modal,
  Select,
  Space,
  Tag,
  Typography,
  message,
} from 'antd'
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
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  LogoutOutlined,
  FileTextOutlined,
  UserSwitchOutlined,
} from '@ant-design/icons'
import ThemeToggle from './ThemeToggle'
import Logo from './Logo'
import { authApi } from '@/services/api'
import { courseLanguageOptions, useLanguages } from '@/services/languages'
import { useAuthStore } from '@/stores'

const { Sider, Header, Content } = AntLayout
const { Text } = Typography

const SIDER_WIDTH = 236
const SIDER_COLLAPSED_WIDTH = 72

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
  '/tts-records': '/tts-records',
  'tts-files': '/files',
  '/courses': '/courses',
  '/interpretation': '/interpretation',
  '/llm/providers': '/llm/providers',
  '/llm/models': '/llm/models',
  'study-files': '/files',
  'audio-merge': '/merge',
  'audio-files': '/files',
  'video-merge': '/merge',
  'video-files': '/files',
  '/settings': '/settings',
  '/users': '/users',
  '/prompts': '/prompts',
  '/help': '/help',
  '/about': '/about',
}

/** 菜单 key -> 需要的权限点；没写就是所有登录账号可见 */
const MENU_PERMISSION: { [key: string]: string } = {
  '/users': 'manage_users',
}

const menuItems: MenuProps['items'] = [
  { key: '/', icon: <HomeOutlined />, label: '首页' },
  {
    key: 'study',
    icon: <BookOutlined />,
    label: '学习平台',
    children: [
      { key: '/courses', icon: <BookOutlined />, label: '课程' },
      { key: '/interpretation', icon: <BulbOutlined />, label: '解读' },

      { key: 'study-files', icon: <FolderOutlined />, label: '文件管理' },
    ],
  },
  {
    key: 'llm',
    icon: <RobotOutlined />,
    label: '大模型',
    children: [
      { key: '/llm/providers', icon: <ApiOutlined />, label: '提供方管理' },
      { key: '/llm/models', icon: <RobotOutlined />, label: '模型管理' },
    ],
  },
  {
    key: 'media',
    icon: <AppstoreOutlined />,
    label: '媒体处理',
    children: [
      {
        key: 'asr',
        icon: <AudioOutlined />,
        label: '语音识别',
        children: [
          { key: '/offline', icon: <AudioOutlined />, label: '离线识别' },
          { key: '/realtime', icon: <SoundOutlined />, label: '录音识别' },
          { key: '/streaming', icon: <ThunderboltOutlined />, label: '流式识别' },
          { key: '/history', icon: <HistoryOutlined />, label: '识别记录' },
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
          { key: '/tts-records', icon: <HistoryOutlined />, label: '合成记录' },
        ],
      },
      { key: 'audio-merge', icon: <MergeCellsOutlined />, label: '媒体合并' },
      { key: '/offline-tasks', icon: <ScheduleOutlined />, label: '离线任务' },
      { key: 'audio-files', icon: <FolderOutlined />, label: '文件管理' },
    ],
  },
  { key: '/prompts', icon: <FileTextOutlined />, label: '提示词模板' },
  { key: '/users', icon: <UserSwitchOutlined />, label: '用户管理' },
  { key: '/settings', icon: <SettingOutlined />, label: '全局配置' },
  { key: '/help', icon: <QuestionCircleOutlined />, label: '帮助中心' },
  { key: '/about', icon: <UserOutlined />, label: '关于' },
]

type MenuNode = {
  key?: Key
  label?: unknown
  children?: MenuNode[]
}

const MENU_TREE = menuItems as MenuNode[]

/** 按当前账号的权限点裁剪菜单；父级菜单被裁空后自动消失 */
function filterMenuByPermission(nodes: MenuNode[], can: (permission: string) => boolean): MenuNode[] {
  return nodes.flatMap((node) => {
    const required = MENU_PERMISSION[String(node.key)]
    if (required && !can(required)) return []
    if (node.children) {
      const children = filterMenuByPermission(node.children, can)
      return children.length > 0 ? [{ ...node, children }] : []
    }
    return [node]
  })
}

/** 菜单 key -> 中文名，用于面包屑 */
const MENU_LABELS: Record<string, string> = {}
  ; (function collectLabels(nodes: MenuNode[]) {
    nodes.forEach((node) => {
      const key = String(node.key)
      if (typeof node.label === 'string') MENU_LABELS[key] = node.label
      if (node.children) collectLabels(node.children)
    })
  })(MENU_TREE)

/** Path -> 菜单中真实存在的 key（同一路径有多个入口时取菜单树里第一个） */
const PATH_TO_KEY: Record<string, string> = {}
  ; (function collectPathKeys(nodes: MenuNode[]) {
    nodes.forEach((node) => {
      const key = String(node.key)
      const path = KEY_TO_PATH[key]
      if (path && !node.children && PATH_TO_KEY[path] == null) PATH_TO_KEY[path] = key
      if (node.children) collectPathKeys(node.children)
    })
  })(MENU_TREE)

// /files 有多个入口，统一高亮「媒体处理 > 文件管理」
PATH_TO_KEY['/files'] = 'audio-files'

/** 在菜单树中查找 key，返回从根到该节点的 key 路径 */
function findKeyPath(nodes: MenuNode[], target: string, trail: string[] = []): string[] | null {
  for (const node of nodes) {
    const key = String(node.key)
    const nextTrail = [...trail, key]
    if (key === target) return nextTrail

    if (node.children && node.children.length > 0) {
      const found = findKeyPath(node.children, target, nextTrail)
      if (found) return found
    }
  }
  return null
}

function resolveSelectedKey(pathname: string): string {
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
const PAGE_META: Array<{ match: string; title: string; subtitle?: string }> = [
  { match: '/', title: '首页', subtitle: '总览与快捷入口' },
  { match: '/courses', title: '课程', subtitle: '课程 · 章节 · 课节' },
  { match: '/study', title: '学习', subtitle: '逐句精听与跟读' },
  { match: '/interpretation', title: '解读', subtitle: '大模型解读课程内容' },
  { match: '/llm/providers', title: '提供方管理', subtitle: '接口地址、密钥与限流 RPM' },
  { match: '/llm/models', title: '模型管理', subtitle: '模型能力与可用列表' },
  { match: '/files/translate', title: '歌词翻译', subtitle: '译文与时间轴对齐' },
  { match: '/files/dub', title: '文件配音', subtitle: '按片段合成配音' },
  { match: '/files/child', title: '子文件详情', subtitle: '片段识别与字幕' },
  { match: '/files', title: '文件管理', subtitle: '媒体文件与子文件' },
  { match: '/merge', title: '媒体合并', subtitle: '音视频拼接与导出' },
  { match: '/offline', title: '离线识别', subtitle: '上传音频批量转写' },
  { match: '/realtime', title: '录音识别', subtitle: '录完音再识别' },
  { match: '/streaming', title: '流式识别', subtitle: '边说边出字' },
  { match: '/history', title: '识别记录', subtitle: '历史结果与字幕' },
  { match: '/voices', title: '音色管理', subtitle: '音色与参考音频' },
  { match: '/voice-preview', title: '音色预览', subtitle: '试听合成效果' },
  { match: '/offline-tts', title: '离线合成', subtitle: '文本转语音' },
  { match: '/tts-records', title: '合成记录', subtitle: '合成任务进度与片段编辑' },
  { match: '/offline-tasks', title: '离线任务', subtitle: '排队、进度与日志' },
  { match: '/settings', title: '全局配置', subtitle: 'GPU 显存策略与应用级开关' },
  { match: '/users', title: '用户管理', subtitle: '账号、角色与默认语言' },
  { match: '/prompts', title: '提示词模板', subtitle: '解读与提问的提示词' },
  { match: '/help', title: '帮助中心', subtitle: '使用说明与常见问题' },
  { match: '/about', title: '关于', subtitle: '作者与项目信息' },
]

function resolvePageMeta(pathname: string) {
  const matched = [...PAGE_META]
    .sort((a, b) => b.match.length - a.match.length)
    .find((item) => (item.match === '/' ? pathname === '/' : pathname.startsWith(item.match)))
  return matched ?? { title: 'Study Studio', subtitle: '' }
}

interface ProfileFormValues {
  display_name: string
  default_language: string
  old_password?: string
  new_password?: string
}

export default function Layout() {
  const navigate = useNavigate()
  const location = useLocation()
  const [collapsed, setCollapsed] = useState(false)

  const user = useAuthStore((s) => s.user)
  const can = useAuthStore((s) => s.can)
  const logout = useAuthStore((s) => s.logout)
  const languages = useLanguages()
  const [profileForm] = Form.useForm<ProfileFormValues>()
  const [profileOpen, setProfileOpen] = useState(false)
  const [savingProfile, setSavingProfile] = useState(false)

  const visibleMenuItems = useMemo(
    () => filterMenuByPermission(MENU_TREE, can) as MenuProps['items'],
    [can, user],
  )
  const languageOptions = courseLanguageOptions(languages)

  const selectedKeys = useMemo(
    () => [resolveSelectedKey(location.pathname)],
    [location.pathname],
  )

  const ancestorKeys = useMemo(() => {
    const trail = findKeyPath(MENU_TREE, selectedKeys[0])
    return trail ? trail.slice(0, -1) : []
  }, [selectedKeys])

  const [openKeys, setOpenKeys] = useState<string[]>(ancestorKeys)

  // 切换路由时确保当前页面所在的菜单分组展开，但不强制收起用户手动打开的分组
  useEffect(() => {
    setOpenKeys((prev) => Array.from(new Set([...prev, ...ancestorKeys])))
  }, [ancestorKeys])

  const pageMeta = useMemo(() => resolvePageMeta(location.pathname), [location.pathname])

  // 面包屑：菜单层级 + 当前页面名，避免与页面内的一级标题重复
  const crumbs = useMemo(() => {
    const trail = findKeyPath(MENU_TREE, selectedKeys[0]) ?? []
    const ancestors = trail
      .slice(0, -1)
      .map((key) => MENU_LABELS[key])
      .filter(Boolean)
    return [...ancestors, pageMeta.title]
  }, [selectedKeys, pageMeta])

  const handleMenuClick: MenuProps['onClick'] = ({ key }) => {
    const path = KEY_TO_PATH[key as string] ?? key
    navigate(path)
  }

  const openProfile = () => {
    profileForm.setFieldsValue({
      display_name: user?.display_name ?? '',
      default_language: user?.default_language ?? 'zh',
      old_password: '',
      new_password: '',
    })
    setProfileOpen(true)
  }

  const handleProfileSave = async () => {
    const values = await profileForm.validateFields()
    setSavingProfile(true)
    try {
      if (values.new_password) {
        const res = await authApi.changePassword(values.old_password ?? '', values.new_password)
        useAuthStore.getState().applySession(res.token, res.user)
        message.success('密码已修改，其它设备上的登录已失效')
      }
      await authApi.updateProfile({
        display_name: values.display_name,
        default_language: values.default_language,
      })
      await useAuthStore.getState().refresh()
      message.success('账号设置已保存')
      setProfileOpen(false)
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存失败')
    } finally {
      setSavingProfile(false)
    }
  }

  const handleLogout = async () => {
    await logout()
    navigate('/login', { replace: true })
  }

  const accountMenu: MenuProps['items'] = [
    {
      key: 'info',
      disabled: true,
      label: (
        <div className="py-1">
          <div>{user?.display_name || user?.username}</div>
          <Text type="secondary" className="text-xs">
            {user?.role_label}
          </Text>
        </div>
      ),
    },
    { type: 'divider' },
    { key: 'profile', icon: <UserOutlined />, label: '账号设置' },
    { key: 'logout', icon: <LogoutOutlined />, label: '退出登录', danger: true },
  ]

  return (
    <AntLayout hasSider style={{ minHeight: '100vh' }}>
      <Sider
        className="app-sider"
        width={SIDER_WIDTH}
        collapsedWidth={SIDER_COLLAPSED_WIDTH}
        collapsed={collapsed}
        trigger={null}
        breakpoint="lg"
        onBreakpoint={(broken) => setCollapsed(broken)}
        style={{ position: 'sticky', top: 0, height: '100vh', zIndex: 30 }}
      >
        <div className="app-brand" onClick={() => navigate('/')}>
          <div className="brand-mark">
            <Logo size={36} />
          </div>
          {!collapsed && (
            <div className="brand-text">
              <div className="brand-title">Study Studio</div>
              <div className="brand-subtitle">多媒体学习工作台</div>
            </div>
          )}
        </div>
        <Menu
          mode="inline"
          selectedKeys={selectedKeys}
          items={visibleMenuItems}
          onClick={handleMenuClick}
          triggerSubMenuAction="hover"
          className="app-sider-menu"
          {...(collapsed ? {} : { openKeys, onOpenChange: setOpenKeys })}
        />
        <div className="app-sider-footer">
          {collapsed ? (
            <span>v1.0</span>
          ) : (
            <>
              <span>本地运行 · 数据不外传</span>
              <span>v1.0</span>
            </>
          )}
        </div>
      </Sider>

      <AntLayout>
        <Header className="app-header">
          <Button
            type="text"
            shape="circle"
            aria-label={collapsed ? '展开导航' : '收起导航'}
            icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
            onClick={() => setCollapsed((prev) => !prev)}
          />
          <nav className="app-breadcrumb" aria-label="当前位置">
            {crumbs.map((crumb, index) => {
              const isLast = index === crumbs.length - 1
              return (
                <span key={`${crumb}-${index}`} className="crumb-item">
                  {index > 0 && <span className="crumb-sep">/</span>}
                  <span
                    className={isLast ? 'crumb-current' : 'crumb'}
                    title={isLast ? pageMeta.subtitle : undefined}
                  >
                    {crumb}
                  </span>
                </span>
              )
            })}
          </nav>
          <div style={{ flex: 1 }} />
          <Space size={4}>
            <ThemeToggle />
            <Dropdown
              trigger={['click']}
              placement="bottomRight"
              menu={{
                items: accountMenu,
                onClick: ({ key }) => {
                  if (key === 'profile') openProfile()
                  if (key === 'logout') void handleLogout()
                },
              }}
            >
              <Button type="text" className="app-user-button">
                <Space size={6}>
                  <UserOutlined />
                  <span className="hidden sm:inline">{user?.display_name || user?.username}</span>
                  <Tag color="blue" className="!mr-0">
                    {user?.role_label}
                  </Tag>
                </Space>
              </Button>
            </Dropdown>
          </Space>
        </Header>

        <Content className="app-content">
          <div key={location.pathname} className="route-fade">
            <Outlet />
          </div>
        </Content>
      </AntLayout>

      <Modal
        title="账号设置"
        open={profileOpen}
        onCancel={() => setProfileOpen(false)}
        onOk={handleProfileSave}
        confirmLoading={savingProfile}
        okText="保存"
        cancelText="取消"
        forceRender
      >
        <Form form={profileForm} layout="vertical">
          <Form.Item name="display_name" label="显示名" rules={[{ required: true, message: '请输入显示名' }]}>
            <Input placeholder="界面上显示的名字" />
          </Form.Item>
          <Form.Item
            name="default_language"
            label="默认语言"
            extra="界面国际化与提问作答使用该语言；逐句解读按所看语言版本强制对应语言。"
          >
            <Select options={languageOptions} />
          </Form.Item>
          <Form.Item name="old_password" label="原密码" extra="不修改密码时留空">
            <Input.Password placeholder="原密码" autoComplete="current-password" />
          </Form.Item>
          <Form.Item
            name="new_password"
            label="新密码"
            rules={[{ min: 6, message: '新密码至少 6 位' }]}
            dependencies={['old_password']}
          >
            <Input.Password placeholder="至少 6 位，留空表示不修改" autoComplete="new-password" />
          </Form.Item>
        </Form>
      </Modal>
    </AntLayout>
  )
}
