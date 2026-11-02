/**
 * 轻量国际化：文案字典 + 当前界面语言。
 *
 * 用法：
 *   const { t } = useI18n();
 *   <Button>{t("common.save")}</Button>
 *   t("study.interpreted", { language: "English" })
 *
 * 缺键回退顺序：当前语言 → 英文 → 简体中文 → 键名本身。这样新增文案时，
 * 还没翻译的语言会退到英文，不会露出 `study.xxx` 这种内部键。
 */

import { useCallback } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { detectBrowserLocale, type LocaleCode, type Messages } from "./locale";
import zhCN from "./locales/zh-CN";
import zhTW from "./locales/zh-TW";
import en from "./locales/en";
import ru from "./locales/ru";
import ja from "./locales/ja";
import ko from "./locales/ko";

const DICTS: { [key: string]: Messages } = {
  "zh-CN": zhCN,
  "zh-TW": zhTW,
  en,
  ru,
  ja,
  ko,
};

const FALLBACK_LOCALE: LocaleCode = "zh-CN";

interface LocaleState {
  locale: LocaleCode;
  setLocale: (locale: LocaleCode) => void;
}

/** 界面语言：本地持久化，登录后由账号的 default_language 覆盖 */
export const useLocaleStore = create<LocaleState>()(
  persist(
    (set) => ({
      locale: detectBrowserLocale(),
      setLocale: (locale) => set({ locale }),
    }),
    { name: "study-studio:ui-locale" }
  )
);

export type TranslateVars = { [key: string]: string | number };

/** 纯函数翻译，便于在 store / 非组件代码里用 */
export function translate(locale: LocaleCode, key: string, vars?: TranslateVars): string {
  const text =
    DICTS[locale]?.[key] ?? DICTS.en?.[key] ?? DICTS[FALLBACK_LOCALE]?.[key] ?? key;
  if (!vars) return text;
  let result = text;
  for (const [name, value] of Object.entries(vars)) {
    result = result.split(`{${name}}`).join(String(value));
  }
  return result;
}

/** 组件里用：随语言切换自动重新渲染 */
export function useI18n() {
  const locale = useLocaleStore((state) => state.locale);
  const setLocale = useLocaleStore((state) => state.setLocale);
  const t = useCallback(
    (key: string, vars?: TranslateVars) => translate(locale, key, vars),
    [locale]
  );
  return { t, locale, setLocale };
}

/** 非组件环境（store、工具函数）用，读当前语言的最新值 */
export function tGlobal(key: string, vars?: TranslateVars): string {
  return translate(useLocaleStore.getState().locale, key, vars);
}

export * from "./locale";
