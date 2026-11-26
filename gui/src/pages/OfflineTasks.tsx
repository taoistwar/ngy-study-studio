import { useCallback, useEffect, useState, type Key } from "react";
import { useNavigate } from "react-router-dom";
import {
  Button,
  Card,
  Col,
  Input,
  Popconfirm,
  Progress,
  Row,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from "antd";
import {
  DeleteOutlined,
  ProfileOutlined,
  ReloadOutlined,
  StopOutlined,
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
import PriorityEditor from "@/components/offline-task/PriorityEditor";
import QueueControlCard from "@/components/offline-task/QueueControlCard";
import TaskDetailDrawer from "@/components/offline-task/TaskDetailDrawer";
import WorkPeriodCard from "@/components/offline-task/WorkPeriodCard";
import { STATUS_META, TYPE_OPTIONS } from "@/components/offline-task/taskMeta";

const { Title, Paragraph } = Typography;

export default function OfflineTasks() {
  const navigate = useNavigate();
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
  const [actionKey, setActionKey] = useState<string | null>(null);
  const [detailTask, setDetailTask] = useState<OfflineTask | null>(null);
  const [selectedRowKeys, setSelectedRowKeys] = useState<Key[]>([]);
  const [batchRunning, setBatchRunning] = useState(false);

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

  const handleSavePeriods = async (periods: OfflineTaskWorkPeriod[]) => {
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

  // 批量取消的统一入口：勾选的任务传 ids，未勾选时按当前筛选条件交给后端
  const runBatchCancel = async (params: {
    ids?: string[];
    status?: string | string[];
    type?: string;
    search?: string;
    all?: boolean;
  }) => {
    setBatchRunning(true);
    try {
      const result = await offlineTaskApi.cancelBatch(params);
      const parts: string[] = [];
      if (result.canceled) parts.push(`已取消 ${result.canceled} 个排队任务`);
      if (result.requested) parts.push(`${result.requested} 个执行中任务已提交取消请求`);
      if (parts.length) {
        message.success(parts.join("，"));
      } else {
        message.info("没有可取消的任务");
      }
      setSelectedRowKeys([]);
      await Promise.all([refreshTasks(true), refreshWorker()]);
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setBatchRunning(false);
    }
  };

  // 批量删除只对已结束的任务生效，排队中/执行中的会被后端跳过
  const runBatchDelete = async (params: {
    ids?: string[];
    status?: string | string[];
    type?: string;
    search?: string;
    all?: boolean;
  }) => {
    setBatchRunning(true);
    try {
      const result = await offlineTaskApi.deleteBatch(params);
      if (result.deleted) {
        message.success(`已删除 ${result.deleted} 条任务记录`);
      } else {
        message.info("没有可删除的任务：只有已完成、失败或已取消的任务能删除");
      }
      setSelectedRowKeys([]);
      await Promise.all([refreshTasks(true), refreshWorker()]);
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setBatchRunning(false);
    }
  };

  const hasFilter = Boolean(statusFilters.length || typeFilter || search);
  const batchFilterParams = () => ({
    status: statusFilters.length ? statusFilters : undefined,
    type: typeFilter,
    search: search || undefined,
    all: !hasFilter,
  });
  const selectedIds = selectedRowKeys.map((key) => String(key));

  const handleBatchCancelSelected = () => runBatchCancel({ ids: selectedIds });
  const handleBatchCancelFiltered = () => runBatchCancel(batchFilterParams());
  const handleBatchDeleteSelected = () => runBatchDelete({ ids: selectedIds });
  const handleBatchDeleteFiltered = () => runBatchDelete(batchFilterParams());

  // 勾选框状态决定两个批量按钮是否出现：排队中能取消，已结束能删除
  const selectedTasks = tasks.filter((task) => selectedRowKeys.includes(task.id));
  const selectedCancelable = selectedTasks.filter(
    (task) => task.status === "pending" || task.status === "processing"
  ).length;
  const selectedDeletable = selectedTasks.filter(
    (task) => task.status === "completed" || task.status === "failed" || task.status === "canceled"
  ).length;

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
      render: (value: string, record) => {
        // 失败时直接把错误摘要顶到列表上，不用展开才看得到原因；
        // 摘要先截断，避免无空格的长 URL 把整张表撑变形
        const failedWithError = record.status === "failed" && Boolean(record.error);
        const subtitle = (failedWithError ? record.error : record.message) ?? "";
        const shortSubtitle = subtitle.length > 120 ? `${subtitle.slice(0, 120)}…` : subtitle;
        return (
          <div className="min-w-0">
            <div className="truncate font-medium" title={value}>
              {value}
            </div>
            <div
              className={`text-xs truncate ${failedWithError ? "text-red-500" : "text-gray-500"}`}
              title={subtitle}
            >
              {shortSubtitle}
            </div>
          </div>
        );
      },
    },
    {
      title: "进度",
      dataIndex: "progress",
      width: 150,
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
        <span className="text-xs text-gray-500">{dayjs(value).format("MM-DD HH:mm:ss")}</span>
      ),
    },
    {
      title: "操作",
      key: "actions",
      width: 220,
      render: (_value, record) => {
        const busy = actionKey?.endsWith(record.id) || actionKey === record.id;
        return (
          <Space size={4} wrap>
            <Button
              size="small"
              type="link"
              icon={<ProfileOutlined />}
              className="!px-0"
              onClick={() =>
                // 课节转换有逐句过程可编辑，进独立详情页；其他任务用抽屉看摘要
                record.type === "lesson_convert"
                  ? navigate(`/offline-tasks/${record.id}`)
                  : setDetailTask(record)
              }
            >
              详情
            </Button>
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

  // 抽屉跟着轮询结果走；任务被分页挤掉时退回打开时的快照
  const detailView = detailTask
    ? tasks.find((item) => item.id === detailTask.id) ?? detailTask
    : null;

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
          <QueueControlCard
            worker={worker}
            actionKey={actionKey}
            onPause={handlePause}
            onResume={handleResume}
          />
        </Col>
        <Col xs={24} lg={12}>
          <WorkPeriodCard
            periods={settings?.work_periods ?? []}
            saving={actionKey === "periods"}
            onSave={handleSavePeriods}
          />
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
              setSelectedRowKeys([]);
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
              setSelectedRowKeys([]);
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
              setSelectedRowKeys([]);
              setPage(1);
            }}
            options={TYPE_OPTIONS}
          />
          <span className="text-gray-500 text-sm self-center">共 {total} 条</span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {selectedCancelable > 0 && (
              <Popconfirm
                title={`取消选中的 ${selectedCancelable} 个任务？`}
                description="排队中的立即取消，执行中的会在当前步骤结束后停止。"
                onConfirm={handleBatchCancelSelected}
              >
                <Button danger icon={<StopOutlined />} loading={batchRunning}>
                  批量取消（{selectedCancelable}）
                </Button>
              </Popconfirm>
            )}
            {selectedDeletable > 0 && (
              <Popconfirm
                title={`删除选中的 ${selectedDeletable} 条任务记录？`}
                description="删除后不可恢复，逐句工程与配音片段缓存会一并清理。"
                onConfirm={handleBatchDeleteSelected}
              >
                <Button danger icon={<DeleteOutlined />} loading={batchRunning}>
                  批量删除（{selectedDeletable}）
                </Button>
              </Popconfirm>
            )}
            <Popconfirm
              title={hasFilter ? "取消当前筛选下的全部任务？" : "取消全部排队中和执行中的任务？"}
              description="排队中的立即取消，执行中的会在当前步骤结束后停止。"
              onConfirm={handleBatchCancelFiltered}
            >
              <Button danger type="link" disabled={batchRunning} className="!px-0">
                {hasFilter ? "取消筛选结果" : "取消全部任务"}
              </Button>
            </Popconfirm>
            <Popconfirm
              title={
                hasFilter ? "删除当前筛选下已结束的任务记录？" : "删除全部已完成/失败/已取消的任务？"
              }
              description="删除后不可恢复；排队中与执行中的任务不受影响。"
              onConfirm={handleBatchDeleteFiltered}
            >
              <Button danger type="link" disabled={batchRunning} className="!px-0">
                {hasFilter ? "删除筛选结果" : "清理已结束任务"}
              </Button>
            </Popconfirm>
          </div>
        </div>

        <Table<OfflineTask>
          rowKey="id"
          rowSelection={{
            selectedRowKeys,
            onChange: (keys) => setSelectedRowKeys(keys),
          }}
          columns={columns}
          dataSource={tasks}
          loading={loading}
          tableLayout="fixed"
          scroll={{ x: 1080 }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            pageSizeOptions: [10, 20, 50, 100],
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPage);
              setPageSize(nextPageSize);
              // 勾选只在本页内生效，翻页后清空，避免按钮数字和列表对不上
              setSelectedRowKeys([]);
            },
            showTotal: (value) => `共 ${value} 条`,
          }}
        />
      </Card>

      <TaskDetailDrawer
        task={detailView}
        open={Boolean(detailView)}
        onClose={() => setDetailTask(null)}
      />
    </div>
  );
}
