import { useId } from 'react'

type LogoProps = {
  /** 绘制尺寸（正方形） */
  size?: number
  className?: string
}

/**
 * 品牌标识：渐变圆角方块 + 摊开的书 + 播放键，对应「学习 + 音视频」。
 * 渐变 id 用 useId 生成，避免同页多处渲染时冲突。
 */
export default function Logo({ size = 36, className }: LogoProps) {
  const uid = useId().replace(/:/g, '')
  const gradientId = `logo-gradient-${uid}`
  const glowId = `logo-glow-${uid}`

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      role="img"
      aria-label="Study Studio"
      className={className}
    >
      <defs>
        <linearGradient id={gradientId} x1="6" y1="3" x2="34" y2="37" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#6366F1" />
          <stop offset="52%" stopColor="#2F6BF6" />
          <stop offset="100%" stopColor="#06B6D4" />
        </linearGradient>
        <radialGradient id={glowId} cx="30%" cy="16%" r="72%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.34" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
      </defs>

      <rect width="40" height="40" rx="12" fill={`url(#${gradientId})`} />
      <rect width="40" height="40" rx="12" fill={`url(#${glowId})`} />
      <rect
        x="0.5"
        y="0.5"
        width="39"
        height="39"
        rx="11.5"
        fill="none"
        stroke="#ffffff"
        strokeOpacity="0.16"
      />

      {/* 摊开的书 */}
      <g transform="translate(4.4 4.4) scale(1.3)" fill="#ffffff">
        <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
        <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
      </g>

      {/* 书脊 */}
      <rect
        x="19.35"
        y="14"
        width="1.3"
        height="17.2"
        rx="0.65"
        fill={`url(#${gradientId})`}
        opacity="0.9"
      />

      {/* 右页播放键 */}
      <path
        d="M24.7 17.8v6.4l5.4-3.2z"
        fill={`url(#${gradientId})`}
        stroke={`url(#${gradientId})`}
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  )
}
