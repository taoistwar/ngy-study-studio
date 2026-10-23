import { useEffect, useMemo } from 'react'
import type { ReactNode } from 'react'
import { App as AntApp, ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { useThemeStore } from '@/stores'
import { buildAntdTheme } from './antdTheme'

/**
 * 全局皮肤 Provider：同步 html.dark / data-theme，并把同一套主题交给 antd。
 * 同时通过 ConfigProvider.config 让 message / notification / Modal.confirm
 * 这些静态方法弹出层也跟随皮肤。
 */
export default function ThemeProvider({ children }: { children: ReactNode }) {
  const mode = useThemeStore((state) => state.mode)
  const themeConfig = useMemo(() => buildAntdTheme(mode), [mode])

  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('dark', mode === 'dark')
    root.dataset.theme = mode
  }, [mode])

  useEffect(() => {
    ConfigProvider.config({
      theme: themeConfig,
      holderRender: (node) => (
        <ConfigProvider locale={zhCN} theme={themeConfig}>
          {node}
        </ConfigProvider>
      ),
    })
  }, [themeConfig])

  return (
    <ConfigProvider locale={zhCN} theme={themeConfig}>
      <AntApp component={false}>{children}</AntApp>
    </ConfigProvider>
  )
}
