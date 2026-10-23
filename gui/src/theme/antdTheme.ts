import { theme } from 'antd'
import type { ThemeConfig } from 'antd'

export type ThemeMode = 'light' | 'dark'

const fontFamily =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', Roboto, 'Helvetica Neue', Arial, sans-serif"

const sharedTokens: ThemeConfig['token'] = {
  borderRadius: 10,
  borderRadiusLG: 16,
  borderRadiusSM: 8,
  controlHeight: 36,
  controlHeightLG: 42,
  controlHeightSM: 28,
  fontFamily,
  fontSize: 14,
  wireframe: false,
  motionDurationMid: '0.18s',
  colorSuccess: '#10b981',
  colorWarning: '#f59e0b',
  colorError: '#ef4444',
}

/** 根据皮肤模式生成 antd 主题；与 src/index.css 中的 CSS 变量保持同一套色值 */
export function buildAntdTheme(mode: ThemeMode): ThemeConfig {
  const isDark = mode === 'dark'

  return {
    algorithm: isDark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: {
      ...sharedTokens,
      colorPrimary: isDark ? '#3b82f6' : '#2563eb',
      colorInfo: isDark ? '#3b82f6' : '#2563eb',
      colorLink: isDark ? '#6ea8ff' : '#2563eb',
      colorLinkHover: isDark ? '#9dc0ff' : '#1d4ed8',
      colorPrimaryBg: isDark ? 'rgba(59, 130, 246, 0.16)' : '#eff5ff',

      colorBgLayout: isDark ? '#0a0e16' : '#f3f6fb',
      colorBgContainer: isDark ? '#141a24' : '#ffffff',
      colorBgElevated: isDark ? '#1a2230' : '#ffffff',
      colorBgSpotlight: isDark ? '#232c3a' : '#1f2937',

      colorBorder: isDark ? '#2e394a' : '#d8e0ec',
      colorBorderSecondary: isDark ? '#232c3a' : '#e9eef7',

      colorText: isDark ? '#e8edf6' : '#0f172a',
      colorTextSecondary: isDark ? '#adb8ca' : '#4b5768',
      colorTextTertiary: isDark ? '#7c889c' : '#7c8aa0',
      colorTextQuaternary: isDark ? '#5b6779' : '#a2adc0',

      colorFillSecondary: isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(15, 23, 42, 0.04)',
      colorFillTertiary: isDark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(15, 23, 42, 0.03)',
      colorFillQuaternary: isDark ? 'rgba(255, 255, 255, 0.03)' : 'rgba(15, 23, 42, 0.02)',

      boxShadow: isDark
        ? '0 1px 2px rgba(0, 0, 0, 0.4), 0 12px 30px -16px rgba(0, 0, 0, 0.7)'
        : '0 1px 2px rgba(15, 23, 42, 0.04), 0 10px 26px -14px rgba(15, 23, 42, 0.16)',
      boxShadowSecondary: isDark
        ? '0 18px 40px -18px rgba(0, 0, 0, 0.8)'
        : '0 18px 40px -18px rgba(15, 23, 42, 0.28)',
    },
    components: {
      Layout: {
        bodyBg: 'transparent',
        headerBg: 'transparent',
        siderBg: 'transparent',
        headerHeight: 64,
        headerPadding: '0 24px',
      },
      Menu: {
        itemBg: 'transparent',
        subMenuItemBg: 'transparent',
        itemColor: isDark ? '#adb8ca' : '#4b5768',
        itemHoverColor: isDark ? '#e8edf6' : '#0f172a',
        itemHoverBg: isDark ? 'rgba(255, 255, 255, 0.06)' : '#f2f6fd',
        itemSelectedBg: isDark ? 'rgba(59, 130, 246, 0.2)' : '#eaf2ff',
        itemSelectedColor: isDark ? '#9dc0ff' : '#2563eb',
        itemHeight: 40,
        itemMarginInline: 10,
        itemMarginBlock: 4,
        itemBorderRadius: 10,
        activeBarBorderWidth: 0,
        iconSize: 16,
        collapsedIconSize: 18,
      },
      Card: {
        borderRadiusLG: 16,
      },
      Table: {
        headerBg: isDark ? '#1a2230' : '#f1f5fc',
        headerColor: isDark ? '#c2cdde' : '#475569',
        rowHoverBg: isDark ? 'rgba(59, 130, 246, 0.08)' : '#f5f9ff',
        borderColor: isDark ? '#232c3a' : '#e8eef8',
      },
    },
  }
}
