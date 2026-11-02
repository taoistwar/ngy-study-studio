/**
 * 离线任务轮询（带无进展/超时保护）。
 */

import { api } from "./client";

interface PollableTask {
  status: string;
  progress?: number;
  message?: string;
  done?: number;
  error?: string | null;
}

/**
 * 轮询后台任务直到结束。
 *
 * 后端重启或 worker 卡死时任务会一直停在 pending/processing，所以加两道闸：
 * 连续 10 分钟没有变化、总时长超过 6 小时就报错，避免界面无限转圈。
 */
export async function pollOfflineTask<T extends PollableTask>(
  path: string,
  failText: string,
  onProgress?: (task: T) => void
): Promise<T> {
  const startedAt = Date.now();
  let lastChangeAt = startedAt;
  let lastSignature = "";
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const response = await api.get(path);
    const task: T = response.data;
    onProgress?.(task);
    if (task.status === "completed") return task;
    if (task.status === "failed" || task.status === "canceled") {
      throw new Error(task.error || task.message || failText);
    }
    const signature = `${task.status}|${task.done ?? ""}|${task.message ?? ""}`;
    if (signature !== lastSignature) {
      lastSignature = signature;
      lastChangeAt = Date.now();
    }
    if (Date.now() - lastChangeAt > 10 * 60 * 1000) {
      throw new Error(`${failText}：任务长时间没有进展，可能已中断，请到「离线任务」页确认`);
    }
    if (Date.now() - startedAt > 6 * 60 * 60 * 1000) {
      throw new Error(`${failText}：任务超时，请到「离线任务」页确认`);
    }
  }
}
