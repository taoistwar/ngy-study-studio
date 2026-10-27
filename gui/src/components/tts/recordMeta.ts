import type { TtsRecordSegmentStatus, TtsRecordStatus } from "@/services/api";

/** 合成记录整体状态 → 文案与颜色 */
export const RECORD_STATUS_META: Record<TtsRecordStatus, { label: string; color: string }> = {
  pending: { label: "待开始", color: "default" },
  processing: { label: "合成中", color: "processing" },
  completed: { label: "已完成", color: "success" },
  partial: { label: "部分完成", color: "warning" },
  failed: { label: "失败", color: "error" },
  canceled: { label: "已取消", color: "default" },
};

/** 片段状态 → 文案与颜色 */
export const SEGMENT_STATUS_META: Record<TtsRecordSegmentStatus, { label: string; color: string }> = {
  pending: { label: "待合成", color: "default" },
  processing: { label: "合成中", color: "processing" },
  success: { label: "已合成", color: "success" },
  error: { label: "失败", color: "error" },
  canceled: { label: "已取消", color: "default" },
};

/** 仍会继续变化的记录状态（列表页据此决定是否轮询） */
export const ACTIVE_RECORD_STATUSES: TtsRecordStatus[] = ["pending", "processing"];
