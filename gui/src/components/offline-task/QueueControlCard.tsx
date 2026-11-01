import { useState } from "react";
import {
  Alert,
  Badge,
  Button,
  Card,
  InputNumber,
  Select,
  Space,
  message,
} from "antd";
import { ClockCircleOutlined, PauseCircleOutlined, PlayCircleOutlined } from "@ant-design/icons";
import dayjs from "dayjs";
import type { OfflineTaskWorkerStatus } from "@/services/api";
import { UNIT_LABELS, UNIT_SECONDS, formatDuration } from "./taskMeta";

interface QueueControlCardProps {
  worker: OfflineTaskWorkerStatus | null;
  /** 当前操作键，用于按钮 loading，如 pause / resume */
  actionKey: string | null;
  onPause: (seconds: number, label: string) => void;
  onResume: () => void;
}

/** 队列控制：手动暂停/恢复，展示 worker 当前状态与暂停到期时间。 */
export default function QueueControlCard({
  worker,
  actionKey,
  onPause,
  onResume,
}: QueueControlCardProps) {
  const [customValue, setCustomValue] = useState<number>(30);
  const [customUnit, setCustomUnit] = useState<string>("minutes");

  const paused = Boolean(worker?.pause?.paused);
  const runningTask = worker?.running_task;

  const handleCustomPause = () => {
    const seconds = Math.round((customValue || 0) * (UNIT_SECONDS[customUnit] || 1));
    if (seconds <= 0) {
      message.warning("请输入有效的暂停时长");
      return;
    }
    onPause(seconds, `${customValue}${UNIT_LABELS[customUnit] ?? ""}`);
  };

  return (
    <Card
      title={
        <Space>
          <span>队列控制</span>
          <Badge
            status={paused ? "warning" : worker?.state === "running" ? "processing" : "default"}
            text={
              paused
                ? "已暂停"
                : worker?.state === "running"
                  ? "执行中"
                  : worker?.state === "paused"
                    ? "等待工作时间段"
                    : "空闲"
            }
          />
        </Space>
      }
      className="h-full"
    >
      <Alert
        type={paused ? "warning" : "info"}
        showIcon
        message={worker?.pause?.message || "正在读取队列状态…"}
        description={
          paused
            ? worker?.pause?.until
              ? `${worker.pause.reason === "schedule" ? "下一工作时间段" : "恢复时间"}：${dayjs(
                  worker.pause.until
                ).format("MM-DD HH:mm:ss")}（剩余 ${formatDuration(worker.pause.seconds_left)}）`
              : undefined
            : runningTask
              ? `正在执行：${runningTask.title}`
              : "当前没有执行中的任务"
        }
        className="mb-4"
      />
      <Space wrap>
        <Button
          icon={<PauseCircleOutlined />}
          loading={actionKey === "pause"}
          disabled={actionKey === "pause"}
          onClick={() => onPause(600, "10 分钟")}
        >
          暂停 10 分钟
        </Button>
        <Button
          icon={<PauseCircleOutlined />}
          loading={actionKey === "pause"}
          disabled={actionKey === "pause"}
          onClick={() => onPause(1800, "30 分钟")}
        >
          暂停 30 分钟
        </Button>
        <Button
          icon={<PauseCircleOutlined />}
          loading={actionKey === "pause"}
          disabled={actionKey === "pause"}
          onClick={() => onPause(3600, "1 小时")}
        >
          暂停 1 小时
        </Button>
        <Button
          type="primary"
          icon={<PlayCircleOutlined />}
          loading={actionKey === "resume"}
          onClick={onResume}
        >
          立即恢复
        </Button>
      </Space>
      <div className="mt-4 flex items-end gap-2 flex-wrap">
        <div>
          <div className="text-xs text-gray-500 mb-1">自定义暂停</div>
          <Space.Compact>
            <InputNumber
              min={1}
              value={customValue}
              onChange={(value) => setCustomValue(value ?? 1)}
              style={{ width: 120 }}
            />
            <Select
              value={customUnit}
              onChange={setCustomUnit}
              options={Object.entries(UNIT_LABELS).map(([value, label]) => ({ value, label }))}
              style={{ width: 90 }}
            />
          </Space.Compact>
        </div>
        <Button
          icon={<ClockCircleOutlined />}
          loading={actionKey === "pause"}
          onClick={handleCustomPause}
        >
          暂停
        </Button>
      </div>
    </Card>
  );
}
