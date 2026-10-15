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
  const [selectedSetId, setSelectedSetId] = useState<string | null>(initialStored.setId);
  const [courses, setCourses] = useState<Course[]>([]);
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

  const loadCourseSets = async () => {
    try {
      const res = await courseSetApi.list();
      setCourseSets(res.items ?? []);
    } catch {
      setError("加载课程集失败");
    }
  };

  const loadCourses = async () => {
    if (!selectedSetId) {
      setCourses([]);
      return;
    }
    try {
      const res = await courseApi.listBySet(selectedSetId);
      setCourses(res.items ?? []);
    } catch {
      setError("加载课程列表失败");
    }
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
    loadCourseSets();
    loadProviders();
  }, []);

  useEffect(() => {
    if (!courseIdFromUrl) return;
    pendingCourseIdRef.current = null;
    (async () => {
      try {
        const course = await courseApi.get(courseIdFromUrl);
        setSelectedSetId(course.course_set_id);
        setSelectedCourse(course);
      } catch (e) {
        setError(e instanceof Error ? e.message : "加载课程失败");
      }
    })();
  }, [courseIdFromUrl]);

  useEffect(() => {
    loadCourses();
  }, [selectedSetId]);

  // 从 localStorage 恢复上次选择的课程（无 URL 参数时）
  useEffect(() => {
    if (courseIdFromUrl || !pendingCourseIdRef.current || courses.length === 0) return;
    const course = courses.find((c) => c.id === pendingCourseIdRef.current);
    if (course) {
      setSelectedCourse(course);
      pendingCourseIdRef.current = null;
    }
  }, [courseIdFromUrl, courses]);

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
              placeholder="选择课程集"
              allowClear
              value={selectedSetId ?? undefined}
              onChange={(id) => {
                setSelectedSetId(id ?? null);
                setSelectedCourse(null);
              }}
              options={courseSets.map((s) => ({ value: s.id, label: s.name }))}
              style={{ width: 200 }}
            />
          </div>
          {selectedSetId && (
            <>
              <div className="flex flex-col gap-2" style={{ width: 280 }}>
                <Text className="text-gray-600">课程</Text>
                <div className="border rounded p-2 bg-gray-50/50 max-h-64 overflow-auto">
                  {courses.length === 0 && !loading && (
                    <Empty description="该课程集下暂无课程" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                  )}
                  {courses.length > 0 && (
                    <div className="space-y-1">
                      {courses.map((c) => (
                        <div
                          key={c.id}
                          className={`flex justify-between items-center py-1 px-2 rounded cursor-pointer ${selectedCourse?.id === c.id ? "bg-blue-100" : "hover:bg-gray-100"}`}
                          onClick={() => setSelectedCourse(c)}
                        >
                          <Text ellipsis>{c.name}</Text>
                          <Button type="link" size="small" onClick={(e) => { e.stopPropagation(); setSelectedCourse(c); }}>
                            选择
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              {selectedCourse && (
                <div className="flex items-center gap-2 text-green-600">
                  <Text strong>已选：{selectedCourse.name}</Text>
                </div>
              )}
            </>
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
