import { useState, useEffect, useRef } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  Card,
  Button,
  Typography,
  Input,
  Select,
  Alert,
  Spin,
  Empty,
  Modal,
  Collapse,
  Space,
  message as antMessage,
} from "antd";
import { ArrowLeftOutlined, EditOutlined, DeleteOutlined, ReloadOutlined } from "@ant-design/icons";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  fileApi,
  llmApi,
  interpretationApi,
  lessonApi,
  type LlmProvider,
  type Lesson,
  type InterpretationSentence,
  type InterpretationItem,
} from "@/services/api";
import { languageLabel, useLanguages } from "@/services/languages";
import type { FileRecord } from "@/types";

const { Title, Text } = Typography;
const { TextArea } = Input;

/** 解析解读内容：<think>内为普通文本，后面为 markdown */
function parseInterpretation(raw: string): { think: string; markdown: string } {
  const thinkMatch = raw.match(/<think>([\s\S]*?)<\/think>/i);
  if (thinkMatch) {
    const think = thinkMatch[1].trim();
    const after = raw.slice(thinkMatch.index! + thinkMatch[0].length).trim();
    return { think, markdown: after || "" };
  }
  return { think: "", markdown: raw };
}

export default function Study() {
  const { lessonId } = useParams<{ lessonId: string }>();
  const navigate = useNavigate();
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement>(null);
  const subtitleListRef = useRef<HTMLDivElement | null>(null);
  const subtitleRowRefs = useRef<(HTMLDivElement | null)[]>([]);
  /** 媒体元素挂载后置为 true，确保 timeupdate 在 ref 就绪后再绑定 */
  const [mediaMounted, setMediaMounted] = useState(false);

  const languages = useLanguages();
  const [lesson, setLesson] = useState<Lesson | null>(null);
  const [mediaFile, setMediaFile] = useState<FileRecord | null>(null);
  /** 原始版本句子：解读固定基于它 */
  const [sentences, setSentences] = useState<InterpretationSentence[]>([]);
  /** 当前选中语言版本的句子；null 表示看原文 */
  const [versionSentences, setVersionSentences] = useState<InterpretationSentence[] | null>(null);
  const [subtitleVersion, setSubtitleVersion] = useState("");
  const [items, setItems] = useState<InterpretationItem[]>([]);
  const [providers, setProviders] = useState<LlmProvider[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState("");
  const [selectedModelId, setSelectedModelId] = useState("");
  const [currentTime, setCurrentTime] = useState(0);
  const [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [qaLoading, setQaLoading] = useState(false);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<InterpretationItem | null>(null);
  const [editAnswer, setEditAnswer] = useState("");
  const [editSaving, setEditSaving] = useState(false);
  const [regeneratingItemId, setRegeneratingItemId] = useState<string | null>(null);

  const isVideo = mediaFile?.file_type === "video" || (mediaFile?.mime_type || "").startsWith("video/");

  useEffect(() => {
    if (!lessonId) return;
    (async () => {
      setLoading(true);
      setError("");
      setSubtitleVersion("");
      setVersionSentences(null);
      try {
        const [c, provRes] = await Promise.all([
          lessonApi.get(lessonId),
          llmApi.listProviders(),
        ]);
        setLesson(c);
        setProviders(provRes.providers ?? []);
        if ((provRes.providers?.length ?? 0) > 0) {
          setSelectedProviderId(provRes.providers![0].id);
          const models = provRes.providers![0].models ?? [];
          setSelectedModelId(models[0]?.id ?? "");
        }
        const media = await fileApi.get(c.media_file_id);
        setMediaFile(media);
        const [sentRes, itemsRes] = await Promise.all([
          interpretationApi.getSentences(lessonId),
          interpretationApi.listItems(lessonId),
        ]);
        setSentences(sentRes.sentences ?? []);
        setItems(itemsRes.items ?? []);
      } catch (e) {
        setError(e instanceof Error ? e.message : "加载失败");
      } finally {
        setLoading(false);
      }
    })();
  }, [lessonId]);

  // 随播放进度同步 currentTime，用于字幕/歌词（sentences）自动切换（等媒体元素挂载后再绑定）
  useEffect(() => {
    const el = mediaRef.current;
    if (!el) return;
    const syncTime = () => {
      setCurrentTime(el.currentTime);
    };
    el.addEventListener("timeupdate", syncTime);
    el.addEventListener("seeked", syncTime);
    syncTime(); // 立即同步一次当前时间
    return () => {
      el.removeEventListener("timeupdate", syncTime);
      el.removeEventListener("seeked", syncTime);
    };
  }, [mediaFile, lesson, mediaMounted]);

  // 空格键播放/暂停：焦点在输入控件、按钮、弹窗、折叠面板或媒体原生控件上时不拦截。
  // 字幕行是自定义 role="button" 的元素，不在此列，空格统一由这里切换播放状态。
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat) return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      const blocked =
        "input, textarea, select, button, [role='combobox'], [role='option'], a[href], video, audio, [contenteditable='true'], .ant-select, .ant-modal-root, .ant-collapse-header";
      if (target?.closest?.(blocked)) return;
      const el = mediaRef.current;
      if (!el) return;
      e.preventDefault();
      if (el.paused) {
        el.play().catch(() => {});
      } else {
        el.pause();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // 字幕/歌词可切换语言版本；解读面板始终跟着原始版本走
  const displaySentences = versionSentences ?? sentences;
  const originalLanguage = lesson?.language ?? null;
  const versionOptions = [
    {
      value: "",
      label: `原文${originalLanguage ? `（${languageLabel(languages, originalLanguage)}）` : ""}`,
    },
    ...(lesson?.versions ?? [])
      .filter(
        (v) =>
          v.language !== originalLanguage &&
          (v.subtitle_file_ids.length > 0 || v.lyrics_file_ids.length > 0)
      )
      .map((v) => ({ value: v.language, label: languageLabel(languages, v.language) })),
  ];

  const indexAt = (rows: InterpretationSentence[]) => {
    for (let i = rows.length - 1; i >= 0; i--) {
      if (currentTime >= rows[i].time) return i;
    }
    return 0;
  };
  const currentIndex = indexAt(displaySentences);
  const originalIndex = indexAt(sentences);
  const currentSentence = sentences[originalIndex];

  const handleVersionChange = async (language: string) => {
    if (!lessonId) return;
    setSubtitleVersion(language);
    if (!language) {
      setVersionSentences(null);
      return;
    }
    try {
      const res = await interpretationApi.getSentences(lessonId, language);
      setVersionSentences(res.sentences ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载语言版本失败");
      setSubtitleVersion("");
      setVersionSentences(null);
    }
  };

  // 根据播放进度自动滚动字幕列表：只滚动列表容器（避免带动页面导致视频被顶出视野），
  // 并让当前句上方最多保留 3 行字幕
  useEffect(() => {
    const container = subtitleListRef.current;
    const anchor = subtitleRowRefs.current[Math.max(0, currentIndex - 3)];
    if (!container || !anchor) return;
    const delta = anchor.getBoundingClientRect().top - container.getBoundingClientRect().top;
    container.scrollTo({ top: container.scrollTop + delta, behavior: "smooth" });
  }, [currentIndex]);
  const currentItem = items.find((i) => i.category === "interpretation" && i.sentence_index === originalIndex);

  const handleAsk = async () => {
    if (!lessonId || !question.trim() || !selectedProviderId || !selectedModelId) return;
    setQaLoading(true);
    setError("");
    try {
      const newItem = await interpretationApi.addQA(lessonId, {
        provider_id: selectedProviderId,
        model_id: selectedModelId,
        question: question.trim(),
        sentence_index: currentSentence != null ? originalIndex : undefined,
      });
      setItems((prev) => [...prev, newItem]);
      setQuestion("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "提问失败");
    } finally {
      setQaLoading(false);
    }
  };

  const openEditModal = (item: InterpretationItem) => {
    setEditingItem(item);
    setEditAnswer(item.answer);
    setEditModalOpen(true);
  };

  const handleEditSave = async () => {
    if (!lessonId || !editingItem) return;
    setEditSaving(true);
    setError("");
    try {
      await interpretationApi.updateItem(lessonId, editingItem.id, { answer: editAnswer });
      const res = await interpretationApi.listItems(lessonId);
      setItems(res.items ?? []);
      setEditModalOpen(false);
      setEditingItem(null);
      antMessage.success("已保存");
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setEditSaving(false);
    }
  };

  const handleDeleteItem = (item: InterpretationItem) => {
    if (!lessonId) return;
    Modal.confirm({
      title: "删除解读",
      content: "确定要删除这条解读吗？",
      okText: "删除",
      okType: "danger",
      cancelText: "取消",
      onOk: async () => {
        try {
          await interpretationApi.deleteItem(lessonId, item.id);
          const res = await interpretationApi.listItems(lessonId);
          setItems(res.items ?? []);
          antMessage.success("已删除");
        } catch (e) {
          setError(e instanceof Error ? e.message : "删除失败");
        }
      },
    });
  };

  const handleRegenerate = async (item: InterpretationItem) => {
    if (!lessonId || !selectedProviderId || !selectedModelId || item.sentence_index == null) {
      setError("请先选择大模型和模型");
      return;
    }
    setRegeneratingItemId(item.id);
    setError("");
    try {
      await interpretationApi.interpretSentence(lessonId, {
        provider_id: selectedProviderId,
        model_id: selectedModelId,
        sentence_index: item.sentence_index,
      });
      const res = await interpretationApi.listItems(lessonId);
      setItems(res.items ?? []);
      antMessage.success("已重新生成");
    } catch (e) {
      setError(e instanceof Error ? e.message : "重新生成失败");
    } finally {
      setRegeneratingItemId(null);
    }
  };

  // 当前句的解读与问答（items 已合并），按时间排序
  const currentTimelineEntries = items
    .filter(
      (i) =>
        (i.category === "interpretation" && i.sentence_index === originalIndex) ||
        (i.category === "qa" && (i.sentence_index == null || i.sentence_index === originalIndex))
    )
    .sort((a, b) => {
      const timeA = a.start_time ?? new Date(a.created_at).getTime() / 1000;
      const timeB = b.start_time ?? new Date(b.created_at).getTime() / 1000;
      return timeA - timeB;
    });

  if (loading || !lesson) {
    return (
      <div className="flex justify-center items-center min-h-[400px]">
        <Spin size="large" />
      </div>
    );
  }

  return (
    <div className="flex flex-col min-h-[calc(100vh-8rem)] space-y-4">
      <div className="flex justify-between items-center flex-shrink-0">
        <Button icon={<ArrowLeftOutlined />} onClick={() => navigate(`/courses/${lesson.course_id}`)}>
          返回课程
        </Button>
        <Title level={5} className="!mb-0">学习模式</Title>
      </div>

      {error && (
        <Alert message={error} type="error" showIcon closable onClose={() => setError("")} />
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 flex-1 min-h-0">
        <Card
          title="媒体与字幕"
          size="small"
          className="h-full flex flex-col"
          extra={
            versionOptions.length > 1 ? (
              <Select
                size="small"
                value={subtitleVersion}
                onChange={handleVersionChange}
                options={versionOptions}
                style={{ minWidth: 140 }}
              />
            ) : null
          }
          bodyStyle={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden" }}
        >
          <div className="flex-shrink-0 mb-2">
            {isVideo ? (
              <video
                ref={(el) => {
                  (mediaRef as React.MutableRefObject<HTMLVideoElement | null>).current = el;
                  setMediaMounted(!!el);
                }}
                src={fileApi.getStreamUrl(lesson!.media_file_id)}
                controls
                className="w-full rounded"
              />
            ) : (
              <audio
                ref={(el) => {
                  (mediaRef as React.MutableRefObject<HTMLAudioElement | null>).current = el;
                  setMediaMounted(!!el);
                }}
                src={fileApi.getStreamUrl(lesson!.media_file_id)}
                controls
                className="w-full"
              />
            )}
          </div>
          <div
            ref={subtitleListRef}
            style={{ maxHeight: "calc(100vh - 180px)" }}
            className="flex-1 min-h-0 overflow-y-auto border rounded p-2 bg-gray-50"
          >
            {displaySentences.map((s, i) => (
              <div
                key={i}
                ref={(el) => {
                  subtitleRowRefs.current[i] = el;
                }}
                role="button"
                tabIndex={0}
                className={`py-1 px-2 rounded cursor-pointer hover:bg-blue-50 transition-colors ${i === currentIndex ? "bg-blue-100" : ""}`}
                onClick={() => {
                  const el = mediaRef.current;
                  if (el) {
                    el.currentTime = s.time;
                    el.play().catch(() => {});
                  }
                }}
                onKeyDown={(e) => {
                  // 空格交给全局快捷键切换播放/暂停，这里只处理回车跳转
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  const el = mediaRef.current;
                  if (el) {
                    el.currentTime = s.time;
                    el.play().catch(() => {});
                  }
                }}
              >
                <Text type="secondary" className="text-xs">
                  {Math.floor(s.time / 60)}:{(s.time % 60).toFixed(1)}
                </Text>{" "}
                {s.text}
              </div>
            ))}
            {displaySentences.length === 0 && <Empty description="暂无字幕" />}
          </div>
        </Card>

        <Card title="解读与追问" size="small">
          {currentSentence && (
            <div className="mb-3 p-2 rounded bg-gray-50">
              <Text strong>当前句：</Text>
              {subtitleVersion && (
                <Text type="secondary" className="text-xs ml-2">
                  解读基于原文版本
                </Text>
              )}
              <div className="text-gray-700">{currentSentence.text}</div>
            </div>
          )}

          <div className="mb-2 flex gap-2 items-center">
            <Select
              value={selectedProviderId || undefined}
              onChange={(id) => {
                setSelectedProviderId(id);
                const p = providers.find((x) => x.id === id);
                setSelectedModelId(p?.models?.[0]?.id ?? "");
              }}
              options={providers.map((p) => ({ value: p.id, label: p.name }))}
              style={{ width: 140 }}
            />
            <Select
              value={selectedModelId || undefined}
              onChange={setSelectedModelId}
              options={(providers.find((p) => p.id === selectedProviderId)?.models ?? []).map((m) => ({
                value: m.id,
                label: m.name || m.id,
              }))}
              style={{ width: 160 }}
            />
          </div>
          <div className="flex gap-2 mb-4">
            <TextArea
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="输入追问..."
              rows={2}
              onPressEnter={(e) => {
                if (!e.shiftKey) {
                  e.preventDefault();
                  handleAsk();
                }
              }}
            />
            <Button type="primary" loading={qaLoading} onClick={handleAsk}>
              提问
            </Button>
          </div>

          <div className="text-gray-600 text-sm font-medium mb-2">当前句解读与追问（按时间排序）</div>
          <div className="overflow-y-auto space-y-2">
            {currentTimelineEntries.length === 0 ? (
              <Empty description={currentSentence ? "当前句暂无解读与追问" : "请播放或点击字幕选择当前句"} />
            ) : (
              currentTimelineEntries.map((entry) =>
                entry.category === "interpretation" ? (
                  <InterpretationBlock
                    key={`i-${entry.id}`}
                    item={entry}
                    isCurrentSentence={currentItem?.id === entry.id}
                    onEdit={openEditModal}
                    onDelete={handleDeleteItem}
                    onRegenerate={handleRegenerate}
                    regeneratingItemId={regeneratingItemId}
                    canRegenerate={!!(selectedProviderId && selectedModelId)}
                  />
                ) : (
                  <div key={`q-${entry.id}`} className="p-2 border rounded border-green-200 bg-green-50/50 text-sm">
                    <Text type="secondary">问：</Text>
                    <div>{entry.question}</div>
                    <Text type="secondary">答：</Text>
                    <div className="text-gray-700">{entry.answer}</div>
                  </div>
                )
              )
            )}
          </div>
        </Card>
      </div>

      <Modal
        title="编辑解读"
        open={editModalOpen}
        onCancel={() => {
          setEditModalOpen(false);
          setEditingItem(null);
        }}
        onOk={handleEditSave}
        confirmLoading={editSaving}
        okText="保存"
        cancelText="取消"
        width={640}
        destroyOnClose
      >
        {editingItem && (
          <div>
            <Text className="text-gray-600">解读内容</Text>
            <TextArea
              value={editAnswer}
              onChange={(e) => setEditAnswer(e.target.value)}
              rows={10}
              className="mt-1 w-full"
            />
          </div>
        )}
      </Modal>
    </div>
  );
}

function InterpretationBlock({
  item,
  isCurrentSentence,
  onEdit,
  onDelete,
  onRegenerate,
  regeneratingItemId,
  canRegenerate,
}: {
  item: InterpretationItem;
  isCurrentSentence: boolean;
  onEdit: (item: InterpretationItem) => void;
  onDelete: (item: InterpretationItem) => void;
  onRegenerate: (item: InterpretationItem) => void;
  regeneratingItemId: string | null;
  canRegenerate: boolean;
}) {
  const { think, markdown } = parseInterpretation(item.answer);
  const hasPrompt = !!(item.question && item.question.trim());
  return (
    <div className="p-2 border rounded text-sm">
      {hasPrompt && (
        <Collapse
          size="small"
          className="mb-2"
          defaultActiveKey={[]}
          items={[
            {
              key: "prompt",
              label: "发送给大模型的内容",
              children: (
                <pre className="text-xs text-gray-600 whitespace-pre-wrap bg-gray-50 p-2 rounded overflow-x-auto">
                  {item.question}
                </pre>
              ),
            },
          ]}
        />
      )}
      <div className="flex justify-between items-center mb-1">
        <Text type="secondary">解读</Text>
        <Space size="small">
          <Button type="link" size="small" icon={<EditOutlined />} onClick={() => onEdit(item)}>
            修改
          </Button>
          <Button type="link" size="small" danger icon={<DeleteOutlined />} onClick={() => onDelete(item)}>
            删除
          </Button>
          {isCurrentSentence && (
            <Button
              type="link"
              size="small"
              icon={<ReloadOutlined />}
              loading={regeneratingItemId === item.id}
              disabled={!canRegenerate}
              onClick={() => onRegenerate(item)}
            >
              重新生成
            </Button>
          )}
        </Space>
      </div>
      {think && (
        <Collapse
          size="small"
          className="mb-2"
          defaultActiveKey={[]}
          items={[
            {
              key: "think",
              label: "思考过程",
              children: (
                <div className="prose prose-sm max-w-none text-gray-600 text-xs">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{think}</ReactMarkdown>
                </div>
              ),
            },
          ]}
        />
      )}
      {markdown && (
        <div className="text-gray-700 mt-1 prose prose-sm max-w-none">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{markdown}</ReactMarkdown>
        </div>
      )}
      {!think && !markdown && <Text type="secondary">暂无内容</Text>}
    </div>
  );
}
