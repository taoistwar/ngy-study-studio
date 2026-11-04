import { useEffect, useMemo, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  Layout as AntLayout,
  Button,
  Dropdown,
  Menu,
  Space,
  Tag,
  Typography,
  message,
} from 'antd'
import type { MenuProps } from 'antd'
import {
  UserOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  LogoutOutlined,
  GlobalOutlined,
} from '@ant-design/icons'
import ThemeToggle from './ThemeToggle'
import Logo from './Logo'
import AccountSettingsModal from './layout/AccountSettingsModal'
import {
  KEY_TO_PATH,
  MENU_SPEC,
  buildMenuItems,
  filterMenu,
  findSpecPath,
  resolvePageMeta,
  resolveSelectedKey,
} from './layout/menuConfig'
import { authApi } from '@/services/api'
import { useAuthStore } from '@/stores'
import { UI_LANGUAGE_OPTIONS, localeToAccountLanguage, useI18n, type LocaleCode } from '@/i18n'

const { Sider, Header, Content } = AntLayout
const { Text } = Typography

const SIDER_WIDTH = 236
const SIDER_COLLAPSED_WIDTH = 72

export default function Layout() {
  const navigate = useNavigate()
  const location = useLocation()
  const [collapsed, setCollapsed] = useState(false)
  const { t, locale, setLocale } = useI18n()

  const user = useAuthStore((s) => s.user)
  const can = useAuthStore((s) => s.can)
  const logout = useAuthStore((s) => s.logout)
  const [profileOpen, setProfileOpen] = useState(false)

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
                  if (key === 'profile') setProfileOpen(true)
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

      <AccountSettingsModal open={profileOpen} onClose={() => setProfileOpen(false)} />
    </AntLayout>
  )
}
