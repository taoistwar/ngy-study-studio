/** antd / dayjs 的语言包映射：界面语言切换时一起生效（分页、日期、空状态等组件文案） */

import zhCN from "antd/locale/zh_CN";
import zhTW from "antd/locale/zh_TW";
import enUS from "antd/locale/en_US";
import ruRU from "antd/locale/ru_RU";
import jaJP from "antd/locale/ja_JP";
import koKR from "antd/locale/ko_KR";
import dayjs from "dayjs";
import "dayjs/locale/zh-cn";
import "dayjs/locale/zh-tw";
import "dayjs/locale/ru";
import "dayjs/locale/ja";
import "dayjs/locale/ko";
import type { LocaleCode } from "./locale";

export const ANTD_LOCALES = {
  "zh-CN": zhCN,
  "zh-TW": zhTW,
  en: enUS,
  ru: ruRU,
  ja: jaJP,
  ko: koKR,
};

const DAYJS_LOCALES: { [key: string]: string } = {
  "zh-CN": "zh-cn",
  "zh-TW": "zh-tw",
  en: "en",
  ru: "ru",
  ja: "ja",
  ko: "ko",
};

export function getAntdLocale(locale: LocaleCode) {
  return ANTD_LOCALES[locale] ?? zhCN;
}

/** 同步 dayjs 全局语言，让日期格式化跟着界面语言走 */
export function applyDayjsLocale(locale: LocaleCode) {
  dayjs.locale(DAYJS_LOCALES[locale] ?? "zh-cn");
}
