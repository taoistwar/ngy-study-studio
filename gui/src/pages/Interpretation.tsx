import { useState, useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Card,
  Button,
  Typography,
  Select,
  Table,
  Alert,
  Spin,
  Empty,
  Tag,
} from "antd";
import { PlayCircleOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import {
  courseApi,
  lessonApi,
  llmApi,
  interpretationApi,
  type Course,
  type Lesson,
  type LlmProvider,
  type InterpretationSentence,
  type InterpretationItem,
} from "@/services/api";
import { languageLabel, useLanguages } from "@/services/languages";
import { useAuthStore } from "@/stores";

const { Title, Paragraph, Text } = Typography;

const INTERPRETATION_STORAGE_KEY = "interpretation_selection";

// 课程/课节可能上万，下拉框走远程搜索，一次只取一页
const PICKER_PAGE_SIZE = 50;
const PICKER_SEARCH_DEBOUNCE_MS = 300;

type StoredSelection = {
  courseId: string | null;
  lessonId: string | null;
  providerId: string;
  modelId: string;
};

function getStoredSelection(): StoredSelection {
  try {
    const raw = localStorage.getItem(INTERPRETATION_STORAGE_KEY);
    if (!raw) return { courseId: null, lessonId: null, providerId: "", modelId: "" };
    const parsed = JSON.parse(raw) as StoredSelection;
    return {
      courseId: parsed?.courseId ?? null,
      lessonId: parsed?.lessonId ?? null,
      providerId: typeof parsed?.providerId === "string" ? parsed.providerId : "",
      modelId: typeof parsed?.modelId === "string" ? parsed.modelId : "",
    };
  } catch {
    return { courseId: null, lessonId: null, providerId: "", modelId: "" };
  }
}

function setStoredSelection(sel: StoredSelection) {
  try {
    localStorage.setItem(INTERPRETATION_STORAGE_KEY, JSON.stringify(sel));
  } catch {
    // ignore
  }
}

export default function Interpretation() {
  const navigate = useNavigate();
  const languages = useLanguages();
  const permissions = useAuthStore((s) => s.user?.permissions ?? []);
  const canInterpret = permissions.includes("interpret");
  const [searchParams] = useSearchParams();
  const lessonIdFromUrl = searchParams.get("lessonId");
  const [initialStored] = useState(getStoredSelection);
  const [courses, setCourses] = useState<Course[]>([]);
  const [coursesLoading, setCoursesLoading] = useState(false);
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(initialStored.courseId);
  // 选中的课程可能不在当前搜索结果里，单独留一份用于回显名称
  const [selectedCourseOption, setSelectedCourseOption] = useState<{ id: string; name: string } | null>(null);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [lessonsLoading, setLessonsLoading] = useState(false);
  const [selectedLesson, setSelectedLesson] = useState<Lesson | null>(null);
  /** 要解读的语言版本；空字符串表示原文 */
  const [language, setLanguage] = useState("");
  const [sentences, setSentences] = useState<InterpretationSentence[]>([]);
  const [items, setItems] = useState<InterpretationItem[]>([]);
  const [providers, setProviders] = useState<LlmProvider[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState<string>(initialStored.providerId);
  const [selectedModelId, setSelectedModelId] = useState<string>(initialStored.modelId);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [interpretingIndex, setInterpretingIndex] = useState<number | null>(null);
  const [sequentialInterpreting, setSequentialInterpreting] = useState(false);
  const [sequentialProgress, setSequentialProgress] = useState<number | null>(null);
  const sequentialCancelRef = useRef(false);
  const pendingLessonIdRef = useRef<string | null>(initialStored.lessonId);
  const courseSearchTimerRef = useRef<number | undefined>(undefined);
  const lessonSearchTimerRef = useRef<number | undefined>(undefined);

  // 课程下拉：远程搜索，首屏只取一页，输入时按关键词查
  const fetchCourses = async (search?: string) => {
    setCoursesLoading(true);
    try {
      const res = await courseApi.list({
        page: 1,
        page_size: PICKER_PAGE_SIZE,
        search: search?.trim() || undefined,
      });
      setCourses(res.items ?? []);
    } catch {
      setError("加载课程失败");
    } finally {
      setCoursesLoading(false);
    }
  };

  // 课节下拉：限定在当前课程内远程搜索
  const fetchLessons = async (courseId: string, search?: string) => {
    setLessonsLoading(true);
    try {
      const res = await lessonApi.listByCourse(courseId, undefined, {
        page: 1,
        page_size: PICKER_PAGE_SIZE,
        search: search?.trim() || undefined,
      });
      setLessons(res.items ?? []);
    } catch {
      setError("加载课节列表失败");
    } finally {
      setLessonsLoading(false);
    }
  };

  const handleCourseSearch = (value: string) => {
    window.clearTimeout(courseSearchTimerRef.current);
    courseSearchTimerRef.current = window.setTimeout(() => {
      void fetchCourses(value);
    }, PICKER_SEARCH_DEBOUNCE_MS);
  };

  const handleLessonSearch = (value: string) => {
    if (!selectedCourseId) return;
    window.clearTimeout(lessonSearchTimerRef.current);
    lessonSearchTimerRef.current = window.setTimeout(() => {
      void fetchLessons(selectedCourseId, value);
    }, PICKER_SEARCH_DEBOUNCE_MS);
  };

  const loadProviders = async () => {
    try {
      const res = await llmApi.listProviders();
      const list = res.providers ?? [];
      setProviders(list);
      if (list.length === 0) return;
      const hasValidProvider = list.some((p) => p.id === selectedProviderId);
      if (!hasValidProvider) {
        setSelectedProviderId(list[0].id);
        setSelectedModelId(list[0].models?.[0]?.id ?? "");
        return;
      }
      const currentProvider = list.find((p) => p.id === selectedProviderId);
      const models = currentProvider?.models ?? [];
      const hasValidModel = models.some((m) => m.id === selectedModelId);
      if (!hasValidModel) setSelectedModelId(models[0]?.id ?? "");
    } catch {
      setError("加载大模型列表失败");
    }
  };

  useEffect(() => {
    void fetchCourses();
    loadProviders();
    // 只恢复了课程（没恢复课节）时，补一次查询用于回显名称
    if (initialStored.courseId && !initialStored.lessonId && !lessonIdFromUrl) {
      courseApi
        .get(initialStored.courseId)
        .then((c) => setSelectedCourseOption({ id: c.id, name: c.name }))
        .catch(() => null);
    }
  }, []);

  // URL 参数 / localStorage 里的课节按 id 直接拉取，不依赖下拉列表内容
  useEffect(() => {
    const targetId = lessonIdFromUrl ?? pendingLessonIdRef.current;
    if (!targetId) return;
    pendingLessonIdRef.current = null;
    (async () => {
      try {
        const lesson = await lessonApi.get(targetId);
        setSelectedLesson(lesson);
        setLanguage("");
        setSelectedCourseId(lesson.course_id);
        const course = await courseApi.get(lesson.course_id).catch(() => null);
        setSelectedCourseOption(course ? { id: course.id, name: course.name } : null);
      } catch (e) {
        // 只有从 URL 明确指定课节时才提示，localStorage 里的旧课节可能已被删除
        if (lessonIdFromUrl) setError(e instanceof Error ? e.message : "加载课节失败");
      }
    })();
  }, [lessonIdFromUrl]);

  useEffect(() => {
    if (!selectedCourseId) {
      setLessons([]);
      return;
    }
    void fetchLessons(selectedCourseId);
  }, [selectedCourseId]);

  useEffect(() => {
    if (!selectedLesson) {
      setSentences([]);
      setItems([]);
      return;
    }
    setLoading(true);
    setError("");
    (async () => {
      try {
        const [sentRes, itemsRes] = await Promise.all([
          interpretationApi.getSentences(selectedLesson.id, language || undefined),
          interpretationApi.listItems(
            selectedLesson.id,
            language || selectedLesson.language || ""
          ),
        ]);
        setSentences(sentRes.sentences ?? []);
        setItems(itemsRes.items ?? []);
      } catch (e) {
        setError(e instanceof Error ? e.message : "加载课节数据失败");
      } finally {
        setLoading(false);
      }
    })();
  }, [selectedLesson?.id, language]);

  // 持久化选择状态，刷新后恢复
  useEffect(() => {
    setStoredSelection({
      courseId: selectedCourseId,
      lessonId: selectedLesson?.id ?? null,
      providerId: selectedProviderId,
      modelId: selectedModelId,
    });
  }, [selectedCourseId, selectedLesson?.id, selectedProviderId, selectedModelId]);

  const currentProvider = providers.find((p) => p.id === selectedProviderId);
  const modelOptions = (currentProvider?.models ?? []).map((m) => ({ value: m.id, label: m.name || m.id }));

  const originalLanguage = selectedLesson?.language ?? null;
  /** 解读强制用该版本的语言输出 */
  const targetLanguage = language || originalLanguage || "";
  const versionOptions = [
    {
      value: "",
      label: `原文${originalLanguage ? `（${languageLabel(languages, originalLanguage)}）` : ""}`,
    },
    ...(selectedLesson?.versions ?? [])
      .filter(
        (v) =>
          v.language !== originalLanguage &&
          (v.subtitle_file_ids.length > 0 || v.lyrics_file_ids.length > 0)
      )
      .map((v) => ({ value: v.language, label: languageLabel(languages, v.language) })),
  ];

  // 下拉选项 = 当前搜索结果 + 已选项（已选项可能不在搜索结果里，需要保留以回显名称）
  const courseOptions = courses.map((c) => ({ value: c.id, label: c.name }));
  if (selectedCourseOption && !courses.some((c) => c.id === selectedCourseOption.id)) {
    courseOptions.unshift({ value: selectedCourseOption.id, label: selectedCourseOption.name });
  }

  const lessonOptions = lessons.map((l) => ({ value: l.id, label: l.name }));
  if (selectedLesson && !lessons.some((l) => l.id === selectedLesson.id)) {
    lessonOptions.unshift({ value: selectedLesson.id, label: selectedLesson.name });
  }

  const handleInterpretOne = async (index: number) => {
    if (!selectedLesson || !selectedProviderId || !selectedModelId) {
      setError("请选择大模型和模型");
      return;
    }
    setInterpretingIndex(index);
    setError("");
    try {
      await interpretationApi.interpretSentence(selectedLesson.id, {
        provider_id: selectedProviderId,
        model_id: selectedModelId,
        sentence_index: index,
        language: targetLanguage,
      });
      const res = await interpretationApi.listItems(selectedLesson.id);
      setItems(res.items ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "解读失败");
    } finally {
      setInterpretingIndex(null);
    }
  };

  const handleSequentialInterpret = async () => {
    if (!selectedLesson || !selectedProviderId || !selectedModelId || sentences.length === 0) {
      setError("请选择大模型和模型");
      return;
    }
    setSequentialInterpreting(true);
    setSequentialProgress(0);
    sequentialCancelRef.current = false;
    setError("");
    let currentItems = [...items];
    try {
      for (let i = 0; i < sentences.length; i++) {
        if (sequentialCancelRef.current) break;
        if (currentItems.some((it) => it.category === "interpretation" && it.sentence_index === i)) continue;
        setSequentialProgress(i);
        setInterpretingIndex(i);
        try {
          await interpretationApi.interpretSentence(selectedLesson.id, {
            provider_id: selectedProviderId,
            model_id: selectedModelId,
            sentence_index: i,
            language: targetLanguage,
          });
          const res = await interpretationApi.listItems(selectedLesson.id);
          currentItems = res.items ?? [];
          setItems(currentItems);
        } catch (e) {
          setError(e instanceof Error ? e.message : "解读失败");
          break;
        } finally {
          setInterpretingIndex(null);
        }
      }
    } finally {
      setSequentialInterpreting(false);
      setSequentialProgress(null);
    }
  };

  const getItemByIndex = (index: number) =>
    items.find(
      (i) =>
        i.category === "interpretation" &&
        i.sentence_index === index &&
        i.language === targetLanguage
    );

  const sentenceColumns: ColumnsType<InterpretationSentence & { interpretation?: string }> = [
    { title: "序号", dataIndex: "index", key: "index", width: 70 },
    { title: "时间", key: "time", width: 90, render: (_, r) => `${Math.floor(r.time / 60)}:${(r.time % 60).toFixed(1)}` },
    { title: "句子", dataIndex: "text", key: "text", ellipsis: true },
    {
      title: "解读",
      key: "interpretation",
      render: (_, r) => {
        const it = getItemByIndex(r.index);
        return it ? <Text type="secondary">{it.answer?.slice(0, 80)}…</Text> : "-";
      },
    },
    {
      title: "操作",
      key: "action",
      width: 120,
      render: (_, r) => {
        if (!canInterpret) return <Text type="secondary">只读</Text>;
        const has = !!getItemByIndex(r.index);
        return (
          <Button
            type="link"
            size="small"
            loading={interpretingIndex === r.index}
            disabled={!selectedProviderId || !selectedModelId}
            onClick={() => handleInterpretOne(r.index)}
          >
            {has ? "重新解读" : "解读"}
          </Button>
        );
      },
    },
  ];

  return (
    <div className="space-y-6">
      <div>
        <Title level={4}>解读功能</Title>
        <Paragraph type="secondary">
          选择课节与语言版本后逐句解读：解读强制使用该版本的语言（中文版出中文、英语版出英文）。
          学习模式里可以查看逐句解读、发提问。
        </Paragraph>
      </div>

      {error && (
        <Alert message={error} type="error" showIcon closable onClose={() => setError("")} />
      )}

      <Card title="选择课节">
        <div className="flex flex-wrap gap-4 items-start">
          <div className="flex flex-col gap-2">
            <Text className="text-gray-600">课程</Text>
            <Select
              placeholder="搜索或选择课程"
              allowClear
              showSearch
              filterOption={false}
              loading={coursesLoading}
              value={selectedCourseId ?? undefined}
              onChange={(id) => {
                const opt = courseOptions.find((o) => o.value === id);
                setSelectedCourseId(id ?? null);
                setSelectedCourseOption(id ? { id, name: opt?.label ?? id } : null);
                setSelectedLesson(null);
              }}
              onSearch={handleCourseSearch}
              options={courseOptions}
              notFoundContent={coursesLoading ? <Spin size="small" /> : undefined}
              style={{ width: 200 }}
            />
          </div>
          {selectedCourseId && (
            <div className="flex flex-col gap-2" style={{ width: 280 }}>
              <Text className="text-gray-600">课节</Text>
              <Select
                placeholder="输入课节名称搜索"
                allowClear
                showSearch
                filterOption={false}
                loading={lessonsLoading}
                value={selectedLesson?.id ?? undefined}
                onChange={(id) => {
                  if (!id) {
                    setSelectedLesson(null);
                    return;
                  }
                  // 换课节后语言版本要重选：不同课节的版本集合不一样
                  setLanguage("");
                  setSelectedLesson(
                    lessons.find((l) => l.id === id) ?? (selectedLesson?.id === id ? selectedLesson : null)
                  );
                }}
                onSearch={handleLessonSearch}
                options={lessonOptions}
                notFoundContent={lessonsLoading ? <Spin size="small" /> : undefined}
                style={{ width: "100%" }}
              />
            </div>
          )}
        </div>
      </Card>

      {selectedLesson && (
        <Card
          title="逐句解读"
          extra={
            <Button
              type="primary"
              icon={<PlayCircleOutlined />}
              onClick={() => navigate(`/study/${selectedLesson.id}`)}
            >
              进入学习模式
            </Button>
          }
        >
          {!canInterpret && (
            <Alert
              className="mb-4"
              type="info"
              showIcon
              message="当前账号只能查看解读结果"
              description="逐句解读、顺序解读与重新生成需要系统管理员及以上权限；高级用户可以在学习模式里提问。"
            />
          )}
          <div className="mb-4 flex flex-wrap gap-4 items-center">
            <span className="text-gray-600">语言版本：</span>
            <Select
              value={language}
              onChange={setLanguage}
              options={versionOptions}
              style={{ width: 180 }}
            />
            {canInterpret && (
              <>
                <span className="text-gray-600">大模型：</span>
                <Select
                  value={selectedProviderId || undefined}
                  onChange={(id) => {
                    setSelectedProviderId(id);
                    const p = providers.find((x) => x.id === id);
                    const models = p?.models ?? [];
                    setSelectedModelId(models[0]?.id ?? "");
                  }}
                  options={providers.map((p) => ({ value: p.id, label: p.name }))}
                  style={{ width: 180 }}
                />
                <Select
                  value={selectedModelId || undefined}
                  onChange={setSelectedModelId}
                  options={modelOptions}
                  style={{ width: 220 }}
                />
                {sequentialInterpreting ? (
                  <>
                    <Button onClick={() => { sequentialCancelRef.current = true; }}>
                      取消
                    </Button>
                    {sequentialProgress !== null && (
                      <Text type="secondary">
                        正在解读 {sequentialProgress + 1}/{sentences.length}
                      </Text>
                    )}
                  </>
                ) : (
                  <Button
                    type="primary"
                    onClick={handleSequentialInterpret}
                    disabled={!selectedProviderId || !selectedModelId || sentences.length === 0}
                  >
                    顺序解读
                  </Button>
                )}
              </>
            )}
            <Tag color="blue">
              解读语言：{languageLabel(languages, targetLanguage) || "原文"}
            </Tag>
          </div>
          {loading ? (
            <Spin />
          ) : sentences.length === 0 ? (
            <Empty description="暂无句子（请检查课节的字幕/歌词文件）" />
          ) : (
            <Table
              rowKey="index"
              columns={sentenceColumns}
              dataSource={sentences}
              pagination={{ pageSize: 10 }}
              size="small"
            />
          )}
        </Card>
      )}
    </div>
  );
}
