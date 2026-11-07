import { useState, useEffect } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  Button,
  Typography,
  Select,
  Alert,
  Spin,
  Empty,
  Card,
  Table,
  Checkbox,
  message,
  Space,
  Progress,
} from "antd";
import { ArrowLeftOutlined, TranslationOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { fileApi, llmApi, type LlmProvider } from "@/services/api";
import type { FileRecord } from "@/types";

const { Title, Text } = Typography;

const TARGET_LANGUAGES = [
  { value: "en", label: "英语 (en)" },
  { value: "zh", label: "简体中文 (zh)" },
  { value: "ja", label: "日语 (ja)" },
  { value: "ko", label: "韩语 (ko)" },
  { value: "fr", label: "法语 (fr)" },
  { value: "es", label: "西班牙语 (es)" },
  { value: "de", label: "德语 (de)" },
];

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = (seconds % 60).toFixed(1);
  return `${m}:${s.padStart(4, "0")}`;
}

export default function TranslateLyrics() {
  const { fileId } = useParams<{ fileId: string }>();
  const navigate = useNavigate();
  const [file, setFile] = useState<FileRecord | null>(null);
  const [, setContent] = useState<string>("");
  const [lines, setLines] = useState<{ time: number; text: string }[]>([]);
  const [, setFormat] = useState<"lrc" | "srt">("lrc");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [providers, setProviders] = useState<LlmProvider[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState("");
  const [selectedModelId, setSelectedModelId] = useState("");
  const [sourceLanguage, setSourceLanguage] = useState<string>("zh");
  const [targetLanguage, setTargetLanguage] = useState<string>("en");
  const [bilingual, setBilingual] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [resultFiles, setResultFiles] = useState<{ id: string; original_filename: string }[]>([]);
  const [taskId, setTaskId] = useState("");
  const [taskProgress, setTaskProgress] = useState(0);
  const [taskMessage, setTaskMessage] = useState("");

  useEffect(() => {
    if (!fileId) return;
    (async () => {
      setLoading(true);
      setError("");
      try {
        const [fileRes, contentRes, provRes] = await Promise.all([
          fileApi.get(fileId),
          fileApi.getContent(fileId),
          llmApi.listProviders(),
        ]);
        setFile(fileRes);
        setContent(contentRes.content);
        setLines(contentRes.lines ?? []);
        setFormat(contentRes.format ?? "lrc");
        if (fileRes.file_type !== "lyrics" && fileRes.file_type !== "subtitles") {
          setError("该文件不是歌词或字幕类型，无法翻译");
          return;
        }
        const list = provRes.providers ?? [];
        setProviders(list);
        if (list.length > 0) {
          setSelectedProviderId(list[0].id);
          setSelectedModelId(list[0].models?.[0]?.id ?? "");
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "加载失败");
      } finally {
        setLoading(false);
      }
    })();
  }, [fileId]);

  const handleTranslate = async () => {
    if (!fileId || !selectedProviderId || !selectedModelId) {
      message.warning("请选择大模型和模型");
      return;
    }
    if (sourceLanguage === targetLanguage) {
      message.warning("目标语言不能与源语言相同");
      return;
    }
    setTranslating(true);
    setError("");
    setResultFiles([]);
    setTaskId("");
    setTaskProgress(0);
    setTaskMessage("任务已提交，等待执行…");
    try {
      const res = await fileApi.translate(fileId, {
        provider_id: selectedProviderId,
        model_id: selectedModelId,
        source_language: sourceLanguage,
        target_languages: [targetLanguage],
        bilingual,
      });
      setTaskId(res.task_id);
      const task = await fileApi.waitTranslateTask(res.task_id, (t) => {
        setTaskProgress(Math.round(t.progress ?? 0));
        setTaskMessage(t.message ?? "");
      });
      const files = task.result?.files ?? [];
      setResultFiles(files);
      message.success(`已生成 ${files.length} 个翻译文件`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "翻译失败");
    } finally {
      setTranslating(false);
    }
  };

  const columns: ColumnsType<{ time: number; text: string }> = [
    {
      title: "时间",
      dataIndex: "time",
      key: "time",
      width: 100,
      render: (t: number) => formatTime(t),
    },
    {
      title: "原文",
      dataIndex: "text",
      key: "text",
      ellipsis: true,
    },
  ];

  if (loading) {
    return (
      <div className="flex justify-center items-center min-h-[400px]">
        <Spin size="large" />
      </div>
    );
  }

  if (error && !file) {
    return (
      <div className="p-4">
        <Alert message={error} type="error" showIcon />
        <Button className="mt-4" onClick={() => navigate("/files")}>
          返回文件管理
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col min-h-[calc(100vh-8rem)] space-y-4">
      <div className="flex justify-between items-center flex-shrink-0">
        <Button icon={<ArrowLeftOutlined />} onClick={() => navigate("/files")}>
          返回文件管理
        </Button>
        <Title level={5} className="!mb-0">
          歌词/字幕翻译
        </Title>
      </div>

      {error && (
        <Alert message={error} type="error" showIcon closable onClose={() => setError("")} />
      )}

      {file && (file.file_type !== "lyrics" && file.file_type !== "subtitles") && (
        <Alert
          message="该文件不是歌词或字幕类型，无法翻译"
          type="warning"
          showIcon
          action={
            <Button size="small" onClick={() => navigate("/files")}>
              返回
            </Button>
          }
        />
      )}

      {file && (file.file_type === "lyrics" || file.file_type === "subtitles") && (
        <>
          <Card title="源文件" size="small">
            <Text type="secondary">{file.original_filename}</Text>
            <span className="ml-2">
              <Text type="secondary">共 {lines.length} 句</Text>
            </span>
          </Card>

          <Card title="原文列表" size="small">
            {lines.length > 0 ? (
              <Table
                columns={columns}
                dataSource={lines.map((l, i) => ({ ...l, key: i }))}
                pagination={{ pageSize: 15, showSizeChanger: false }}
                size="small"
                scroll={{ y: 280 }}
              />
            ) : (
              <Empty description="无有效句子" />
            )}
          </Card>

          <Card title="翻译设置" size="small">
            <div className="space-y-4">
              <div className="flex flex-wrap gap-4 items-center">
                <span>
                  <Text strong className="mr-2">源语言：</Text>
                  <Select
                    value={sourceLanguage}
                    onChange={setSourceLanguage}
                    options={TARGET_LANGUAGES}
                    style={{ width: 160 }}
                  />
                </span>
                <span>
                  <Text strong className="mr-2">目标语言：</Text>
                  <Select
                    value={targetLanguage}
                    onChange={setTargetLanguage}
                    options={TARGET_LANGUAGES}
                    style={{ width: 160 }}
                  />
                </span>
                <span>
                  <Checkbox
                    checked={bilingual}
                    onChange={(e) => setBilingual(e.target.checked)}
                  >
                    双语字幕（源语言 + 目标语言）
                  </Checkbox>
                  {bilingual && (
                    <Text type="secondary" className="ml-1">
                      将生成两个文件：仅目标语言、双语
                    </Text>
                  )}
                </span>
              </div>
              <div className="flex flex-wrap gap-4 items-center">
                <span>
                  <Text strong className="mr-2">大模型：</Text>
                  <Select
                    value={selectedProviderId || undefined}
                    onChange={(id) => {
                      setSelectedProviderId(id);
                      const p = providers.find((x) => x.id === id);
                      setSelectedModelId(p?.models?.[0]?.id ?? "");
                    }}
                    options={providers.map((p) => ({ value: p.id, label: p.name }))}
                    style={{ width: 160 }}
                  />
                </span>
                <span>
                  <Text strong className="mr-2">模型：</Text>
                  <Select
                    value={selectedModelId || undefined}
                    onChange={setSelectedModelId}
                    options={(providers.find((p) => p.id === selectedProviderId)?.models ?? []).map(
                      (m) => ({ value: m.id, label: m.name || m.id })
                    )}
                    style={{ width: 180 }}
                  />
                </span>
                <Button
                  type="primary"
                  icon={<TranslationOutlined />}
                  loading={translating}
                  onClick={handleTranslate}
                  disabled={lines.length === 0 || translating}
                >
                  开始翻译
                </Button>
              </div>
            </div>
          </Card>

          {taskId && (
            <Card title="翻译任务" size="small">
              <Space direction="vertical" className="w-full">
                <Text type="secondary">{taskMessage || "任务排队中…"}</Text>
                <Progress
                  percent={taskProgress}
                  status={error ? "exception" : translating ? "active" : "success"}
                />
                <Button
                  type="link"
                  size="small"
                  className="!p-0"
                  onClick={() => navigate("/offline-tasks")}
                >
                  在「离线任务」页查看进度或取消任务
                </Button>
              </Space>
            </Card>
          )}

          {resultFiles.length > 0 && (
            <Card title="生成的文件" size="small">
              <Space direction="vertical" className="w-full">
                {resultFiles.map((f) => (
                  <div key={f.id} className="flex items-center gap-2">
                    <Text>{f.original_filename}</Text>
                    <Button
                      type="link"
                      size="small"
                      onClick={() => navigate(`/files/${f.id}`)}
                    >
                      查看
                    </Button>
                    <Button
                      type="link"
                      size="small"
                      onClick={() => {
                        const url = `${fileApi.getStreamUrl(f.id)}?download=true`;
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = f.original_filename;
                        document.body.appendChild(a);
                        a.click();
                        document.body.removeChild(a);
                        message.success("开始下载");
                      }}
                    >
                      下载
                    </Button>
                  </div>
                ))}
              </Space>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
