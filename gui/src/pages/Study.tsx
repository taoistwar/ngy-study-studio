import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  Modal,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
  message as antMessage,
} from "antd";
import { ArrowLeftOutlined, BulbOutlined, SendOutlined } from "@ant-design/icons";
import {
  fileApi,
  interpretationApi,
  lessonApi,
  llmApi,
  type InterpretationItem,
  type InterpretationSentence,
  type Lesson,
  type LlmProvider,
} from "@/services/api";
import { languageLabel, useLanguages } from "@/services/languages";
import { useAuthStore } from "@/stores";
import type { FileRecord } from "@/types";
import {
  EmptyHint,
  InterpretationBlock,
  QaBlock,
} from "@/components/course/InterpretationBlocks";

const { Title, Text } = Typography;
const { TextArea } = Input;

export default function Study() {
  const { lessonId } = useParams<{ lessonId: string }>();
  const navigate = useNavigate();
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement>(null);
  const subtitleListRef = useRef<HTMLDivElement | null>(null);
  const subtitleRowRefs = useRef<(HTMLDivElement | null)[]>([]);
  /** 媒体元素挂载后置为 true，确保 timeupdate 在 ref 就绪后再绑定 */
  const [mediaMounted, setMediaMounted] = useState(false);

  const languages = useLanguages();
  const permissions = useAuthStore((s) => s.user?.permissions ?? []);
  const defaultLanguage = useAuthStore((s) => s.user?.default_language ?? "zh");
  const can = (permission: string) => permissions.includes(permission);
  const canAsk = can("ask");
  const canInterpret = can("interpret");
  const canEdit = can("edit");

  const [lesson, setLesson] = useState<Lesson | null>(null);
  const [mediaFile, setMediaFile] = useState<FileRecord | null>(null);
  /** 当前所选语言版本的句子（空字符串表示原文） */
  const [sentences, setSentences] = useState<InterpretationSentence[]>([]);
  const [subtitleVersion, setSubtitleVersion] = useState("");
  /** 当前播放的音轨：空表示原声，否则是某个语言版本的配音 */
  const [audioVersion, setAudioVersion] = useState("");
  /** 配音版本的文件详情（需要判断是换轨视频还是纯音轨） */
  const [dubFiles, setDubFiles] = useState<{ [key: string]: FileRecord }>({});
  /** 切换音轨时记录播放位置，重挂载媒体后恢复 */
  const resumeRef = useRef<{ time: number; playing: boolean } | null>(null);
  const [items, setItems] = useState<InterpretationItem[]>([]);
  const [providers, setProviders] = useState<LlmProvider[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState("");
  const [selectedModelId, setSelectedModelId] = useState("");
  const [currentTime, setCurrentTime] = useState(0);
  const [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [qaLoading, setQaLoading] = useState(false);
  const [interpreting, setInterpreting] = useState(false);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<InterpretationItem | null>(null);
  const [editAnswer, setEditAnswer] = useState("");
  const [editSaving, setEditSaving] = useState(false);

  // 音轨选项：只有存在配音产物的语言版本才列出来
  const audioOptions = [
    { value: "", label: "原声" },
    ...(lesson?.versions ?? [])
      .filter((v) => (v.dub_file_ids?.length ?? 0) > 0)
      .map((v) => ({ value: v.language, label: `${languageLabel(languages, v.language)}配音` })),
  ];

  const dubVersion = (lesson?.versions ?? []).find(
    (v) => v.language === audioVersion && (v.dub_file_ids?.length ?? 0) > 0
  );
  const dubCandidates = (dubVersion?.dub_file_ids ?? [])
    .map((id) => dubFiles[id])
    .filter((file): file is FileRecord => Boolean(file));
  // 混音换轨视频优先（画面 + 背景音 + 配音），只有音轨时退回纯音频
  const dubPlayableFile =
    dubCandidates.find((file) => file.file_type === "video") ?? dubCandidates[0];
  const activeMedia = dubPlayableFile ?? mediaFile;
  const activeMediaId = activeMedia?.id ?? lesson?.media_file_id ?? "";
  const activeIsVideo =
    activeMedia?.file_type === "video" || (activeMedia?.mime_type || "").startsWith("video/");

  /** 当前解读/提问依据的语言版本；原文即课节自身语言 */
  const targetLanguage = subtitleVersion || lesson?.language || "";

  useEffect(() => {
    if (!lessonId) return;
    (async () => {
      setLoading(true);
      setError("");
      setSubtitleVersion("");
      setAudioVersion("");
      try {
        const [c, provRes] = await Promise.all([lessonApi.get(lessonId), llmApi.listProviders()]);
        setLesson(c);
        setProviders(provRes.providers ?? []);
        if ((provRes.providers?.length ?? 0) > 0) {
          setSelectedProviderId(provRes.providers![0].id);
          setSelectedModelId(provRes.providers![0].models?.[0]?.id ?? "");
        }
        setMediaFile(await fileApi.get(c.media_file_id));
        // 配音版本里可能有「混音换轨视频」和「纯配音音轨」两类文件，需要知道类型才能选播放源
        const dubIds = (c.versions ?? []).flatMap((v) => v.dub_file_ids ?? []);
        if (dubIds.length > 0) {
          const files = await Promise.all(dubIds.map((id) => fileApi.get(id).catch(() => null)));
          const map: { [key: string]: FileRecord } = {};
          files.forEach((file) => {
            if (file) map[file.id] = file;
          });
          setDubFiles(map);
        } else {
          setDubFiles({});
        }
        const [sentRes, itemsRes] = await Promise.all([
          interpretationApi.getSentences(lessonId),
          interpretationApi.listItems(lessonId, c.language ?? ""),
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

  // 随播放进度同步 currentTime，用于字幕/歌词自动切换（等媒体元素挂载后再绑定）
  useEffect(() => {
    const el = mediaRef.current;
    if (!el) return;
    const syncTime = () => setCurrentTime(el.currentTime);
    el.addEventListener("timeupdate", syncTime);
    el.addEventListener("seeked", syncTime);
    syncTime();
    return () => {
      el.removeEventListener("timeupdate", syncTime);
      el.removeEventListener("seeked", syncTime);
    };
  }, [mediaFile, lesson, mediaMounted]);

  // 空格键播放/暂停：焦点在输入控件、按钮、弹窗、折叠面板或媒体原生控件上时不拦截。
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
      if (el.paused) el.play().catch(() => {});
      else el.pause();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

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
  const currentIndex = indexAt(sentences);
  const currentSentence = sentences[currentIndex];

  const refreshItems = async () => {
    if (!lessonId) return;
    const res = await interpretationApi.listItems(lessonId, targetLanguage || undefined);
    setItems(res.items ?? []);
  };

  /** 切换语言版本：字幕与解读一起切，解读强制用该版本语言输出 */
  const handleVersionChange = async (language: string) => {
    if (!lessonId || !lesson) return;
    setSubtitleVersion(language);
    setError("");
    try {
      const [sentRes, itemsRes] = await Promise.all([
        interpretationApi.getSentences(lessonId, language || undefined),
        interpretationApi.listItems(lessonId, language || lesson.language || ""),
      ]);
      setSentences(sentRes.sentences ?? []);
      setItems(itemsRes.items ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载语言版本失败");
      setSubtitleVersion("");
    }
  };

  const handleAudioVersionChange = (language: string) => {
    const el = mediaRef.current;
    if (el) {
      resumeRef.current = { time: el.currentTime, playing: !el.paused };
    }
    setAudioVersion(language);
  };

  /** 换轨后媒体元素会重新挂载，恢复到切换前的播放位置和状态 */
  const handleMediaLoadedMetadata = () => {
    const el = mediaRef.current;
    const resume = resumeRef.current;
    resumeRef.current = null;
    if (!el || !resume) return;
    el.currentTime = Math.min(resume.time, el.duration || resume.time);
    if (resume.playing) void el.play().catch(() => {});
  };

  const seekToSubtitle = (time: number) => {
    const el = mediaRef.current;
    if (!el) return;
    const wasPlaying = !el.paused;
    el.currentTime = time;
    if (wasPlaying) el.play().catch(() => {});
  };

  // 根据播放进度自动滚动字幕列表：只滚动列表容器，当前句上方最多保留 3 行
  useEffect(() => {
    const container = subtitleListRef.current;
    const anchor = subtitleRowRefs.current[Math.max(0, currentIndex - 3)];
    if (!container || !anchor) return;
    const delta = anchor.getBoundingClientRect().top - container.getBoundingClientRect().top;
    container.scrollTo({ top: container.scrollTop + delta, behavior: "smooth" });
  }, [currentIndex]);

  const currentItem = items.find(
    (i) => i.category === "interpretation" && i.sentence_index === currentIndex && i.language === targetLanguage
  );
  const qaItems = items
    .filter(
      (i) =>
        i.category === "qa" &&
        i.language === targetLanguage &&
        (i.sentence_index == null || i.sentence_index === currentIndex)
    )
    .sort((a, b) => a.created_at.localeCompare(b.created_at));

  const handleAsk = async () => {
    if (!lessonId || !question.trim() || !selectedProviderId || !selectedModelId) return;
    setQaLoading(true);
    setError("");
    try {
      await interpretationApi.addQA(lessonId, {
        provider_id: selectedProviderId,
        model_id: selectedModelId,
        question: question.trim(),
        sentence_index: currentSentence != null ? currentIndex : undefined,
        language: targetLanguage,
      });
      setQuestion("");
      await refreshItems();
    } catch (e) {
      setError(e instanceof Error ? e.message : "提问失败");
    } finally {
      setQaLoading(false);
    }
  };

  const handleInterpret = async () => {
    if (!lessonId || !selectedProviderId || !selectedModelId) {
      setError("请先选择大模型和模型");
      return;
    }
    setInterpreting(true);
    setError("");
    try {
      await interpretationApi.interpretSentence(lessonId, {
        provider_id: selectedProviderId,
        model_id: selectedModelId,
        sentence_index: currentIndex,
        language: targetLanguage,
      });
      await refreshItems();
      antMessage.success(`已用${languageLabel(languages, targetLanguage)}生成解读`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "解读失败");
    } finally {
      setInterpreting(false);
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
      await refreshItems();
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
      title: item.category === "qa" ? "删除提问" : "删除解读",
      content: "确定要删除这一条吗？",
      okText: "删除",
      okType: "danger",
      cancelText: "取消",
      onOk: async () => {
        try {
          await interpretationApi.deleteItem(lessonId, item.id);
          await refreshItems();
          antMessage.success("已删除");
        } catch (e) {
          setError(e instanceof Error ? e.message : "删除失败");
        }
      },
    });
  };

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
        <Title level={5} className="!mb-0">
          学习模式
        </Title>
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
            audioOptions.length > 1 || versionOptions.length > 1 ? (
              <Space size={6} align="center">
                {audioOptions.length > 1 && (
                  <Space size={2}>
                    <Text type="secondary" className="text-xs">
                      音轨
                    </Text>
                    <Select
                      size="small"
                      value={audioVersion}
                      onChange={handleAudioVersionChange}
                      options={audioOptions}
                      style={{ minWidth: 118 }}
                    />
                  </Space>
                )}
                {versionOptions.length > 1 && (
                  <Space size={2}>
                    <Text type="secondary" className="text-xs">
                      字幕
                    </Text>
                    <Select
                      size="small"
                      value={subtitleVersion}
                      onChange={handleVersionChange}
                      options={versionOptions}
                      style={{ minWidth: 118 }}
                    />
                  </Space>
                )}
              </Space>
            ) : null
          }
          bodyStyle={{
            display: "flex",
            flexDirection: "column",
            flex: 1,
            minHeight: 0,
            overflow: "hidden",
          }}
        >
          <div className="flex-shrink-0 mb-2">
            {activeIsVideo ? (
              <video
                key={activeMediaId}
                ref={(el) => {
                  (mediaRef as React.MutableRefObject<HTMLVideoElement | null>).current = el;
                  setMediaMounted(!!el);
                }}
                src={fileApi.getStreamUrl(activeMediaId)}
                controls
                onLoadedMetadata={handleMediaLoadedMetadata}
                className="w-full rounded"
              />
            ) : (
              <audio
                key={activeMediaId}
                ref={(el) => {
                  (mediaRef as React.MutableRefObject<HTMLAudioElement | null>).current = el;
                  setMediaMounted(!!el);
                }}
                src={fileApi.getStreamUrl(activeMediaId)}
                controls
                onLoadedMetadata={handleMediaLoadedMetadata}
                className="w-full"
              />
            )}
          </div>
          <div
            ref={subtitleListRef}
            style={{ maxHeight: "calc(100vh - 180px)" }}
            className="flex-1 min-h-0 overflow-y-auto border rounded p-2 bg-gray-50"
          >
            {sentences.map((s, i) => (
              <div
                key={i}
                ref={(el) => {
                  subtitleRowRefs.current[i] = el;
                }}
                role="button"
                tabIndex={0}
                className={`py-1 px-2 rounded cursor-pointer hover:bg-blue-50 transition-colors ${
                  i === currentIndex ? "bg-blue-100" : ""
                }`}
                onClick={() => seekToSubtitle(s.time)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  seekToSubtitle(s.time);
                }}
              >
                <Text type="secondary" className="text-xs">
                  {Math.floor(s.time / 60)}:{(s.time % 60).toFixed(1)}
                </Text>{" "}
                {s.text}
              </div>
            ))}
            {sentences.length === 0 && <Empty description="暂无字幕" />}
          </div>
        </Card>

        <Card
          title="解读与提问"
          size="small"
          extra={
            <Tag color="blue">{languageLabel(languages, targetLanguage) || "原文"}</Tag>
          }
          bodyStyle={{ maxHeight: "calc(100vh - 140px)", overflowY: "auto" }}
        >
          {currentSentence ? (
            <div className="mb-3 p-2 rounded bg-gray-50">
              <Text strong>当前句：</Text>
              <div className="text-gray-700">{currentSentence.text}</div>
            </div>
          ) : (
            <Alert
              className="mb-3"
              type="info"
              showIcon
              message="当前语言版本没有字幕/歌词，请先为该版本生成字幕"
            />
          )}

          {!canAsk && !canInterpret && (
            <Alert
              className="mb-3"
              type="info"
              showIcon
              message="当前账号为只读权限"
              description="普通用户只能查看课程、字幕与已有解读，提问需要「高级用户」及以上。"
            />
          )}

          {(canAsk || canInterpret) && (
            <div className="mb-3 flex flex-wrap gap-2 items-center">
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
                options={(providers.find((p) => p.id === selectedProviderId)?.models ?? []).map(
                  (m) => ({ value: m.id, label: m.name || m.id })
                )}
                style={{ width: 160 }}
              />
              {canInterpret && (
                <Button
                  type="primary"
                  icon={<BulbOutlined />}
                  loading={interpreting}
                  disabled={!currentSentence || !selectedProviderId || !selectedModelId}
                  onClick={handleInterpret}
                >
                  {currentItem ? "重新解读本句" : "解读本句"}
                </Button>
              )}
            </div>
          )}

          {canAsk && (
            <div className="mb-4">
              <div className="flex gap-2">
                <TextArea
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder={`用${languageLabel(languages, defaultLanguage) || "默认语言"}提问，也可以直接写中文`}
                  rows={2}
                  onPressEnter={(e) => {
                    if (!e.shiftKey) {
                      e.preventDefault();
                      handleAsk();
                    }
                  }}
                />
                <Button
                  type="primary"
                  icon={<SendOutlined />}
                  loading={qaLoading}
                  disabled={!question.trim() || !selectedProviderId || !selectedModelId}
                  onClick={handleAsk}
                >
                  提问
                </Button>
              </div>
              <Text type="secondary" className="text-xs">
                回答语言：{languageLabel(languages, defaultLanguage) || defaultLanguage}
                （取账号默认语言，可在右上角账号设置里修改）
              </Text>
            </div>
          )}

          <div className="text-gray-600 text-sm font-medium mb-2">逐句解读</div>
          <div className="mb-4">
            {currentItem ? (
              <InterpretationBlock
                item={currentItem}
                languageLabel={languageLabel(languages, targetLanguage)}
                canEdit={canEdit}
                canRegenerate={canInterpret}
                regenerating={interpreting}
                onEdit={openEditModal}
                onDelete={handleDeleteItem}
                onRegenerate={() => handleInterpret()}
              />
            ) : (
              <EmptyHint
                text={
                  canInterpret
                    ? "当前句还没有解读，点上方「解读本句」生成"
                    : "当前句还没有解读，解读由管理员/系统管理员执行"
                }
              />
            )}
          </div>

          <div className="text-gray-600 text-sm font-medium mb-2">
            我的提问{qaItems.length > 0 ? `（${qaItems.length}）` : ""}
          </div>
          <div className="space-y-2">
            {qaItems.length === 0 ? (
              <EmptyHint text="当前句还没有提问" />
            ) : (
              qaItems.map((entry) => <QaBlock key={entry.id} item={entry} />)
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
