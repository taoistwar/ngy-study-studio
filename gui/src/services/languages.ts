import { useEffect } from "react";
import { create } from "zustand";
import { languageApi, type LanguageInfo } from "@/services/api";

interface LanguageState {
  languages: LanguageInfo[];
  loaded: boolean;
  load: () => Promise<void>;
}

/** 语言目录全局缓存：后端 /api/languages 是唯一来源 */
export const useLanguageStore = create<LanguageState>((set, get) => ({
  languages: [],
  loaded: false,
  load: async () => {
    if (get().loaded) return;
    set({ loaded: true });
    try {
      const res = await languageApi.list();
      set({ languages: res.languages ?? [] });
    } catch {
      // 接口不可用时保持空表，界面回退显示语言代码，不反复重试
    }
  },
}));

/** 页面里用：首次挂载拉取语言表，之后读全局缓存 */
export function useLanguages(): LanguageInfo[] {
  const languages = useLanguageStore((s) => s.languages);
  const load = useLanguageStore((s) => s.load);
  useEffect(() => {
    void load();
  }, [load]);
  return languages;
}

/** 语言代码 → 界面文案；表还没加载完时回退显示代码 */
export const languageLabel = (languages: LanguageInfo[], value?: string | null) =>
  languages.find((l) => l.code === value)?.label ?? value ?? "";

/** 课程/课节/TTS 的语言选项 */
export const courseLanguageOptions = (languages: LanguageInfo[]) =>
  languages.filter((l) => l.course).map((l) => ({ value: l.code, label: l.label }));

/** 课节「转换语言」的目标语言选项 */
export const convertLanguageOptions = (languages: LanguageInfo[]) =>
  languages.filter((l) => l.convertible).map((l) => ({ value: l.code, label: l.label }));
