/**
 * 界面语言目录与代码换算。
 *
 * 单独成文件（不 import store / 组件），这样 store 同步账号语言时可以安全引用，
 * 不会和 `@/i18n` 形成循环依赖。
 */

export const LOCALES = ["zh-CN", "zh-TW", "en", "ru", "ja", "ko"] as const;

export type LocaleCode = (typeof LOCALES)[number];

export type Messages = { [key: string]: string };

/** 语言切换器用的选项：语言名一律用该语言自己的写法 */
export const UI_LANGUAGE_OPTIONS: { value: LocaleCode; label: string; english: string }[] = [
  { value: "zh-CN", label: "简体中文", english: "Simplified Chinese" },
  { value: "zh-TW", label: "繁體中文", english: "Traditional Chinese" },
  { value: "en", label: "English", english: "English" },
  { value: "ru", label: "Русский", english: "Russian" },
  { value: "ja", label: "日本語", english: "Japanese" },
  { value: "ko", label: "한국어", english: "Korean" },
];

const FALLBACK: LocaleCode = "zh-CN";

/** 浏览器 / 账号里的语言代码 → 界面语言 */
export function normalizeLocale(value?: string | null): LocaleCode {
  if (!value) return FALLBACK;
  const raw = String(value).replace("_", "-");
  if (raw === "zh" || raw === "zh-CN" || raw === "zh-Hans" || raw === "zh-SG") return "zh-CN";
  if (raw === "zh-TW" || raw === "zh-Hant" || raw === "zh-HK" || raw === "zh-MO") return "zh-TW";
  if ((LOCALES as readonly string[]).includes(raw)) return raw as LocaleCode;
  // 其它语言代码（de/fr/yue…）暂时回退简体中文
  return FALLBACK;
}

/** 界面语言 → 账号 `default_language`（后端语言代码，zh 是简体中文） */
export function localeToAccountLanguage(locale: LocaleCode): string {
  return locale === "zh-CN" ? "zh" : locale;
}

/** 按浏览器首选语言猜一个初始界面语言 */
export function detectBrowserLocale(): LocaleCode {
  if (typeof navigator === "undefined") return FALLBACK;
  const candidates = [navigator.language, ...(navigator.languages ?? [])];
  for (const candidate of candidates) {
    const normalized = normalizeLocale(candidate);
    if (normalized) return normalized;
  }
  return FALLBACK;
}

/** 当前界面语言是否是中文（用于字体/排版判断） */
export const isChineseLocale = (locale: LocaleCode) => locale.startsWith("zh");
