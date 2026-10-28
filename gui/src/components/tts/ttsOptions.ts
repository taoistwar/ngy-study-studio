import type { TTSVoice } from "@/services/api";
import { languageLabel, useLanguages } from "@/services/languages";

// TTS 模型支持的语言代码（Auto 是模型自己的语言探测哨兵值，原样透传），
// 展示文案由 /api/languages 提供
export const TTS_LANGUAGE_CODES = ["zh", "en"];

// 语速倍率范围，与后端 api/tts/model.py 的 SPEED_MIN/SPEED_MAX 保持一致
export const SPEED_MIN = 0.5;
export const SPEED_MAX = 2.0;
export const SPEED_STEP = 0.05;
export const SPEED_MARKS = { 0.5: "0.5x", 1: "1x", 1.5: "1.5x", 2: "2x" };

// Fallback if API fails (builtin voices)
export const DEFAULT_VOICES: TTSVoice[] = [
  { id: "Vivian", name: "薇薇安 - 明亮清晰，适合快语速", type: "builtin" },
  { id: "Serena", name: "Serena - 温暖柔和，适合旁白/知识类", type: "builtin" },
  { id: "Uncle_Fu", name: "福叔 - 低沉稳重，适合正式叙述", type: "builtin" },
  { id: "Dylan", name: "Dylan - 北京话，口语感", type: "builtin" },
  { id: "Eric", name: "Eric - 成都话，轻松对话", type: "builtin" },
  { id: "Ryan", name: "Ryan - 英文男声，有节奏感", type: "builtin" },
  { id: "Aiden", name: "Aiden - 美式男声，阳光清晰", type: "builtin" },
  { id: "Ono_Anna", name: "Ono Anna - 日文，轻快礼貌", type: "builtin" },
  { id: "Sohee", name: "Sohee - 韩文，温暖细腻", type: "builtin" },
];

/** 音色下拉文案：克隆/设计音色加后缀区分来源 */
export function voiceOptionLabel(voice: TTSVoice): string {
  if (voice.type === "cloned") return `${voice.name} (克隆)`;
  if (voice.type === "designed") return `${voice.name} (设计)`;
  return voice.name;
}

/** 语言下拉选项：模型支持的语言 + 自动检测，文案由 /api/languages 提供 */
export function useTtsLanguageOptions() {
  const languages = useLanguages();
  return [
    ...TTS_LANGUAGE_CODES.map((code) => ({
      value: code,
      label: languageLabel(languages, code) || code,
    })),
    { value: "Auto", label: "自动检测" },
  ];
}
