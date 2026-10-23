import { Tooltip } from 'antd'
import { MoonFilled, SunFilled } from '@ant-design/icons'
import { useThemeStore } from '@/stores'

/** 顶栏的浅色/深色皮肤切换按钮 */
export default function ThemeToggle() {
  const mode = useThemeStore((state) => state.mode)
  const toggleMode = useThemeStore((state) => state.toggleMode)
  const isDark = mode === 'dark'

  return (
    <Tooltip title={isDark ? '切换到浅色皮肤' : '切换到深色皮肤'}>
      <button
        type="button"
        className="theme-toggle"
        aria-label={isDark ? '切换到浅色皮肤' : '切换到深色皮肤'}
        onClick={toggleMode}
      >
        <span key={mode} className="icon-pop" style={{ display: 'inline-flex' }}>
          {isDark ? <MoonFilled /> : <SunFilled />}
        </span>
      </button>
    </Tooltip>
  )
}
