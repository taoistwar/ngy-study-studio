import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Descriptions,
  Divider,
  Drawer,
  Empty,
  Progress,
  Space,
  Spin,
  Tag,
  Typography,
  message,
} from "antd";
import { CopyOutlined } from "@ant-design/icons";
import dayjs from "dayjs";
import { fileApi, offlineTaskApi, type OfflineTask } from "@/services/api";
import {
  STATUS_META,
  TYPE_OPTIONS,
  describeError,
  formatDetailValue,
  isTraceField,
  payloadLabel,
} from "./taskMeta";

const { Text, Paragraph } = Typography;

interface TaskDetailDrawerProps {
  /** 列表里的任务摘要，作为详情加载完成前的展示数据 */
  task: OfflineTask | null;
  open: boolean;
  onClose: () => void;
}

function formatTime(value?: string | null): string {
  return value ? dayjs(value).format("YYYY-MM-DD HH:mm:ss") : "—";
}

interface TaskMessageLogEntry {
  at: string;
  message: string;
  /** 所属处理阶段（recognize / translate / dub），用于分组 */
  stage?: string;
  stage_label?: string;
}

/** 执行记录来自任务 state.message_log，只在详情接口返回。 */
function readMessageLog(state?: { [key: string]: unknown }): TaskMessageLogEntry[] {
  const raw = state?.message_log;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is TaskMessageLogEntry =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as TaskMessageLogEntry).message === "string"
  );
}

interface StageGroup {
  key: string;
  label: string;
  entries: TaskMessageLogEntry[];
}

/** 按处理阶段分组（语音识别 / 字幕翻译 / 语音生成），保持发生顺序。 */
function groupByStage(entries: TaskMessageLogEntry[]): StageGroup[] {
  const groups: StageGroup[] = [];
  entries.forEach((entry) => {
    const key = entry.stage || "";
    let group = groups.find((item) => item.key === key);
    if (!group) {
      group = { key, label: entry.stage_label || "任务状态", entries: [] };
      groups.push(group);
    }
    group.entries.push(entry);
  });
  return groups;
}

/** 两个时间点之间的耗时，用于展示排队等待与执行耗时。 */
function formatSpan(from?: string | null, to?: string | null): string {
  if (!from || !to) return "—";
  const seconds = dayjs(to).diff(dayjs(from), "second");
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return `${seconds} 秒`;
  const hours = Math.floor(minutes / 60);
  if (hours < 1) return `${minutes} 分 ${seconds % 60} 秒`;
  return `${hours} 小时 ${minutes % 60} 分`;
}

/**
 * 离线任务详情：错误全文、任务参数、时间线与执行结果。
 *
 * 列表接口只返回摘要（不含 payload/result），所以打开时再取一次详情；
 * 状态与进度始终用列表的最新值，避免抽屉里看到过期快照。
 */
export default function TaskDetailDrawer({ task, open, onClose }: TaskDetailDrawerProps) {
  const [detail, setDetail] = useState<OfflineTask | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");

  const taskId = task?.id;
  // 任务跑完时重新拉一次，确保 result 与最终错误是最新的
  const taskStatus = task?.status;

  useEffect(() => {
    if (!open || !taskId) return;
    let alive = true;
    setLoading(true);
    setLoadError("");
    offlineTaskApi
      .get(taskId)
      .then((data) => {
        if (alive) setDetail(data);
      })
      .catch((error) => {
        if (alive) setLoadError((error as Error).message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, taskId, taskStatus]);

  // 关闭后丢掉旧详情，避免下次打开先闪上一条任务的数据
  useEffect(() => {
    if (!open) setDetail(null);
  }, [open]);

  const view: OfflineTask | null = task
    ? {
        ...task,
        payload: detail?.id === task.id ? detail.payload : undefined,
        result: detail?.id === task.id ? detail.result : undefined,
      }
    : null;

  const copyError = async () => {
    if (!view?.error) return;
    try {
      await navigator.clipboard.writeText(view.error);
      message.success("错误信息已复制");
    } catch {
      message.error("复制失败，请手动选择文本复制");
    }
  };

  const errorHint = describeError(view?.error);
  const statusMeta = view ? STATUS_META[view.status] ?? { label: view.status, color: "default" } : null;
  const typeLabel = view
    ? view.type_label || TYPE_OPTIONS.find((item) => item.value === view.type)?.label || view.type
    : "";

  const messageLog =
    detail && task && detail.id === task.id ? readMessageLog(detail.state) : [];
  const stageGroups = groupByStage(messageLog);
  const payloadEntries = Object.entries(view?.payload ?? {}).filter(([key]) => !isTraceField(key));
  const rawResultErrors = view?.result?.errors;
  const resultErrors = Array.isArray(rawResultErrors)
    ? rawResultErrors.map((item) => String(item))
    : [];
  const resultEntries = Object.entries(view?.result ?? {}).filter(([key]) => key !== "errors");
  const hasResult = resultEntries.length > 0 || resultErrors.length > 0;
  // 合成片段等任务的结果里带音频文件信息，有 id 就能通过 /media 接口播放
  const resultFileType = view?.result?.file_type;
  const resultFileId = view?.result?.id;
  const audioResultUrl =
    resultFileType === "audio" && typeof resultFileId === "string"
      ? fileApi.getStreamUrl(resultFileId)
      : null;
  const stateEntries = Object.entries(view?.state ?? {}).filter(([key]) => key !== "message_log");

  return (
    <Drawer
      title="任务详情"
      open={open}
      onClose={onClose}
      width={620}
      extra={loading ? <Spin size="small" /> : undefined}
    >
      {!view ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="请选择要查看的任务" />
      ) : (
        <>
          <div className="mb-3">
            <div className="font-medium break-all">{view.title}</div>
            <Space size={6} className="mt-2" wrap>
              {statusMeta && <Tag color={statusMeta.color}>{statusMeta.label}</Tag>}
              <Tag>{typeLabel}</Tag>
            </Space>
          </div>

          <div className="mb-3 rounded bg-gray-50 px-3 py-2">
            <div className="text-xs text-gray-500 mb-1">当前进度</div>
            <div className="text-sm break-all">{view.message || "—"}</div>
          </div>

          {loadError && (
            <Alert
              type="warning"
              showIcon
              className="mb-3"
              message="任务详情加载失败"
              description={loadError}
            />
          )}

          {view.error && (
            <Alert
              type="error"
              showIcon
              className="mb-3"
              message="失败原因"
              description={
                <div className="space-y-2">
                  <Paragraph className="!mb-0 whitespace-pre-wrap break-all text-xs">
                    {view.error}
                  </Paragraph>
                  {errorHint && (
                    <Text type="secondary" className="text-xs">
                      {errorHint}
                    </Text>
                  )}
                  <div>
                    <Button size="small" icon={<CopyOutlined />} onClick={copyError}>
                      复制错误信息
                    </Button>
                  </div>
                </div>
              }
            />
          )}

          {messageLog.length > 0 && (
            <>
              <div className="mb-1 flex items-center justify-between">
                <span className="font-medium">执行记录</span>
                <Text type="secondary" className="text-xs">
                  共 {messageLog.length} 条
                </Text>
              </div>
              <div className="mb-3 max-h-72 overflow-auto rounded border border-gray-100 px-2 py-1">
                {stageGroups.map((group) => (
                  <div key={group.key || "other"} className="py-1">
                    <div className="text-xs font-medium text-gray-600 mb-1">
                      {group.label}
                      <Text type="secondary" className="text-xs ml-2">
                        {group.entries.length} 条
                      </Text>
                    </div>
                    {group.entries.map((entry, index) => (
                      <div key={`${entry.at}-${index}`} className="flex gap-2 py-0.5 pl-2 text-xs">
                        <Text type="secondary" className="shrink-0 tabular-nums">
                          {dayjs(entry.at).format("HH:mm:ss")}
                        </Text>
                        <span className="break-all">{entry.message}</span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </>
          )}

          <Descriptions
            size="small"
            column={1}
            bordered
            items={[
              {
                key: "id",
                label: "任务 ID",
                children: <Text copyable>{view.id}</Text>,
              },
              {
                key: "progress",
                label: "进度",
                children: (
                  <Space>
                    <Progress
                      percent={Math.round(view.progress || 0)}
                      size="small"
                      status={view.status === "failed" ? "exception" : undefined}
                      className="!mb-0"
                      style={{ width: 160 }}
                    />
                    <Text type="secondary" className="text-xs">
                      {view.total > 0
                        ? `${view.done}/${view.total}`
                        : `${Math.round(view.progress || 0)}%`}
                    </Text>
                  </Space>
                ),
              },
              { key: "priority", label: "优先级", children: view.priority },
              { key: "created", label: "创建时间", children: formatTime(view.created_at) },
              {
                key: "started",
                label: "开始时间",
                children: (
                  <span>
                    {formatTime(view.started_at)}
                    <Text type="secondary" className="text-xs ml-2">
                      排队 {formatSpan(view.created_at, view.started_at)}
                    </Text>
                  </span>
                ),
              },
              {
                key: "finished",
                label: "结束时间",
                children: (
                  <span>
                    {formatTime(view.finished_at)}
                    <Text type="secondary" className="text-xs ml-2">
                      执行 {formatSpan(view.started_at, view.finished_at)}
                    </Text>
                  </span>
                ),
              },
              { key: "updated", label: "最后更新", children: formatTime(view.updated_at) },
            ]}
          />

          <Divider className="!my-3" />
          <div className="font-medium mb-2">任务参数</div>
          {payloadEntries.length === 0 ? (
            <Text type="secondary" className="text-xs">
              无
            </Text>
          ) : (
            <Descriptions
              size="small"
              column={1}
              bordered
              items={payloadEntries.map(([key, value]) => ({
                key,
                label: payloadLabel(key),
                children: (
                  <span className="whitespace-pre-wrap break-all text-xs">
                    {formatDetailValue(value)}
                  </span>
                ),
              }))}
            />
          )}

          <Divider className="!my-3" />
          <div className="font-medium mb-2">执行结果</div>
          {!hasResult ? (
            <Text type="secondary" className="text-xs">
              暂无执行结果
            </Text>
          ) : (
            <>
              {resultErrors.length > 0 && (
                <Alert
                  type="warning"
                  showIcon
                  className="mb-2"
                  message={`${resultErrors.length} 个媒体处理失败`}
                  description={
                    <ul className="!mb-0 pl-4 space-y-1">
                      {resultErrors.map((item, index) => (
                        <li key={index} className="break-all text-xs">
                          {item}
                        </li>
                      ))}
                    </ul>
                  }
                />
              )}
              {audioResultUrl && (
                <audio controls src={audioResultUrl} preload="none" className="w-full mb-2" />
              )}
              {resultEntries.length > 0 && (
                <Descriptions
                  size="small"
                  column={1}
                  bordered
                  items={resultEntries.map(([key, value]) => ({
                    key,
                    label: payloadLabel(key),
                    children:
                      Array.isArray(value) && value.length > 0 ? (
                        <div className="space-y-1">
                          {value.map((item, index) => (
                            <div key={index} className="text-xs break-all">
                              {typeof item === "string" ? item : formatDetailValue(item)}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <span className="whitespace-pre-wrap break-all text-xs">
                          {formatDetailValue(value)}
                        </span>
                      ),
                  }))}
                />
              )}
            </>
          )}

          {stateEntries.length > 0 && (
            <>
              <Divider className="!my-3" />
              <div className="font-medium mb-2">附加信息</div>
              <pre className="whitespace-pre-wrap break-all bg-gray-50 p-2 rounded text-xs">
                {JSON.stringify(view.state, null, 2)}
              </pre>
            </>
          )}
        </>
      )}
    </Drawer>
  );
}
