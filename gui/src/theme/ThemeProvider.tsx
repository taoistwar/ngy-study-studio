import { useEffect, useMemo } from 'react'
import type { ReactNode } from 'react'
import { App as AntApp, ConfigProvider } from 'antd'
import { useThemeStore } from '@/stores'
import { useLocaleStore } from '@/i18n'
import { applyDayjsLocale, getAntdLocale } from '@/i18n/antdLocale'
import { buildAntdTheme } from './antdTheme'

/**
 * 全局皮肤 Provider：同步 html.dark / data-theme，并把同一套主题交给 antd。
 * 同时通过 ConfigProvider.config 让 message / notification / Modal.confirm
 * 这些静态方法弹出层也跟随皮肤与语言。
 *
 * 语言：界面语言存在 useLocaleStore 里（登录后由账号 default_language 覆盖），
 * 这里负责把 antd 组件文案与 dayjs 日期格式一起切过去。
 */
export default function ThemeProvider({ children }: { children: ReactNode }) {
  const mode = useThemeStore((state) => state.mode)
  const locale = useLocaleStore((state) => state.locale)
  const themeConfig = useMemo(() => buildAntdTheme(mode), [mode])
  const antdLocale = useMemo(() => getAntdLocale(locale), [locale])

  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('dark', mode === 'dark')
    root.dataset.theme = mode
  }, [mode])

  useEffect(() => {
    applyDayjsLocale(locale)
    document.documentElement.lang = locale
  }, [locale])

  useEffect(() => {
    ConfigProvider.config({
      theme: themeConfig,
      holderRender: (node) => (
        <ConfigProvider locale={antdLocale} theme={themeConfig}>
          {node}
        </ConfigProvider>
      ),
    })
  }, [themeConfig, antdLocale])

  return (
    <ConfigProvider locale={antdLocale} theme={themeConfig}>
      <AntApp component={false}>{children}</AntApp>
    </ConfigProvider>
  )
}
