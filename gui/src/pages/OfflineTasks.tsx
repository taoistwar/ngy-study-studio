import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Badge,
  Button,
  Card,
  Col,
  Empty,
  Input,
  InputNumber,
  Popconfirm,
  Progress,
  Row,
  Select,
  Space,
  Table,
  Tag,
  TimePicker,
  Typography,
  message,
} from "antd";
import {
  ClockCircleOutlined,
  DeleteOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  UndoOutlined,
} from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import dayjs from "dayjs";
import {
  offlineTaskApi,
  type OfflineTask,
  type OfflineTaskSettings,
  type OfflineTaskStatus,
  type OfflineTaskWorkerStatus,
  type OfflineTaskWorkPeriod,
} from "@/services/api";

const { Title, Paragraph, Text } = Typography;

const STATUS_META: Record<OfflineTaskStatus, { label: string; color: string }> = {
  pending: { label: "排队中", color: "default" },
  processing: { label: "执行中", color: "processing" },
  completed: { label: "已完成", color: "success" },
  failed: { label: "失败", color: "error" },
  canceled: { label: "已取消", color: "warning" },
};

const TYPE_OPTIONS = [
  { value: "asr_offline", label: "离线识别" },
  { value: "asr_realtime", label: "录音识别" },
  { value: "tts_generate", label: "离线合成" },
  { value: "tts_synthesis_segment", label: "合成片段" },
  { value: "tts_preview", label: "音色预览生成" },
  { value: "lesson_subtitle", label: "课节字幕生成" },
  { value: "lesson_convert", label: "课节语言转换" },
  { value: "interpret", label: "逐句解读" },
  { value: "interpret_qa", label: "解读问答" },
];

const UNIT_SECONDS: Record<string, number> = {
  seconds: 1,
  minutes: 60,
  hours: 3600,
  days: 86400,
};

function formatDuration(seconds?: number | null): string {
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

function PriorityEditor({
  task,
  onSave,
}: {
  task: OfflineTask;
  onSave: (taskId: string, priority: number) => Promise<void>;
}) {
  const [value, setValue] = useState(task.priority);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setValue(task.priority);
  }, [task.priority]);

  const save = async () => {
    if (value === task.priority || saving) return;
    setSaving(true);
    try {
      await onSave(task.id, value);
    } finally {
      setSaving(false);
    }
  };

  return (
    <InputNumber
      size="small"
      min={-100}
      max={100}
      value={value}
      disabled={task.status !== "pending"}
      onChange={(next) => setValue(next ?? 0)}
      onBlur={save}
      onPressEnter={save}
      style={{ width: 76 }}
    />
  );
}

export default function OfflineTasks() {
  const [tasks, setTasks] = useState<OfflineTask[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [statusFilters, setStatusFilters] = useState<string[]>([]);
  const [typeFilter, setTypeFilter] = useState<string | undefined>();
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);

  const [settings, setSettings] = useState<OfflineTaskSettings | null>(null);
  const [worker, setWorker] = useState<OfflineTaskWorkerStatus | null>(null);
  const [periods, setPeriods] = useState<OfflineTaskWorkPeriod[]>([]);
  const [customValue, setCustomValue] = useState<number>(30);
  const [customUnit, setCustomUnit] = useState<string>("minutes");
  const [actionKey, setActionKey] = useState<string | null>(null);

  const refreshTasks = useCallback(
    async (silent: boolean = false) => {
      if (!silent) setLoading(true);
      try {
        const response = await offlineTaskApi.list({
          page,
          page_size: pageSize,
          status: statusFilters,
          type: typeFilter,
          search: search || undefined,
        });
        setTasks(response.items);
        setTotal(response.total);
      } catch (error) {
        if (!silent) message.error((error as Error).message);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [page, pageSize, statusFilters, typeFilter, search]
  );

  const refreshWorker = useCallback(async () => {
    try {
      setWorker(await offlineTaskApi.getWorker());
    } catch {
      // ignore polling errors
    }
  }, []);

  useEffect(() => {
    offlineTaskApi
      .getSettings()
      .then((response) => {
        setSettings(response.settings);
        setPeriods(response.settings.work_periods);
        setWorker(response.worker);
      })
      .catch((error) => message.error((error as Error).message));
  }, []);

  useEffect(() => {
    refreshTasks();
  }, [refreshTasks]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      refreshTasks(true);
      refreshWorker();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [refreshTasks, refreshWorker]);

  const applySettingsResponse = (response: {
    settings: OfflineTaskSettings;
    worker: OfflineTaskWorkerStatus;
  }) => {
    setSettings(response.settings);
    setPeriods(response.settings.work_periods);
    setWorker(response.worker);
  };

  const handlePause = async (seconds: number, label: string) => {
    setActionKey("pause");
    try {
      const response = await offlineTaskApi.pause(seconds, `手动暂停 ${label}`);
      applySettingsResponse(response);
      message.success(`已暂停 ${label}，当前任务结束后生效`);
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setActionKey(null);
    }
  };

  const handleCustomPause = () => {
    const seconds = Math.round((customValue || 0) * (UNIT_SECONDS[customUnit] || 1));
    if (seconds <= 0) {
      message.warning("请输入有效的暂停时长");
      return;
    }
    const unitLabel = { seconds: "秒", minutes: "分钟", hours: "小时", days: "天" }[customUnit];
    handlePause(seconds, `${customValue}${unitLabel}`);
  };

  const handleResume = async () => {
    setActionKey("resume");
    try {
      const response = await offlineTaskApi.resume();
      applySettingsResponse(response);
      message.success("已恢复离线任务");
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setActionKey(null);
    }
  };

  const handleSavePeriods = async () => {
    setActionKey("periods");
    try {
      const response = await offlineTaskApi.updateSettings(periods);
      applySettingsResponse(response);
      message.success(periods.length ? "工作时间段已保存" : "已取消时间段限制，全天运行");
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setActionKey(null);
    }
  };

  const handleTaskAction = async (
    key: string,
    action: () => Promise<unknown>,
    successMessage: string
  ) => {
    setActionKey(key);
    try {
      await action();
      message.success(successMessage);
      await Promise.all([refreshTasks(true), refreshWorker()]);
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setActionKey(null);
    }
  };

  const updatePeriod = (index: number, field: keyof OfflineTaskWorkPeriod, value: string) => {
    setPeriods((prev) =>
      prev.map((period, idx) => (idx === index ? { ...period, [field]: value } : period))
    );
  };

  const columns: ColumnsType<OfflineTask> = [
    {
      title: "状态",
      dataIndex: "status",
      width: 104,
      render: (value: OfflineTaskStatus) => {
        const meta = STATUS_META[value] ?? { label: value, color: "default" };
        return <Tag color={meta.color}>{meta.label}</Tag>;
      },
    },
    {
      title: "类型",
      dataIndex: "type_label",
      width: 120,
      render: (value: string, record) =>
        value || TYPE_OPTIONS.find((item) => item.value === record.type)?.label || record.type,
    },
    {
      title: "任务",
      dataIndex: "title",
      render: (value: string, record) => (
        <div className="min-w-0">
          <div className="truncate font-medium" title={value}>
            {value}
          </div>
          <div className="text-xs text-gray-500 truncate" title={record.message}>
            {record.message}
          </div>
        </div>
      ),
    },
    {
      title: "进度",
      dataIndex: "progress",
      width: 180,
      render: (value: number, record) => (
        <div>
          <Progress
            percent={Math.round(value || 0)}
            size="small"
            status={record.status === "failed" ? "exception" : undefined}
            showInfo={false}
          />
          <div className="text-xs text-gray-500">
            {record.total > 0 ? `${record.done}/${record.total}` : `${Math.round(value || 0)}%`}
          </div>
        </div>
      ),
    },
    {
      title: "优先级",
      dataIndex: "priority",
      width: 100,
      render: (_value: number, record) => (
        <PriorityEditor
          task={record}
          onSave={(taskId, priority) =>
            handleTaskAction(
              `priority-${taskId}`,
              () => offlineTaskApi.updatePriority(taskId, priority),
              "优先级已更新"
            )
          }
        />
      ),
    },
    {
      title: "创建时间",
      dataIndex: "created_at",
      width: 150,
      render: (value: string) => (
        <span className="text-xs text-gray-500">
          {dayjs(value).format("MM-DD HH:mm:ss")}
        </span>
      ),
    },
    {
      title: "操作",
      key: "actions",
      width: 210,
      render: (_value, record) => {
        const busy = actionKey?.endsWith(record.id) || actionKey === record.id;
        return (
          <Space size={4} wrap>
            {(record.status === "pending" || record.status === "processing") && (
              <Popconfirm
                title={record.status === "processing" ? "取消执行中的任务？" : "取消排队任务？"}
                onConfirm={() =>
                  handleTaskAction(
                    `cancel-${record.id}`,
                    () => offlineTaskApi.cancel(record.id),
                    "已提交取消请求"
                  )
                }
              >
                <Button size="small" danger disabled={busy}>
                  取消
                </Button>
              </Popconfirm>
            )}
            {(record.status === "failed" || record.status === "canceled") && (
              <Button
                size="small"
                icon={<UndoOutlined />}
                disabled={busy}
                onClick={() =>
                  handleTaskAction(
                    `retry-${record.id}`,
                    () => offlineTaskApi.retry(record.id),
                    "已重新加入队列"
                  )
                }
              >
                重试
              </Button>
            )}
            {(record.status === "completed" ||
              record.status === "failed" ||
              record.status === "canceled") && (
              <Popconfirm
                title="删除这条任务记录？"
                onConfirm={() =>
                  handleTaskAction(
                    `delete-${record.id}`,
                    () => offlineTaskApi.delete(record.id),
                    "任务已删除"
                  )
                }
              >
                <Button size="small" danger type="text" icon={<DeleteOutlined />} disabled={busy}>
                  删除
                </Button>
              </Popconfirm>
            )}
          </Space>
        );
      },
    },
  ];

  const paused = Boolean(worker?.pause?.paused);
  const runningTask = worker?.running_task;

  return (
    <div className="max-w-7xl mx-auto">
      <div className="flex items-start justify-between gap-4 mb-4">
        <div>
          <Title level={3} className="!mb-1">
            离线任务
          </Title>
          <Paragraph className="text-gray-500 !mb-0">
            识别、合成、预览生成与课节字幕共用同一个队列，按优先级串行执行。
          </Paragraph>
        </div>
        <Button
          icon={<ReloadOutlined />}
          onClick={() => {
            refreshTasks();
            refreshWorker();
          }}
        >
          刷新
        </Button>
      </div>

      <Row gutter={16} className="mb-4">
        <Col xs={24} lg={12}>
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
                onClick={() => handlePause(600, "10 分钟")}
              >
                暂停 10 分钟
              </Button>
              <Button
                icon={<PauseCircleOutlined />}
                loading={actionKey === "pause"}
                disabled={actionKey === "pause"}
                onClick={() => handlePause(1800, "30 分钟")}
              >
                暂停 30 分钟
              </Button>
              <Button
                icon={<PauseCircleOutlined />}
                loading={actionKey === "pause"}
                disabled={actionKey === "pause"}
                onClick={() => handlePause(3600, "1 小时")}
              >
                暂停 1 小时
              </Button>
              <Button
                type="primary"
                icon={<PlayCircleOutlined />}
                loading={actionKey === "resume"}
                onClick={handleResume}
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
                    options={[
                      { value: "seconds", label: "秒" },
                      { value: "minutes", label: "分钟" },
                      { value: "hours", label: "小时" },
                      { value: "days", label: "天" },
                    ]}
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
        </Col>
        <Col xs={24} lg={12}>
          <Card
            title="工作时间段"
            extra={
              <Button
                size="small"
                type="primary"
                loading={actionKey === "periods"}
                onClick={handleSavePeriods}
              >
                保存
              </Button>
            }
            className="h-full"
          >
            <Paragraph className="text-gray-500 !mb-3">
              仅在这些时间段内领取新任务；不添加时间段表示全天运行（仍受手动暂停约束）。
            </Paragraph>
            {periods.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="未限制时间，全天运行"
                className="!my-4"
              />
            ) : (
              <Space direction="vertical" className="w-full">
                {periods.map((period, index) => (
                  <Space key={index} wrap>
                    <TimePicker
                      value={dayjs(`2000-01-01T${period.start}:00`)}
                      format="HH:mm"
                      allowClear={false}
                      minuteStep={5}
                      onChange={(value) => value && updatePeriod(index, "start", value.format("HH:mm"))}
                    />
                    <Text type="secondary">至</Text>
                    <TimePicker
                      value={dayjs(`2000-01-01T${period.end}:00`)}
                      format="HH:mm"
                      allowClear={false}
                      minuteStep={5}
                      onChange={(value) => value && updatePeriod(index, "end", value.format("HH:mm"))}
                    />
                    <Button
                      danger
                      type="text"
                      icon={<DeleteOutlined />}
                      onClick={() => setPeriods((prev) => prev.filter((_, idx) => idx !== index))}
                    />
                  </Space>
                ))}
              </Space>
            )}
            <Button
              className="mt-3"
              type="dashed"
              icon={<PlusOutlined />}
              onClick={() => setPeriods((prev) => [...prev, { start: "09:00", end: "18:00" }])}
            >
              添加时间段
            </Button>
            {settings?.pause_reason && paused && (
              <div className="mt-3 text-xs text-gray-500">暂停原因：{settings.pause_reason}</div>
            )}
          </Card>
        </Col>
      </Row>

      <Card>
        <div className="flex flex-wrap gap-3 mb-4">
          <Input.Search
            allowClear
            placeholder="搜索任务标题"
            style={{ width: 260 }}
            onSearch={(value) => {
              setSearch(value.trim());
              setPage(1);
            }}
          />
          <Select
            mode="multiple"
            allowClear
            placeholder="全部状态"
            style={{ width: 220 }}
            maxTagCount="responsive"
            value={statusFilters}
            onChange={(value: string[]) => {
              setStatusFilters(value);
              setPage(1);
            }}
            options={Object.entries(STATUS_META).map(([value, meta]) => ({
              value,
              label: meta.label,
            }))}
          />
          <Select
            allowClear
            placeholder="全部类型"
            style={{ width: 160 }}
            value={typeFilter}
            onChange={(value) => {
              setTypeFilter(value);
              setPage(1);
            }}
            options={TYPE_OPTIONS}
          />
          <span className="text-gray-500 text-sm self-center">共 {total} 条</span>
        </div>

        <Table<OfflineTask>
          rowKey="id"
          columns={columns}
          dataSource={tasks}
          loading={loading}
          scroll={{ x: 1000 }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            pageSizeOptions: [10, 20, 50, 100],
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPage);
              setPageSize(nextPageSize);
            },
            showTotal: (value) => `共 ${value} 条`,
          }}
          expandable={{
            expandedRowRender: (record) => (
              <div className="text-xs space-y-1">
                <div>
                  <Text strong>任务 ID：</Text>
                  <Text copyable>{record.id}</Text>
                </div>
                {record.error && (
                  <div>
                    <Text strong>错误：</Text>
                    <Text type="danger">{record.error}</Text>
                  </div>
                )}
                {record.state && Object.keys(record.state).length > 0 && (
                  <div>
                    <Text strong>附加信息：</Text>
                    <pre className="whitespace-pre-wrap break-all bg-gray-50 p-2 rounded mt-1">
                      {JSON.stringify(record.state, null, 2)}
                    </pre>
                  </div>
                )}
              </div>
            ),
          }}
        />
      </Card>
    </div>
  );
}
