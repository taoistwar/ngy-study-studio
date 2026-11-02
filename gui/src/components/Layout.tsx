import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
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
  GlobalOutlined,
} from '@ant-design/icons'
import ThemeToggle from './ThemeToggle'
import Logo from './Logo'
import { authApi } from '@/services/api'
import { useAuthStore } from '@/stores'
import {
  UI_LANGUAGE_OPTIONS,
  localeToAccountLanguage,
  normalizeLocale,
  useI18n,
  type LocaleCode,
} from '@/i18n'

const { Sider, Header, Content } = AntLayout
const { Text } = Typography

const SIDER_WIDTH = 236
const SIDER_COLLAPSED_WIDTH = 72

/** Menu key -> path (items sharing a path use unique keys) */
const KEY_TO_PATH: { [key: string]: string } = {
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

type MenuSpec = {
  key: string
  labelKey: string
  icon?: ReactNode
  /** 需要的权限点；没写就是所有登录账号可见 */
  permission?: string
  children?: MenuSpec[]
}

const MENU_SPEC: MenuSpec[] = [
  { key: '/', labelKey: 'nav.home', icon: <HomeOutlined /> },
  {
    key: 'study',
    labelKey: 'nav.studyPlatform',
    icon: <BookOutlined />,
    children: [
      { key: '/courses', labelKey: 'nav.courses', icon: <BookOutlined /> },
      { key: '/interpretation', labelKey: 'nav.interpretation', icon: <BulbOutlined /> },
      { key: 'study-files', labelKey: 'nav.fileManager', icon: <FolderOutlined /> },
    ],
  },
  {
    key: 'llm',
    labelKey: 'nav.llm',
    icon: <RobotOutlined />,
    children: [
      { key: '/llm/providers', labelKey: 'nav.providers', icon: <ApiOutlined /> },
      { key: '/llm/models', labelKey: 'nav.models', icon: <RobotOutlined /> },
    ],
  },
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
      { key: '/offline-tasks', labelKey: 'nav.offlineTasks', icon: <ScheduleOutlined /> },
      { key: 'audio-files', labelKey: 'nav.fileManager', icon: <FolderOutlined /> },
    ],
  },
  { key: '/prompts', labelKey: 'nav.prompts', icon: <FileTextOutlined /> },
  {
    key: '/users',
    labelKey: 'nav.users',
    icon: <UserSwitchOutlined />,
    permission: 'manage_users',
  },
  { key: '/settings', labelKey: 'nav.settings', icon: <SettingOutlined /> },
  { key: '/help', labelKey: 'nav.help', icon: <QuestionCircleOutlined /> },
  { key: '/about', labelKey: 'nav.about', icon: <UserOutlined /> },
]

/** 按当前账号的权限点裁剪菜单；父级菜单被裁空后自动消失 */
function filterMenu(nodes: MenuSpec[], can: (permission: string) => boolean): MenuSpec[] {
  return nodes.flatMap((node) => {
    if (node.permission && !can(node.permission)) return []
    if (node.children) {
      const children = filterMenu(node.children, can)
      return children.length > 0 ? [{ ...node, children }] : []
    }
    return [node]
  })
}

function buildMenuItems(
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

// /files 有多个入口，统一高亮「媒体处理 > 文件管理」
PATH_TO_KEY['/files'] = 'audio-files'

/** 在菜单树中查找 key，返回从根到该节点的节点路径 */
function findSpecPath(nodes: MenuSpec[], target: string, trail: MenuSpec[] = []): MenuSpec[] | null {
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

function resolvePageMeta(pathname: string) {
  return (
    [...PAGE_META]
      .sort((a, b) => b.match.length - a.match.length)
      .find((item) => (item.match === '/' ? pathname === '/' : pathname.startsWith(item.match))) ?? {
      titleKey: 'nav.brandSubtitle',
      subtitleKey: '',
    }
  )
}

interface ProfileFormValues {
  display_name: string
  default_language: LocaleCode
  old_password?: string
  new_password?: string
}

const LOCALE_OPTIONS = UI_LANGUAGE_OPTIONS.map((item) => ({
  value: item.value,
  label: item.label,
}))

export default function Layout() {
  const navigate = useNavigate()
  const location = useLocation()
  const [collapsed, setCollapsed] = useState(false)
  const { t, locale, setLocale } = useI18n()

  const user = useAuthStore((s) => s.user)
  const can = useAuthStore((s) => s.can)
  const logout = useAuthStore((s) => s.logout)
  const [profileForm] = Form.useForm<ProfileFormValues>()
  const [profileOpen, setProfileOpen] = useState(false)
  const [savingProfile, setSavingProfile] = useState(false)

  const visibleMenu = useMemo(() => filterMenu(MENU_SPEC, can), [can, user])
  const visibleMenuItems = useMemo(() => buildMenuItems(visibleMenu, t), [visibleMenu, t])

  const selectedKeys = useMemo(
    () => [resolveSelectedKey(location.pathname)],
    [location.pathname],
  )

  const ancestorKeys = useMemo(() => {
    const trail = findSpecPath(MENU_SPEC, selectedKeys[0])
    return trail ? trail.slice(0, -1).map((node) => node.key) : []
  }, [selectedKeys])

  const [openKeys, setOpenKeys] = useState<string[]>(ancestorKeys)

  // 切换路由时确保当前页面所在的菜单分组展开，但不强制收起用户手动打开的分组
  useEffect(() => {
    setOpenKeys((prev) => Array.from(new Set([...prev, ...ancestorKeys])))
  }, [ancestorKeys])

  const pageMeta = useMemo(() => resolvePageMeta(location.pathname), [location.pathname])

  // 面包屑：菜单层级 + 当前页面名，避免与页面内的一级标题重复
  const crumbs = useMemo(() => {
    const trail = findSpecPath(MENU_SPEC, selectedKeys[0]) ?? []
    const ancestors = trail.slice(0, -1).map((node) => t(node.labelKey))
    return [...ancestors, t(pageMeta.titleKey)].filter(Boolean)
  }, [selectedKeys, pageMeta, t])

  const handleMenuClick: MenuProps['onClick'] = ({ key }) => {
    navigate(KEY_TO_PATH[key as string] ?? key)
  }

  /** 切换界面语言：本地立即生效，同时写回账号（下次登录/换设备仍生效） */
  const handleLocaleChange = async (next: LocaleCode) => {
    if (next === locale) return
    setLocale(next)
    if (!user) return
    try {
      const updated = await authApi.updateProfile({
        default_language: localeToAccountLanguage(next),
      })
      useAuthStore.getState().setUser(updated)
      message.success(t('auth.languageSwitched'))
    } catch (e) {
      message.warning(
        t('auth.languageSaveFailed', {
          error: e instanceof Error ? e.message : String(e),
        }),
      )
    }
  }

  const openProfile = () => {
    profileForm.setFieldsValue({
      display_name: user?.display_name ?? '',
      default_language: normalizeLocale(user?.default_language),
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
        message.success(t('auth.passwordChanged'))
      }
      const updated = await authApi.updateProfile({
        display_name: values.display_name,
        default_language: localeToAccountLanguage(values.default_language),
      })
      useAuthStore.getState().setUser(updated)
      message.success(t('auth.profileSaved'))
      setProfileOpen(false)
    } catch (e) {
      message.error(e instanceof Error ? e.message : t('common.saveFailed'))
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
            {user ? t(`role.${user.role}`) : ''}
          </Text>
        </div>
      ),
    },
    { type: 'divider' },
    { key: 'profile', icon: <UserOutlined />, label: t('auth.accountSettings') },
    { key: 'logout', icon: <LogoutOutlined />, label: t('auth.logout'), danger: true },
  ]

  const localeMenu: MenuProps['items'] = UI_LANGUAGE_OPTIONS.map((item) => ({
    key: item.value,
    label: item.label,
  }))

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
              <div className="brand-subtitle">{t('nav.brandSubtitle')}</div>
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
            <span>{t('nav.version')}</span>
          ) : (
            <>
              <span>{t('nav.localOnly')}</span>
              <span>{t('nav.version')}</span>
            </>
          )}
        </div>
      </Sider>

      <AntLayout>
        <Header className="app-header">
          <Button
            type="text"
            shape="circle"
            aria-label={collapsed ? t('nav.expandNav') : t('nav.collapseNav')}
            icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
            onClick={() => setCollapsed((prev) => !prev)}
          />
          <nav className="app-breadcrumb" aria-label={t('nav.breadcrumb')}>
            {crumbs.map((crumb, index) => {
              const isLast = index === crumbs.length - 1
              return (
                <span key={`${crumb}-${index}`} className="crumb-item">
                  {index > 0 && <span className="crumb-sep">/</span>}
                  <span
                    className={isLast ? 'crumb-current' : 'crumb'}
                    title={isLast ? t(pageMeta.subtitleKey ?? '') : undefined}
                  >
                    {crumb}
                  </span>
                </span>
              )
            })}
          </nav>
          <div style={{ flex: 1 }} />
          <Space size={4}>
            <Dropdown
              trigger={['click']}
              placement="bottomRight"
              menu={{
                items: localeMenu,
                selectable: true,
                selectedKeys: [locale],
                onClick: ({ key }) => void handleLocaleChange(key as LocaleCode),
              }}
            >
              <Button type="text" shape="circle" aria-label={t('auth.uiLanguage')} icon={<GlobalOutlined />} />
            </Dropdown>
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
                    {user ? t(`role.${user.role}`) : ''}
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
        title={t('auth.accountSettings')}
        open={profileOpen}
        onCancel={() => setProfileOpen(false)}
        onOk={handleProfileSave}
        confirmLoading={savingProfile}
        okText={t('common.save')}
        cancelText={t('common.cancel')}
        forceRender
      >
        <Form form={profileForm} layout="vertical">
          <Form.Item
            name="display_name"
            label={t('auth.displayName')}
            rules={[{ required: true, message: t('auth.displayNameRequired') }]}
          >
            <Input placeholder={t('auth.displayNamePlaceholder')} />
          </Form.Item>
          <Form.Item
            name="default_language"
            label={t('auth.defaultLanguage')}
            extra={t('auth.defaultLanguageExtra')}
          >
            <Select options={LOCALE_OPTIONS} />
          </Form.Item>
          <Form.Item name="old_password" label={t('auth.oldPassword')} extra={t('auth.oldPasswordExtra')}>
            <Input.Password placeholder={t('auth.oldPassword')} autoComplete="current-password" />
          </Form.Item>
          <Form.Item
            name="new_password"
            label={t('auth.newPassword')}
            rules={[{ min: 6, message: t('auth.newPasswordMin') }]}
          >
            <Input.Password
              placeholder={t('auth.newPasswordPlaceholder')}
              autoComplete="new-password"
            />
          </Form.Item>
        </Form>
      </Modal>
    </AntLayout>
  )
}
