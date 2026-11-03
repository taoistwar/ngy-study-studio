import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Progress,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
  message,
} from "antd";
import {
  ArrowLeftOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  FolderOpenOutlined,
  ReloadOutlined,
  SoundOutlined,
  StopOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { fileApi, ttsRecordApi, type TtsRecordSegment, type TtsSynthesisRecordDetail } from "@/services/api";
import {
  ACTIVE_RECORD_STATUSES,
  RECORD_STATUS_META,
  SEGMENT_STATUS_META,
} from "@/components/tts/recordMeta";

const { Title, Text, Paragraph } = Typography;
const { TextArea } = Input;

const POLL_INTERVAL_MS = 2000;

const isSegmentActive = (segment: TtsRecordSegment) =>
  segment.status === "pending" || segment.status === "processing";

/** 配音片段在源字幕/歌词里的起始时间 → mm:ss.S */
const formatStart = (seconds?: number | null) => {
  if (seconds == null) return "-";
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toFixed(1).padStart(4, "0")}`;
};

/** 标题里的非法文件名字符替换成下划线 */
const toSafeFileName = (name: string) => name.replace(/[\\/:*?"<>|\r\n]/g, "_").trim() || "输入文本";

export default function TtsRecordDetail() {
  const { recordId } = useParams<{ recordId: string }>();
  const navigate = useNavigate();

  const [record, setRecord] = useState<TtsSynthesisRecordDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionKey, setActionKey] = useState("");

  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [editTarget, setEditTarget] = useState<TtsRecordSegment | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [saving, setSaving] = useState(false);

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const refresh = useCallback(
    async (silent: boolean = false) => {
      if (!recordId) return;
      if (!silent) setLoading(true);
      try {
        const detail = await ttsRecordApi.get(recordId);
        setRecord(detail);
        setLoadError("");
      } catch (error) {
        if (!silent) setLoadError((error as Error).message);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [recordId]
  );

  useEffect(() => {
    refresh();
  }, [refresh]);

  const hasActiveSegment = !!record?.segments.some(isSegmentActive);
  const isActive =
    hasActiveSegment || (!!record && ACTIVE_RECORD_STATUSES.includes(record.status));

  useEffect(() => {
    if (!isActive) return;
    const timer = window.setInterval(() => refresh(true), POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [isActive, refresh]);

  const runAction = async (key: string, action: () => Promise<unknown>, successText: string) => {
    setActionKey(key);
    try {
      const result = await action();
      if (result && typeof result === "object" && "segments" in result) {
        setRecord(result as TtsSynthesisRecordDetail);
      } else {
        await refresh(true);
      }
      message.success(successText);
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setActionKey("");
    }
  };

  const openTitleEditor = () => {
    if (!record) return;
    setTitleDraft(record.title);
    setTitleEditing(true);
  };

  const saveTitle = async () => {
    if (!recordId) return;
    setSaving(true);
    try {
      const detail = await ttsRecordApi.update(recordId, { title: titleDraft.trim() });
      setRecord(detail);
      setTitleEditing(false);
      message.success("标题已保存");
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const saveSegmentText = async () => {
    if (!recordId || !editTarget) return;
    const text = editDraft.trim();
    if (!text) {
      message.error("片段文本不能为空");
      return;
    }
    setSaving(true);
    try {
      const detail = await ttsRecordApi.update(recordId, {
        segments: [{ index: editTarget.index, text }],
      });
      setRecord(detail);
      setEditTarget(null);
      message.success("片段已保存，需要重新提交合成");
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const downloadText = () => {
    if (!record?.text) return;
    const blob = new Blob([record.text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${toSafeFileName(record.title || "输入文本")}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    message.success("输入文本已下载");
  };

  const copyText = async () => {
    if (!record?.text) return;
    try {
      await navigator.clipboard.writeText(record.text);
      message.success("已复制全文");
    } catch {
      message.error("复制失败，请手动选择文本复制");
    }
  };

  if (loading && !record) {
    return (
      <div className="py-16 text-center">
        <Spin tip="加载合成记录…" />
      </div>
    );
  }

  if (!record) {
    return (
      <div>
        <Button icon={<ArrowLeftOutlined />} onClick={() => navigate("/tts-records")} className="mb-4">
          返回合成记录
        </Button>
        <Alert type="error" showIcon message={loadError || "合成记录不存在"} />
      </div>
    );
  }

  const statusMeta = RECORD_STATUS_META[record.status] ?? { label: record.status, color: "default" };
  const isDub = record.kind === "dub";
  const unit = isDub ? "行" : "段";
  const allSuccess = record.segments.length > 0 && record.segments.every((s) => s.status === "success");
  const hasUnfinished = record.segments.some((s) => s.status !== "success");
  const canSubmit = hasUnfinished && !hasActiveSegment;
  const canCompose = allSuccess && !record.result_file_id;

  const segmentCount = record.segments.length;
  const maxPage = Math.max(1, Math.ceil(segmentCount / pageSize));
  const currentPage = Math.min(page, maxPage);

  const columns: ColumnsType<TtsRecordSegment> = [
    {
      title: "片段",
      dataIndex: "index",
      key: "index",
      width: 84,
      render: (_value, segment) => (
        <Tag color="blue">
          第 {segment.index + 1} {unit}
        </Tag>
      ),
    },
    ...(isDub
      ? [
          {
            title: "时间轴",
            dataIndex: "start",
            key: "start",
            width: 90,
            render: (_value: unknown, segment: TtsRecordSegment) => formatStart(segment.start),
          } as ColumnsType<TtsRecordSegment>[number],
        ]
      : []),
    {
      title: "状态",
      dataIndex: "status",
      key: "status",
      width: 100,
      render: (status: TtsRecordSegment["status"]) => {
        const meta = SEGMENT_STATUS_META[status] ?? { label: status, color: "default" };
        return <Tag color={meta.color}>{meta.label}</Tag>;
      },
    },
    {
      title: "文本",
      dataIndex: "text",
      key: "text",
      render: (text: string, segment) => (
        <div className="min-w-0">
          <Paragraph className="!mb-1 text-sm whitespace-pre-wrap" ellipsis={{ rows: 3, expandable: true }}>
            {text}
          </Paragraph>
          <Text type="secondary" className="text-xs">
            {segment.chars} 字
          </Text>
          {segment.error && (
            <Text type="danger" className="text-xs block">
              {segment.error}
            </Text>
          )}
        </div>
      ),
    },
    {
      title: "试听",
      key: "audio",
      width: 240,
      render: (_value, segment) =>
        segment.file_id ? (
          <audio controls preload="none" src={fileApi.getStreamUrl(segment.file_id)} className="w-56" />
        ) : (
          <Text type="secondary" className="text-xs">
            -
          </Text>
        ),
    },
    {
      title: "操作",
      key: "actions",
      width: 230,
      render: (_value, segment) => (
        <Space size={4} wrap>
          <Button
            size="small"
            type="link"
            icon={<EditOutlined />}
            onClick={() => {
              setEditTarget(segment);
              setEditDraft(segment.text);
            }}
          >
            编辑
          </Button>
          <Button
            size="small"
            type="link"
            icon={<ReloadOutlined />}
            loading={actionKey === `segment-${segment.index}`}
            disabled={segment.status === "processing"}
            onClick={() =>
              runAction(
                `segment-${segment.index}`,
                () => ttsRecordApi.regenerateSegment(record.id, segment.index),
                `第 ${segment.index + 1} ${unit}已重新提交合成`
              )
            }
          >
            重做
          </Button>
          <Popconfirm
            title={`删除第 ${segment.index + 1} ${unit}？`}
            description="删除后需要重新生成整段音频"
            okText="删除"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={() =>
              runAction(
                `delete-segment-${segment.index}`,
                () => ttsRecordApi.deleteSegment(record.id, segment.index),
                `第 ${segment.index + 1} ${unit}已删除，请重新生成整段音频`
              )
            }
          >
            <Button
              size="small"
              type="link"
              danger
              icon={<DeleteOutlined />}
              loading={actionKey === `delete-segment-${segment.index}`}
              disabled={segment.status === "processing" || record.segments.length <= 1}
            >
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <div>
      <div className="flex items-center gap-3 flex-wrap mb-4">
        <Button icon={<ArrowLeftOutlined />} onClick={() => navigate("/tts-records")}>
          返回
        </Button>
        <Title level={3} className="!mb-0 flex-1 truncate">
          {record.title || "合成记录"}
        </Title>
        <Tag color={statusMeta.color}>{statusMeta.label}</Tag>
        <Tag color={isDub ? "purple" : "blue"}>{isDub ? "字幕/歌词配音" : "单句合成"}</Tag>
        <Button icon={<EditOutlined />} onClick={openTitleEditor}>
          改标题
        </Button>
        <Button icon={<ReloadOutlined />} onClick={() => refresh()} loading={loading}>
          刷新
        </Button>
      </div>

      {record.error && (
        <Alert type="error" showIcon className="mb-4" message="合成未全部完成" description={record.error} />
      )}

      <Card className="mb-4">
        <div className="mb-3">
          <Progress
            percent={Math.round(record.progress)}
            status={
              record.status === "failed" || record.status === "partial"
                ? "exception"
                : record.status === "completed"
                  ? "success"
                  : "active"
            }
          />
          <Text type="secondary" className="text-sm">
            已完成 {record.done}/{record.total} {unit} · {record.message}
          </Text>
        </div>

        <Descriptions size="small" column={2} className="mb-3">
          <Descriptions.Item label="音色">{record.voice_name || record.voice_id || "-"}</Descriptions.Item>
          <Descriptions.Item label="语言">{record.language || "-"}</Descriptions.Item>
          <Descriptions.Item label="语速">{Number(record.speed ?? 1).toFixed(2)}x</Descriptions.Item>
          <Descriptions.Item label={isDub ? "配音行数" : "片段数"}>
            {record.total} {unit}
          </Descriptions.Item>
          {isDub && (
            <Descriptions.Item label="源文件">
              {record.source_file_id ? (
                <Button
                  type="link"
                  size="small"
                  className="!p-0"
                  onClick={() => navigate(`/files/${record.source_file_id}`)}
                >
                  查看字幕/歌词文件
                </Button>
              ) : (
                "-"
              )}
            </Descriptions.Item>
          )}
          <Descriptions.Item label="创建时间">
            {record.created_at ? new Date(record.created_at).toLocaleString() : "-"}
          </Descriptions.Item>
          <Descriptions.Item label="关联父文件">
            {record.link_as_child && record.parent_id ? record.parent_id : "无"}
          </Descriptions.Item>
        </Descriptions>

        <Space wrap>
          {canSubmit && (
            <Button
              type="primary"
              icon={<SyncOutlined />}
              loading={actionKey === "submit"}
              onClick={() =>
                runAction("submit", () => ttsRecordApi.submit(record.id), "已重新提交未完成的片段")
              }
            >
              提交未完成片段
            </Button>
          )}
          {canCompose && (
            <Button
              type="primary"
              icon={<SoundOutlined />}
              loading={actionKey === "compose"}
              onClick={() =>
                runAction(
                  "compose",
                  () => ttsRecordApi.compose(record.id),
                  isDub ? "已按时间轴生成配音音频" : "已拼接成整段音频"
                )
              }
            >
              {isDub ? "生成配音音频" : "拼接整段音频"}
            </Button>
          )}
          {isActive && (
            <Button
              danger
              icon={<StopOutlined />}
              loading={actionKey === "cancel"}
              onClick={() => runAction("cancel", () => ttsRecordApi.cancel(record.id), "已取消")}
            >
              取消合成
            </Button>
          )}
          <Popconfirm
            title="删除这条合成记录？"
            description="已生成的音频文件会保留在文件管理中"
            okText="删除"
            cancelText="取消"
            onConfirm={async () => {
              try {
                await ttsRecordApi.remove(record.id);
                message.success("合成记录已删除");
                navigate("/tts-records");
              } catch (error) {
                message.error((error as Error).message);
              }
            }}
          >
            <Button danger icon={<DeleteOutlined />}>
              删除记录
            </Button>
          </Popconfirm>
        </Space>
      </Card>

      <Card
        title={isDub ? "输入文本（字幕/歌词原文）" : "输入文本"}
        className="mb-4"
        extra={
          <Space size={8}>
            <Text type="secondary" className="text-xs">
              {record.text.length} 字
            </Text>
            <Button size="small" icon={<CopyOutlined />} disabled={!record.text} onClick={copyText}>
              复制文本
            </Button>
            <Button size="small" icon={<DownloadOutlined />} disabled={!record.text} onClick={downloadText}>
              下载文本
            </Button>
          </Space>
        }
      >
        {record.text ? (
          <Paragraph
            className="!mb-0 whitespace-pre-wrap"
            style={{ maxHeight: 320, overflow: "auto" }}
          >
            {record.text}
          </Paragraph>
        ) : (
          <Text type="secondary">（无文本）</Text>
        )}
      </Card>

      <Card title={isDub ? "整段配音音频" : "整段音频"} className="mb-4">
        {record.result_file_id ? (
          <div>
            <audio controls src={fileApi.getStreamUrl(record.result_file_id)} className="w-full max-w-xl" />
            <Space className="mt-3" wrap>
              <Button
                icon={<FolderOpenOutlined />}
                onClick={() =>
                  navigate(
                    record.link_as_child && record.parent_id
                      ? `/files/child/${record.result_file_id}`
                      : `/files/${record.result_file_id}`
                  )
                }
              >
                查看文件详情
              </Button>
              <Button
                onClick={() =>
                  window.open(fileApi.getStreamUrl(record.result_file_id as string) + "?download=true", "_blank")
                }
              >
                下载
              </Button>
            </Space>
          </div>
        ) : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              allSuccess
                ? `片段已全部合成，点上方「${isDub ? "生成配音音频" : "拼接整段音频"}」生成整段音频`
                : isDub
                  ? "全部行合成完成后会自动按时间轴混成整段配音"
                  : "全部片段合成完成后会自动拼接成整段音频"
            }
          />
        )}
      </Card>

      <Card title={`${isDub ? "配音行" : "片段"}（${record.done}/${record.total} 已合成）`}>
        <Table<TtsRecordSegment>
          rowKey="index"
          size="small"
          columns={columns}
          dataSource={record.segments}
          scroll={{ x: 900 }}
          pagination={
            segmentCount > 10
              ? {
                  current: currentPage,
                  pageSize,
                  total: segmentCount,
                  showSizeChanger: true,
                  pageSizeOptions: [10, 20, 50, 100],
                  showTotal: (value) => `共 ${value} 段`,
                  onChange: (nextPage, nextPageSize) => {
                    setPage(nextPageSize !== pageSize ? 1 : nextPage);
                    setPageSize(nextPageSize);
                  },
                }
              : { pageSize, hideOnSinglePage: true, showSizeChanger: false }
          }
        />
      </Card>

      <Modal
        title="修改标题"
        open={titleEditing}
        onOk={saveTitle}
        onCancel={() => setTitleEditing(false)}
        confirmLoading={saving}
        okText="保存"
        cancelText="取消"
      >
        <Input
          value={titleDraft}
          onChange={(event) => setTitleDraft(event.target.value)}
          placeholder="合成记录标题"
          maxLength={60}
        />
      </Modal>

      <Modal
        title={editTarget ? `编辑第 ${editTarget.index + 1} ${unit}文本` : "编辑片段文本"}
        open={!!editTarget}
        onOk={saveSegmentText}
        onCancel={() => setEditTarget(null)}
        confirmLoading={saving}
        okText="保存"
        cancelText="取消"
        width={680}
        destroyOnClose
      >
        <TextArea
          value={editDraft}
          onChange={(event) => setEditDraft(event.target.value)}
          rows={8}
          placeholder="片段文本"
        />
        <Text type="secondary" className="text-xs block mt-2">
          保存后该段需要重新提交合成，旧的整段音频会作废
        </Text>
      </Modal>
    </div>
  );
}
