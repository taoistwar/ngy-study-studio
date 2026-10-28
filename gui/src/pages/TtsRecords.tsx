import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Button,
  Card,
  Input,
  Popconfirm,
  Progress,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from "antd";
import {
  DeleteOutlined,
  PlusOutlined,
  ReloadOutlined,
  StopOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import {
  ttsRecordApi,
  type TtsRecordStatus,
  type TtsSynthesisRecord,
} from "@/services/api";
import {
  ACTIVE_RECORD_STATUSES,
  RECORD_STATUS_META,
} from "@/components/tts/recordMeta";

const { Title, Paragraph, Text } = Typography;

const STATUS_OPTIONS = (Object.keys(RECORD_STATUS_META) as TtsRecordStatus[]).map((value) => ({
  value,
  label: RECORD_STATUS_META[value].label,
}));

// 有未完成片段的记录才给「重试」（重新提交剩余片段）
const RETRYABLE_STATUSES: TtsRecordStatus[] = ["partial", "failed", "canceled"];

export default function TtsRecords() {
  const navigate = useNavigate();
  const [records, setRecords] = useState<TtsSynthesisRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [statusFilter, setStatusFilter] = useState<string | undefined>();
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);

  const refresh = useCallback(
    async (silent: boolean = false) => {
      if (!silent) setLoading(true);
      try {
        const response = await ttsRecordApi.list({
          page,
          page_size: pageSize,
          status: statusFilter,
          search: search || undefined,
        });
        setRecords(response.items);
        setTotal(response.total);
      } catch (error) {
        if (!silent) message.error((error as Error).message);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [page, pageSize, statusFilter, search]
  );

  useEffect(() => {
    refresh();
  }, [refresh]);

  // 有排队/合成中的记录时轮询刷新，全部结束后自动停
  const hasActive = records.some((item) => ACTIVE_RECORD_STATUSES.includes(item.status));
  useEffect(() => {
    if (!hasActive) return;
    const timer = window.setInterval(() => refresh(true), 2500);
    return () => window.clearInterval(timer);
  }, [hasActive, refresh]);

  const runAction = async (recordId: string, action: () => Promise<unknown>, successText: string) => {
    setActionId(recordId);
    try {
      await action();
      message.success(successText);
      await refresh(true);
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setActionId(null);
    }
  };

  const columns: ColumnsType<TtsSynthesisRecord> = [
    {
      title: "标题",
      dataIndex: "title",
      key: "title",
      ellipsis: true,
      render: (_value: string, record) => (
        <div className="min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            {record.kind === "dub" && <Tag color="purple">字幕/歌词配音</Tag>}
            <Text strong className="truncate">
              {record.title || "（无标题）"}
            </Text>
          </div>
          <Text type="secondary" className="text-xs block truncate">
            {record.text.replace(/\s+/g, " ").slice(0, 80)}
          </Text>
        </div>
      ),
    },
    {
      title: "状态",
      dataIndex: "status",
      key: "status",
      width: 110,
      render: (status: TtsRecordStatus, record) => {
        const meta = RECORD_STATUS_META[status] ?? { label: status, color: "default" };
        return (
          <div className="flex flex-col gap-1">
            <Tag color={meta.color}>{meta.label}</Tag>
            {record.error && (
              <Text type="danger" className="text-xs" ellipsis={{ tooltip: record.error }}>
                {record.error}
              </Text>
            )}
          </div>
        );
      },
    },
    {
      title: "进度",
      key: "progress",
      width: 180,
      render: (_value, record) => (
        <div>
          <Progress
            percent={Math.round(record.progress)}
            size="small"
            status={record.status === "failed" ? "exception" : record.status === "completed" ? "success" : "active"}
          />
          <Text type="secondary" className="text-xs">
            {record.done}/{record.total} {record.kind === "dub" ? "行" : "段"} · {record.message}
          </Text>
        </div>
      ),
    },
    {
      title: "音色",
      dataIndex: "voice_name",
      key: "voice_name",
      width: 130,
      ellipsis: true,
      render: (value: string | null, record) => value || record.voice_id || "-",
    },
    {
      title: "语速",
      dataIndex: "speed",
      key: "speed",
      width: 80,
      render: (value: number) => `${Number(value ?? 1).toFixed(2)}x`,
    },
    {
      title: "创建时间",
      dataIndex: "created_at",
      key: "created_at",
      width: 170,
      render: (value: string) => (value ? new Date(value).toLocaleString() : "-"),
    },
    {
      title: "操作",
      key: "actions",
      width: 230,
      render: (_value, record) => {
        const busy = actionId === record.id;
        const active = ACTIVE_RECORD_STATUSES.includes(record.status);
        return (
          <Space size={4} wrap>
            <Button size="small" type="link" onClick={() => navigate(`/tts-records/${record.id}`)}>
              查看
            </Button>
            {active && (
              <Button
                size="small"
                type="link"
                danger
                icon={<StopOutlined />}
                loading={busy}
                onClick={() =>
                  runAction(record.id, () => ttsRecordApi.cancel(record.id), "已取消该合成记录")
                }
              >
                取消
              </Button>
            )}
            {RETRYABLE_STATUSES.includes(record.status) && (
              <Button
                size="small"
                type="link"
                icon={<SyncOutlined />}
                loading={busy}
                onClick={() =>
                  runAction(record.id, () => ttsRecordApi.submit(record.id), "已重新提交未完成的片段")
                }
              >
                重试
              </Button>
            )}
            <Popconfirm
              title="删除这条合成记录？"
              description="已生成的音频文件会保留在文件管理中"
              okText="删除"
              cancelText="取消"
              onConfirm={() =>
                runAction(record.id, () => ttsRecordApi.remove(record.id), "合成记录已删除")
              }
            >
              <Button size="small" type="link" danger icon={<DeleteOutlined />} loading={busy}>
                删除
              </Button>
            </Popconfirm>
          </Space>
        );
      },
    },
  ];

  return (
    <div>
      <Title level={3}>合成记录</Title>
      <Paragraph className="text-gray-500">
        每次「生成语音」或「字幕/歌词配音」都会创建一条记录并拆成多个片段任务排队合成
        （单句文本按约 100 字拆段，配音按字幕/歌词的每一行拆段）。刷新页面或重启服务后，
        记录与片段进度都还在，可在这里继续查看、重做单段、重新提交或生成整段音频。
      </Paragraph>

      <Card>
        <Space wrap className="mb-4">
          <Input.Search
            placeholder="搜索标题、文本或记录 ID"
            allowClear
            style={{ width: 260 }}
            onSearch={(value) => {
              setPage(1);
              setSearch(value.trim());
            }}
          />
          <Select
            placeholder="全部状态"
            allowClear
            style={{ width: 140 }}
            value={statusFilter}
            options={STATUS_OPTIONS}
            onChange={(value) => {
              setPage(1);
              setStatusFilter(value);
            }}
          />
          <Button icon={<ReloadOutlined />} onClick={() => refresh()}>
            刷新
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => navigate("/offline-tts")}>
            新建合成
          </Button>
        </Space>

        <Table<TtsSynthesisRecord>
          rowKey="id"
          size="middle"
          loading={loading}
          columns={columns}
          dataSource={records}
          scroll={{ x: 980 }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (count) => `共 ${count} 条`,
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPage);
              setPageSize(nextPageSize);
            },
          }}
        />
      </Card>
    </div>
  );
}
