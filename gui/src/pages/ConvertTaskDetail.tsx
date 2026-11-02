import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  Progress,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
  message,
} from "antd";
import { ArrowLeftOutlined, CloudUploadOutlined, ReloadOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import {
  convertProjectApi,
  offlineTaskApi,
  type ConvertMedia,
  type ConvertProject,
  type ConvertSegment,
  type OfflineTask,
} from "@/services/api";
import { languageLabel, useLanguages } from "@/services/languages";

const { Title, Text, Paragraph } = Typography;

function formatClock(seconds: number): string {
  const total = Math.max(Math.floor(seconds), 0);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * 转换任务详情：把「识别 → 翻译 → 配音」的每一句摊开，可改译文后重新导出。
 * 结构参照合成记录详情（信息 + 产物 + 分句表格）。
 */
export default function ConvertTaskDetail() {
  const { taskId } = useParams<{ taskId: string }>();
  const navigate = useNavigate();
  const languages = useLanguages();

  const [task, setTask] = useState<OfflineTask | null>(null);
  const [project, setProject] = useState<ConvertProject | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [savingKey, setSavingKey] = useState("");

  const load = useCallback(async () => {
    if (!taskId) return;
    setLoading(true);
    setError("");
    try {
      const detail = await offlineTaskApi.get(taskId);
      setTask(detail);
      try {
        setProject(await convertProjectApi.get(taskId));
      } catch {
        // 任务还没跑到翻译阶段（或旧任务没有工程记录），列表照常显示任务信息
        setProject(null);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, [taskId]);

  useEffect(() => {
    load();
  }, [load]);

  const updateLocal = (mediaId: string, index: number, translated: string) => {
    setProject((prev) =>
      prev
        ? {
            ...prev,
            media: prev.media.map((media) =>
              media.media_id === mediaId
                ? {
                    ...media,
                    cues: media.cues.map((cue) =>
                      cue.index === index ? { ...cue, translated } : cue
                    ),
                  }
                : media
            ),
          }
        : prev
    );
  };

  const saveSegment = async (mediaId: string, cue: ConvertSegment, value: string) => {
    if (!taskId || value === cue.translated) return;
    const key = `${mediaId}-${cue.index}`;
    setSavingKey(key);
    try {
      await convertProjectApi.updateSegment(taskId, mediaId, cue.index, value);
      message.success(`第 ${cue.index + 1} 句已保存`);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSavingKey("");
    }
  };

  const handleExport = async () => {
    if (!taskId) return;
    setExporting(true);
    try {
      await convertProjectApi.export(taskId);
      message.success("已按当前译文重新导出字幕/歌词");
    } catch (e) {
      message.error(e instanceof Error ? e.message : "导出失败");
    } finally {
      setExporting(false);
    }
  };

  const buildColumns = (mediaId: string): ColumnsType<ConvertSegment> => [
    {
      title: "#",
      dataIndex: "index",
      width: 56,
      render: (value: number) => <Text type="secondary" className="text-xs">{value + 1}</Text>,
    },
    {
      title: "时间",
      dataIndex: "start",
      width: 110,
      render: (_value: number, record) => (
        <Text type="secondary" className="text-xs tabular-nums">
          {formatClock(record.start)} - {formatClock(record.end)}
        </Text>
      ),
    },
    {
      title: "原文",
      dataIndex: "original",
      width: 300,
      render: (value: string) => (
        <Paragraph className="!mb-0 text-xs" ellipsis={{ rows: 3, tooltip: value }}>
          {value}
        </Paragraph>
      ),
    },
    {
      title: "译文（可直接编辑）",
      dataIndex: "translated",
      render: (value: string, record: ConvertSegment) => (
        <Input.TextArea
          autoSize={{ minRows: 1, maxRows: 6 }}
          value={value}
          className="text-xs"
          onChange={(event) => updateLocal(mediaId, record.index, event.target.value)}
          onBlur={(event) => saveSegment(mediaId, record, event.target.value)}
          placeholder="（空）"
          status={savingKey === `${mediaId}-${record.index}` ? "warning" : undefined}
        />
      ),
    },
    {
      title: "说话人",
      dataIndex: "speaker",
      width: 90,
      render: (value: number | null | undefined) =>
        value === null || value === undefined ? (
          <Text type="secondary" className="text-xs">—</Text>
        ) : (
          <Tag color="blue">说话人 {value + 1}</Tag>
        ),
    },
  ];

  const totalCues = project?.media.reduce((sum, media) => sum + media.cues.length, 0) ?? 0;

  return (
    <div className="max-w-7xl mx-auto">
      <div className="flex items-start justify-between gap-4 mb-4">
        <Space align="start">
          <Button icon={<ArrowLeftOutlined />} onClick={() => navigate("/offline-tasks")}>
            返回
          </Button>
          <div>
            <Title level={4} className="!mb-0">
              {task?.title || "转换任务详情"}
            </Title>
            <Space size={6} className="mt-1" wrap>
              {task && <Tag>{task.status}</Tag>}
              {project?.language && (
                <Tag color="green">{languageLabel(languages, project.language)}</Tag>
              )}
              {project?.bilingual && <Tag>双语</Tag>}
              {totalCues > 0 && <Text type="secondary" className="text-xs">{totalCues} 句</Text>}
            </Space>
          </div>
        </Space>
        <Space>
          <Button icon={<ReloadOutlined />} onClick={load}>
            刷新
          </Button>
          <Button
            type="primary"
            icon={<CloudUploadOutlined />}
            loading={exporting}
            disabled={!project}
            onClick={handleExport}
          >
            重新导出字幕
          </Button>
        </Space>
      </div>

      {error && <Alert type="error" showIcon className="mb-4" message={error} />}

      {task && (
        <Card size="small" className="mb-4">
          <Space size={24} wrap>
            <div>
              <div className="text-xs text-gray-500">状态</div>
              <div className="text-sm">{task.message || "—"}</div>
            </div>
            <div>
              <div className="text-xs text-gray-500">进度</div>
              <Progress
                percent={Math.round(task.progress || 0)}
                size="small"
                status={task.status === "failed" ? "exception" : undefined}
                style={{ width: 160 }}
              />
            </div>
            <div>
              <div className="text-xs text-gray-500">更新时间</div>
              <div className="text-sm">{task.updated_at ? new Date(task.updated_at).toLocaleString() : "—"}</div>
            </div>
          </Space>
          {task.error && (
            <Alert
              type="error"
              showIcon
              className="mt-3"
              message="失败原因"
              description={<Paragraph className="!mb-0 whitespace-pre-wrap break-all text-xs">{task.error}</Paragraph>}
            />
          )}
        </Card>
      )}

      {loading ? (
        <div className="py-16 text-center">
          <Spin />
        </div>
      ) : !project ? (
        <Empty
          description="这次转换没有留下逐句记录（可能还在识别/翻译中，或是改动前启动的旧任务）"
          image={Empty.PRESENTED_IMAGE_SIMPLE}
        />
      ) : (
        project.media.map((media: ConvertMedia) => (
          <Card
            key={media.media_id}
            title={
              <Space>
                <span>{media.name}</span>
                <Tag>{media.file_type === "video" ? "视频" : "音频"}</Tag>
                <Text type="secondary" className="text-xs">{media.cues.length} 句</Text>
              </Space>
            }
            className="mb-4"
          >
            <Table<ConvertSegment>
              rowKey="index"
              size="small"
              columns={buildColumns(media.media_id)}
              dataSource={media.cues}
              scroll={{ x: 900, y: 520 }}
              pagination={{
                pageSize: 50,
                showSizeChanger: true,
                pageSizeOptions: [20, 50, 100],
                showTotal: (value) => `共 ${value} 句`,
              }}
            />
          </Card>
        ))
      )}

      {project && (
        <Text type="secondary" className="text-xs">
          改动译文后点「重新导出字幕」，会用当前译文重写字幕/歌词文件并替换该语言版本；配音产物保持不变。
        </Text>
      )}
    </div>
  );
}
