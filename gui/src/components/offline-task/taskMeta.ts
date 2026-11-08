/** 离线任务页共用的状态文案、类型选项与展示格式化。 */

import type { OfflineTaskStatus } from "@/services/api";

export const STATUS_META: Record<OfflineTaskStatus, { label: string; color: string }> = {
  pending: { label: "排队中", color: "default" },
  processing: { label: "执行中", color: "processing" },
  completed: { label: "已完成", color: "success" },
  failed: { label: "失败", color: "error" },
  canceled: { label: "已取消", color: "warning" },
};

export const TYPE_OPTIONS = [
  { value: "asr_offline", label: "离线识别" },
  { value: "asr_realtime", label: "录音识别" },
  { value: "tts_generate", label: "离线合成" },
  { value: "tts_synthesis_segment", label: "合成片段" },
  { value: "tts_preview", label: "音色预览生成" },
  { value: "lesson_subtitle", label: "课节字幕生成" },
  { value: "lesson_convert", label: "课节语言转换" },
  { value: "file_translate", label: "字幕/歌词翻译" },
  { value: "media_merge", label: "媒体文件合并" },
  { value: "media_replace_audio", label: "替换音轨" },
  { value: "interpret", label: "逐句解读" },
  { value: "interpret_qa", label: "解读问答" },
];

export const UNIT_SECONDS: Record<string, number> = {
  seconds: 1,
  minutes: 60,
  hours: 3600,
  days: 86400,
};

export const UNIT_LABELS: Record<string, string> = {
  seconds: "秒",
  minutes: "分钟",
  hours: "小时",
  days: "天",
};

export function formatDuration(seconds?: number | null): string {
  if (seconds == null) return "不限";
  const total = Math.max(Math.floor(seconds), 0);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const parts: string[] = [];
  if (days) parts.push(`${days}天`);
  if (hours) parts.push(`${hours}小时`);
  if (minutes) parts.push(`${minutes}分`);
  if (secs && !days && !hours) parts.push(`${secs}秒`);
  return parts.join("") || "0秒";
}

/** 任务参数里各 handler 用到的字段，未登记的原样展示。 */
const PAYLOAD_LABELS: Record<string, string> = {
  lesson_id: "课节 ID",
  target_language: "目标语言",
  source_language: "原始语言",
  provider_id: "提供方 ID",
  model_id: "模型 ID",
  model_name: "识别模型",
  bilingual: "双语",
  file_id: "文件 ID",
  file_ids: "文件 ID",
  video_file_ids: "视频文件 ID",
  folder_id: "目录 ID",
  parent_id: "父目录 ID",
  record_id: "合成记录 ID",
  segment_index: "片段序号",
  text: "合成文本",
  voice_id: "音色 ID",
  voice_ids: "音色 ID",
  speed: "语速",
  mode: "模式",
  preview_text_ids: "预览文本",
  generate_lyrics: "生成歌词",
  generate_subtitle: "生成字幕",
  generate_text: "生成文本",
  max_split_duration: "最大分段时长",
  expect_video: "按视频处理",
  sentence_index: "句子序号",
  question: "问题",
  dub_suspects: "疑似换人/重叠的句子",
  dub_file_ids: "配音文件",
  speakers: "说话人数",
  failed_segments: "失败句数",
};

export function payloadLabel(key: string): string {
  return PAYLOAD_LABELS[key] ?? key;
}

/** traceparent/tracestate 是链路透传字段，对任务明细没有解释价值。 */
export function isTraceField(key: string): boolean {
  return key === "traceparent" || key === "tracestate";
}

/** 常见失败原因的中文提示，未命中返回空串。 */
export function describeError(text?: string | null): string {
  if (!text) return "";
  const lower = text.toLowerCase();
  if (lower.includes("429") || lower.includes("too many requests")) {
    return "大模型接口限流（429），通常是并发或额度限制，稍后重试一般可以恢复。";
  }
  if (lower.includes("out of memory")) {
    return "显存不足，等占用显存的识别/合成任务结束后再重试。";
  }
  if (lower.includes("timeout") || lower.includes("timed out")) {
    return "调用超时，确认大模型服务可用后再重试。";
  }
  if (lower.includes("401") || lower.includes("unauthorized") || lower.includes("invalid api key")) {
    return "鉴权失败（401），检查「提供方管理」里的 API Key。";
  }
  return "";
}

/** 详情里展示参数/结果：布尔转中文，数组截断，对象保留 JSON。 */
export function formatDetailValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (Array.isArray(value)) {
    if (value.length === 0) return "（空）";
    const shown = value.slice(0, 5).map((item) => formatDetailValue(item));
    return value.length > 5 ? `${shown.join("、")} 等 ${value.length} 项` : shown.join("、");
  }
  if (typeof value === "object") return JSON.stringify(value, null, 2);
  return String(value);
}
