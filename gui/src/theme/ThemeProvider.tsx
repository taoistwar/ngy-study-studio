import { useEffect, useMemo } from 'react'
import type { ReactNode } from 'react'
import { App as AntApp, ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import enUS from 'antd/locale/en_US'
import { useAuthStore, useThemeStore } from '@/stores'
import { buildAntdTheme } from './antdTheme'

/**
 * 全局皮肤 Provider：同步 html.dark / data-theme，并把同一套主题交给 antd。
 * 同时通过 ConfigProvider.config 让 message / notification / Modal.confirm
 * 这些静态方法弹出层也跟随皮肤。
 *
 * 语言：登录账号的「默认语言」决定 antd 组件的内置文案（中/英），
 * 这也是「用户默认语言用于国际化」的落地点。
 */
export default function ThemeProvider({ children }: { children: ReactNode }) {
  const mode = useThemeStore((state) => state.mode)
  const defaultLanguage = useAuthStore((state) => state.user?.default_language)
  const themeConfig = useMemo(() => buildAntdTheme(mode), [mode])
  const locale = defaultLanguage === 'en' ? enUS : zhCN

  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('dark', mode === 'dark')
    root.dataset.theme = mode
  }, [mode])

  useEffect(() => {
    ConfigProvider.config({
      theme: themeConfig,
      holderRender: (node) => (
        <ConfigProvider locale={locale} theme={themeConfig}>
          {node}
        </ConfigProvider>
      ),
    })
  }, [themeConfig, locale])

  return (
    <ConfigProvider locale={locale} theme={themeConfig}>
      <AntApp component={false}>{children}</AntApp>
    </ConfigProvider>
  )
}
