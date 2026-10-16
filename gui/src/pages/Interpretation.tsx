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
} from "antd";
import { PlayCircleOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import {
  courseSetApi,
  courseApi,
  llmApi,
  interpretationApi,
  type CourseSet,
  type Course,
  type LlmProvider,
  type InterpretationSentence,
  type InterpretationItem,
} from "@/services/api";

const { Title, Paragraph, Text } = Typography;

const INTERPRETATION_STORAGE_KEY = "interpretation_selection";

// 课程集/课程可能上万，下拉框走远程搜索，一次只取一页
const PICKER_PAGE_SIZE = 50;
const PICKER_SEARCH_DEBOUNCE_MS = 300;

type StoredSelection = {
  setId: string | null;
  courseId: string | null;
  providerId: string;
  modelId: string;
};

function getStoredSelection(): StoredSelection {
  try {
    const raw = localStorage.getItem(INTERPRETATION_STORAGE_KEY);
    if (!raw) return { setId: null, courseId: null, providerId: "", modelId: "" };
    const parsed = JSON.parse(raw) as StoredSelection;
    return {
      setId: parsed?.setId ?? null,
      courseId: parsed?.courseId ?? null,
      providerId: typeof parsed?.providerId === "string" ? parsed.providerId : "",
      modelId: typeof parsed?.modelId === "string" ? parsed.modelId : "",
    };
  } catch {
    return { setId: null, courseId: null, providerId: "", modelId: "" };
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
  const [searchParams] = useSearchParams();
  const courseIdFromUrl = searchParams.get("courseId");
  const [initialStored] = useState(getStoredSelection);
  const [courseSets, setCourseSets] = useState<CourseSet[]>([]);
  const [courseSetsLoading, setCourseSetsLoading] = useState(false);
  const [selectedSetId, setSelectedSetId] = useState<string | null>(initialStored.setId);
  // 选中的课程集可能不在当前搜索结果里，单独留一份用于回显名称
  const [selectedSetOption, setSelectedSetOption] = useState<{ id: string; name: string } | null>(null);
  const [courses, setCourses] = useState<Course[]>([]);
  const [coursesLoading, setCoursesLoading] = useState(false);
  const [selectedCourse, setSelectedCourse] = useState<Course | null>(null);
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
  const pendingCourseIdRef = useRef<string | null>(initialStored.courseId);
  const courseSetSearchTimerRef = useRef<number | undefined>(undefined);
  const courseSearchTimerRef = useRef<number | undefined>(undefined);

  // 课程集下拉：远程搜索，首屏只取一页，输入时按关键词查
  const fetchCourseSets = async (search?: string) => {
    setCourseSetsLoading(true);
    try {
      const res = await courseSetApi.list({
        page: 1,
        page_size: PICKER_PAGE_SIZE,
        search: search?.trim() || undefined,
      });
      setCourseSets(res.items ?? []);
    } catch {
      setError("加载课程集失败");
    } finally {
      setCourseSetsLoading(false);
    }
  };

  // 课程下拉：限定在当前课程集内远程搜索
  const fetchCourses = async (setId: string, search?: string) => {
    setCoursesLoading(true);
    try {
      const res = await courseApi.listBySet(setId, undefined, {
        page: 1,
        page_size: PICKER_PAGE_SIZE,
        search: search?.trim() || undefined,
      });
      setCourses(res.items ?? []);
    } catch {
      setError("加载课程列表失败");
    } finally {
      setCoursesLoading(false);
    }
  };

  const handleCourseSetSearch = (value: string) => {
    window.clearTimeout(courseSetSearchTimerRef.current);
    courseSetSearchTimerRef.current = window.setTimeout(() => {
      void fetchCourseSets(value);
    }, PICKER_SEARCH_DEBOUNCE_MS);
  };

  const handleCourseSearch = (value: string) => {
    if (!selectedSetId) return;
    window.clearTimeout(courseSearchTimerRef.current);
    courseSearchTimerRef.current = window.setTimeout(() => {
      void fetchCourses(selectedSetId, value);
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
    void fetchCourseSets();
    loadProviders();
    // 只恢复了课程集（没恢复课程）时，补一次查询用于回显名称
    if (initialStored.setId && !initialStored.courseId && !courseIdFromUrl) {
      courseSetApi
        .get(initialStored.setId)
        .then((set) => setSelectedSetOption({ id: set.id, name: set.name }))
        .catch(() => null);
    }
  }, []);

  // URL 参数 / localStorage 里的课程按 id 直接拉取，不依赖下拉列表内容
  useEffect(() => {
    const targetId = courseIdFromUrl ?? pendingCourseIdRef.current;
    if (!targetId) return;
    pendingCourseIdRef.current = null;
    (async () => {
      try {
        const course = await courseApi.get(targetId);
        setSelectedCourse(course);
        setSelectedSetId(course.course_set_id);
        const set = await courseSetApi.get(course.course_set_id).catch(() => null);
        setSelectedSetOption(set ? { id: set.id, name: set.name } : null);
      } catch (e) {
        // 只有从 URL 明确指定课程时才提示，localStorage 里的旧课程可能已被删除
        if (courseIdFromUrl) setError(e instanceof Error ? e.message : "加载课程失败");
      }
    })();
  }, [courseIdFromUrl]);

  useEffect(() => {
    if (!selectedSetId) {
      setCourses([]);
      return;
    }
    void fetchCourses(selectedSetId);
  }, [selectedSetId]);

  useEffect(() => {
    if (!selectedCourse) {
      setSentences([]);
      setItems([]);
      return;
    }
    setLoading(true);
    setError("");
    (async () => {
      try {
        const [sentRes, itemsRes] = await Promise.all([
          interpretationApi.getSentences(selectedCourse.id),
          interpretationApi.listItems(selectedCourse.id),
        ]);
        setSentences(sentRes.sentences ?? []);
        setItems(itemsRes.items ?? []);
      } catch (e) {
        setError(e instanceof Error ? e.message : "加载课程数据失败");
      } finally {
        setLoading(false);
      }
    })();
  }, [selectedCourse?.id]);

  // 持久化选择状态，刷新后恢复
  useEffect(() => {
    setStoredSelection({
      setId: selectedSetId,
      courseId: selectedCourse?.id ?? null,
      providerId: selectedProviderId,
      modelId: selectedModelId,
    });
  }, [selectedSetId, selectedCourse?.id, selectedProviderId, selectedModelId]);

  const currentProvider = providers.find((p) => p.id === selectedProviderId);
  const modelOptions = (currentProvider?.models ?? []).map((m) => ({ value: m.id, label: m.name || m.id }));

  // 下拉选项 = 当前搜索结果 + 已选项（已选项可能不在搜索结果里，需要保留以回显名称）
  const courseSetOptions = courseSets.map((s) => ({ value: s.id, label: s.name }));
  if (selectedSetOption && !courseSets.some((s) => s.id === selectedSetOption.id)) {
    courseSetOptions.unshift({ value: selectedSetOption.id, label: selectedSetOption.name });
  }

  const courseOptions = courses.map((c) => ({ value: c.id, label: c.name }));
  if (selectedCourse && !courses.some((c) => c.id === selectedCourse.id)) {
    courseOptions.unshift({ value: selectedCourse.id, label: selectedCourse.name });
  }

  const handleInterpretOne = async (index: number) => {
    if (!selectedCourse || !selectedProviderId || !selectedModelId) {
      setError("请选择大模型和模型");
      return;
    }
    setInterpretingIndex(index);
    setError("");
    try {
      await interpretationApi.interpretSentence(selectedCourse.id, {
        provider_id: selectedProviderId,
        model_id: selectedModelId,
        sentence_index: index,
      });
      const res = await interpretationApi.listItems(selectedCourse.id);
      setItems(res.items ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "解读失败");
    } finally {
      setInterpretingIndex(null);
    }
  };

  const handleSequentialInterpret = async () => {
    if (!selectedCourse || !selectedProviderId || !selectedModelId || sentences.length === 0) {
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
          await interpretationApi.interpretSentence(selectedCourse.id, {
            provider_id: selectedProviderId,
            model_id: selectedModelId,
            sentence_index: i,
          });
          const res = await interpretationApi.listItems(selectedCourse.id);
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
    items.find((i) => i.category === "interpretation" && i.sentence_index === index);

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
          从课程中选择一个课程进行解读；使用大模型逐句解读，并在学习模式中查看与追问。
        </Paragraph>
      </div>

      {error && (
        <Alert message={error} type="error" showIcon closable onClose={() => setError("")} />
      )}

      <Card title="选择课程">
        <div className="flex flex-wrap gap-4 items-start">
          <div className="flex flex-col gap-2">
            <Text className="text-gray-600">课程集</Text>
            <Select
              placeholder="搜索或选择课程集"
              allowClear
              showSearch
              filterOption={false}
              loading={courseSetsLoading}
              value={selectedSetId ?? undefined}
              onChange={(id) => {
                const opt = courseSetOptions.find((o) => o.value === id);
                setSelectedSetId(id ?? null);
                setSelectedSetOption(id ? { id, name: opt?.label ?? id } : null);
                setSelectedCourse(null);
              }}
              onSearch={handleCourseSetSearch}
              options={courseSetOptions}
              notFoundContent={courseSetsLoading ? <Spin size="small" /> : undefined}
              style={{ width: 200 }}
            />
          </div>
          {selectedSetId && (
            <div className="flex flex-col gap-2" style={{ width: 280 }}>
              <Text className="text-gray-600">课程</Text>
              <Select
                placeholder="输入课程名称搜索"
                allowClear
                showSearch
                filterOption={false}
                loading={coursesLoading}
                value={selectedCourse?.id ?? undefined}
                onChange={(id) => {
                  if (!id) {
                    setSelectedCourse(null);
                    return;
                  }
                  setSelectedCourse(
                    courses.find((c) => c.id === id) ?? (selectedCourse?.id === id ? selectedCourse : null)
                  );
                }}
                onSearch={handleCourseSearch}
                options={courseOptions}
                notFoundContent={coursesLoading ? <Spin size="small" /> : undefined}
                style={{ width: "100%" }}
              />
            </div>
          )}
        </div>
      </Card>

      {selectedCourse && (
        <Card
          title="逐句解读"
          extra={
            <Button
              type="primary"
              icon={<PlayCircleOutlined />}
              onClick={() => navigate(`/study/${selectedCourse.id}`)}
            >
              进入学习模式
            </Button>
          }
        >
          <div className="mb-4 flex flex-wrap gap-4 items-center">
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
          </div>
          {loading ? (
            <Spin />
          ) : sentences.length === 0 ? (
            <Empty description="暂无句子（请检查课程的字幕/歌词文件）" />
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
