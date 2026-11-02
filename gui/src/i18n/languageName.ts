/**
 * 语言代码 -> 当前界面语言下的语言名。
 *
 * 用浏览器内置的 `Intl.DisplayNames`，不必为几十种课程语言各写一份翻译；
 * 不支持时回退到后端返回的 label / 代码本身。
 */

import { useCallback } from "react";
import { useLocaleStore } from "./index";
import type { LocaleCode } from "./locale";

export function languageName(
  locale: LocaleCode,
  code?: string | null,
  fallback?: string
): string {
  if (!code) return fallback ?? "";
  try {
    const names = new Intl.DisplayNames([locale], { type: "language" });
    return names.of(code) ?? fallback ?? code;
  } catch {
    return fallback ?? code;
  }
}

/** 组件里用：随界面语言变化自动更新 */
export function useLanguageName() {
  const locale = useLocaleStore((state) => state.locale);
  return useCallback(
    (code?: string | null, fallback?: string) => languageName(locale, code, fallback),
    [locale]
  );
}
