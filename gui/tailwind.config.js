/** @type {import('tailwindcss').Config} */

// 中性色统一走 CSS 变量（见 src/index.css），这样页面里既有的
// text-gray-* / bg-gray-* / border-slate-* 在深浅两套皮肤下自动适配。
const channel = (name) => `rgb(var(${name}) / <alpha-value>)`

export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        gray: {
          50: channel('--c-gray-50'),
          100: channel('--c-gray-100'),
          200: channel('--c-gray-200'),
          300: channel('--c-gray-300'),
          400: channel('--c-gray-400'),
          500: channel('--c-gray-500'),
          600: channel('--c-gray-600'),
          700: channel('--c-gray-700'),
          800: channel('--c-gray-800'),
          900: channel('--c-gray-900'),
        },
        slate: {
          50: channel('--c-slate-50'),
          100: channel('--c-slate-100'),
          200: channel('--c-slate-200'),
          300: channel('--c-slate-300'),
          400: channel('--c-slate-400'),
          500: channel('--c-slate-500'),
          600: channel('--c-slate-600'),
          700: channel('--c-slate-700'),
          800: channel('--c-slate-800'),
          900: channel('--c-slate-900'),
        },
        brand: {
          DEFAULT: channel('--c-brand'),
          soft: channel('--c-brand-soft'),
        },
      },
      boxShadow: {
        card: 'var(--shadow-card)',
        pop: 'var(--shadow-pop)',
      },
    },
  },
  plugins: [],
  // 与 Ant Design 兼容
  corePlugins: {
    preflight: false,
  },
}
