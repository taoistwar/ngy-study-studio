import { useId } from 'react'

type LogoProps = {
  /** 绘制尺寸（正方形） */
  size?: number
  className?: string
}

/**
 * 品牌标识：渐变圆角方块 + 学士帽，对应「Study 学习」主题。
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

      {/* 学士帽 */}
      <g transform="translate(-1.8 -0.87) scale(1.09)">
        <path d="M20 9.9 33.2 16 20 22.1 6.8 16z" fill="#ffffff" />
        <path
          d="M13.2 19.4v4.3c0 2.7 3.1 4.6 6.8 4.6s6.8-1.9 6.8-4.6v-4.3"
          fill="none"
          stroke="#ffffff"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <path d="M31.6 17.4v5.4" stroke="#ffffff" strokeWidth="2.6" strokeLinecap="round" />
        <circle cx="31.6" cy="24.2" r="1.7" fill="#ffffff" />
      </g>
    </svg>
  )
}
