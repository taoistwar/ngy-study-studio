import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Breadcrumb,
  Button,
  Card,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Tree,
  Typography,
  message,
} from "antd";
import {
  ArrowLeftOutlined,
  BulbOutlined,
  DeleteOutlined,
  EditOutlined,
  FolderOutlined,
  PlayCircleOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import type { ColumnsType, TableProps } from "antd/es/table";
import {
  courseApi,
  courseChapterApi,
  lessonApi,
  LANGUAGE_OPTIONS,
  type Course,
  type CourseChapterTreeItem,
  type Lesson,
} from "@/services/api";
import LessonFormModal from "@/components/course/LessonFormModal";

const { Title, Text } = Typography;

const PAGE_SIZE_OPTIONS = [20, 50, 100];

type SortField = "created_at" | "name";
type SortOrder = "asc" | "desc";

type ChapterTreeNode = { key: string; title: string; children?: ChapterTreeNode[] };

const toChapterTreeData = (nodes: CourseChapterTreeItem[]): ChapterTreeNode[] =>
  nodes.map((n) => ({
    key: n.id,
    title: n.name,
    children: n.children?.length ? toChapterTreeData(n.children) : undefined,
  }));

const toChapterOptions = (
  nodes: CourseChapterTreeItem[],
  prefix = ""
): { value: string; label: string }[] =>
  nodes.flatMap((n) => [
    { value: n.id, label: prefix + n.name },
    ...(n.children?.length ? toChapterOptions(n.children, prefix + "  ") : []),
  ]);

const languageLabel = (value?: string | null) =>
  LANGUAGE_OPTIONS.find((o) => o.value === value)?.label ?? value ?? "";

const isValidateError = (e: unknown) =>
  e instanceof Error && (e as unknown as { errorFields?: unknown[] }).errorFields !== undefined;

/**
 * 课程详情：左侧章节树（选中即筛选），右侧该章节下的课节列表。
 * 新建/编辑课节的表单在 LessonFormModal 里。
 */
export default function CourseDetail() {
  const { courseId = "" } = useParams();
  const navigate = useNavigate();

  const [course, setCourse] = useState<Course | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [chapterTree, setChapterTree] = useState<CourseChapterTreeItem[]>([]);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(null);
  const [lessonsLoading, setLessonsLoading] = useState(false);
  const [lessonKeyword, setLessonKeyword] = useState("");
  const [lessonKeywordInput, setLessonKeywordInput] = useState("");
  const [lessonSortField, setLessonSortField] = useState<SortField | null>(null);
  const [lessonSortOrder, setLessonSortOrder] = useState<SortOrder | null>(null);
  const [lessonPagination, setLessonPagination] = useState({
    current: 1,
    pageSize: 20,
    total: 0,
  });

  const [chapterModalOpen, setChapterModalOpen] = useState(false);
  const [chapterForm] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);

  const [lessonModalOpen, setLessonModalOpen] = useState(false);
  const [editingLesson, setEditingLesson] = useState<Lesson | null>(null);

  const loadCourse = useCallback(async () => {
    if (!courseId) return;
    try {
      const res = await courseApi.get(courseId);
      setCourse(res);
      setNotFound(false);
    } catch {
      setCourse(null);
      setNotFound(true);
    }
  }, [courseId]);

  const loadChapterTree = useCallback(async () => {
    if (!courseId) return;
    try {
      const res = await courseChapterApi.getTree(courseId);
      setChapterTree(res.tree ?? []);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载章节树失败");
    }
  }, [courseId]);

  // 一门课程下课节可能上万，列表走服务端搜索 + 分页，不做全量加载
  const fetchLessons = async (
    page: number = 1,
    overrides?: {
      keyword?: string;
      sortBy?: SortField | null;
      sortOrder?: SortOrder | null;
      pageSize?: number;
    }
  ) => {
    if (!courseId) return;
    setLessonsLoading(true);
    const kw = overrides?.keyword !== undefined ? overrides.keyword : lessonKeyword;
    const sBy = overrides?.sortBy !== undefined ? overrides.sortBy : lessonSortField;
    const sOrder = overrides?.sortOrder !== undefined ? overrides.sortOrder : lessonSortOrder;
    const size = overrides?.pageSize ?? lessonPagination.pageSize;
    try {
      const res = await lessonApi.listByCourse(courseId, selectedChapterId ?? undefined, {
        page,
        page_size: size,
        search: kw.trim() || undefined,
        sort_by: sBy ?? undefined,
        sort_order: sOrder ?? undefined,
      });
      setLessons(res.items ?? []);
      setLessonPagination({ current: page, pageSize: size, total: res.total ?? 0 });
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载课节列表失败");
    } finally {
      setLessonsLoading(false);
    }
  };

  const handleLessonSearch = (value: string) => {
    const kw = value.trim();
    setLessonKeyword(kw);
    void fetchLessons(1, { keyword: kw });
  };

  const handleLessonTableChange: TableProps<Lesson>["onChange"] = (pg, _filters, sorter) => {
    const s = Array.isArray(sorter) ? sorter[0] : sorter;
    const nextSortBy: SortField | null = s?.order ? (String(s.field) as SortField) : null;
    const nextSortOrder: SortOrder | null =
      s?.order === "ascend" ? "asc" : s?.order === "descend" ? "desc" : null;
    const sortChanged = nextSortBy !== lessonSortField || nextSortOrder !== lessonSortOrder;
    const size = pg.pageSize ?? lessonPagination.pageSize;
    const sizeChanged = size !== lessonPagination.pageSize;
    setLessonSortField(nextSortBy);
    setLessonSortOrder(nextSortOrder);
    const nextPage = sortChanged || sizeChanged ? 1 : pg.current ?? 1;
    void fetchLessons(nextPage, {
      sortBy: nextSortBy,
      sortOrder: nextSortOrder,
      pageSize: size,
    });
  };

  useEffect(() => {
    setSelectedChapterId(null);
    setEditingLesson(null);
    void loadCourse();
  }, [loadCourse]);

  useEffect(() => {
    void loadChapterTree();
  }, [loadChapterTree]);

  useEffect(() => {
    void fetchLessons(1);
  }, [courseId, selectedChapterId]);

  const handleCreateChapter = () => {
    chapterForm.setFieldsValue({ name: "", parent_id: selectedChapterId });
    setChapterModalOpen(true);
  };

  const handleChapterSubmit = async () => {
    if (!courseId) return;
    try {
      const v = await chapterForm.validateFields();
      setSubmitting(true);
      await courseChapterApi.create(courseId, {
        name: v.name,
        parent_id: v.parent_id || null,
      });
      message.success("已创建章节");
      setChapterModalOpen(false);
      void loadChapterTree();
    } catch (e) {
      if (isValidateError(e)) return;
      message.error(e instanceof Error ? e.message : "操作失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateLesson = () => {
    setEditingLesson(null);
    setLessonModalOpen(true);
  };

  const handleEditLesson = (l: Lesson) => {
    setEditingLesson(l);
    setLessonModalOpen(true);
  };

  // 新建视频课节未选字幕时，后端会自动生成字幕；这里显示进度并在完成后刷新列表
  const watchSubtitleTask = async (taskId: string) => {
    const key = `lesson-subtitle-${taskId}`;
    message.loading({ content: "已创建课节，正在为视频生成字幕…", key, duration: 0 });
    try {
      const done = await lessonApi.waitSubtitleTask(taskId, (p) => {
        message.loading({ content: `正在为视频生成字幕：${p.message}`, key, duration: 0 });
      });
      message.success({
        content: done.message || "视频字幕已生成并关联到课节",
        key,
        duration: 4,
      });
      void fetchLessons(lessonPagination.current);
    } catch (e) {
      message.error({
        content: e instanceof Error ? e.message : "字幕生成失败",
        key,
        duration: 5,
      });
    }
  };

  const handleDeleteLesson = async (id: string) => {
    try {
      await lessonApi.delete(id);
      message.success("已删除课节");
      // 删掉当前页最后一条时回退一页，避免停在空白页
      const nextPage =
        lessons.length === 1 && lessonPagination.current > 1
          ? lessonPagination.current - 1
          : lessonPagination.current;
      void fetchLessons(nextPage);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "删除失败");
    }
  };

  const chapterOptions = toChapterOptions(chapterTree);

  const lessonSortOrderOf = (field: SortField) =>
    lessonSortField === field ? (lessonSortOrder === "asc" ? "ascend" : "descend") : null;

  const lessonColumns: ColumnsType<Lesson> = [
    {
      title: "课节名称",
      dataIndex: "name",
      sorter: true,
      sortOrder: lessonSortOrderOf("name"),
      ellipsis: true,
      render: (name: string) => <Text strong>{name}</Text>,
    },
    {
      title: "介绍",
      dataIndex: "introduction",
      ellipsis: true,
      render: (v: string) => v || <Text type="secondary">暂无介绍</Text>,
    },
    {
      title: "语言",
      dataIndex: "language",
      width: 100,
      render: (v: string | null) =>
        v ? <Tag color="blue">{languageLabel(v)}</Tag> : <Text type="secondary">未设置</Text>,
    },
    {
      title: "创建时间",
      dataIndex: "created_at",
      width: 180,
      sorter: true,
      sortOrder: lessonSortOrderOf("created_at"),
      render: (v: string) => (v ? new Date(v).toLocaleString() : "-"),
    },
    {
      title: "操作",
      key: "actions",
      width: 250,
      render: (_, record) => (
        <Space size={0}>
          <Button
            type="link"
            size="small"
            icon={<PlayCircleOutlined />}
            onClick={() => navigate(`/study/${record.id}`)}
          >
            进入学习
          </Button>
          <Button
            type="link"
            size="small"
            icon={<BulbOutlined />}
            onClick={() => navigate(`/interpretation?lessonId=${record.id}`)}
          >
            解读
          </Button>
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => handleEditLesson(record)}
          />
          <Popconfirm title="确定删除该课节？" onConfirm={() => handleDeleteLesson(record.id)}>
            <Button type="link" size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  if (notFound) {
    return (
      <div className="space-y-4">
        <Breadcrumb items={[{ title: <a onClick={() => navigate("/courses")}>课程</a> }, { title: "未找到" }]} />
        <Card size="small">
          <Empty description="课程不存在或已被删除">
            <Button type="primary" icon={<ArrowLeftOutlined />} onClick={() => navigate("/courses")}>
              返回课程列表
            </Button>
          </Empty>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="min-w-0">
          <Breadcrumb
            className="mb-1"
            items={[{ title: <a onClick={() => navigate("/courses")}>课程</a> }, { title: course?.name ?? "…" }]}
          />
          <Title level={5} style={{ marginBottom: course?.introduction ? 4 : 0 }}>
            {course?.name ?? "加载中…"}
            {course?.language && (
              <Tag color="blue" className="ml-2 align-middle">
                {languageLabel(course.language)}
              </Tag>
            )}
          </Title>
          {course?.introduction && <Text type="secondary">{course.introduction}</Text>}
        </div>
        <Button icon={<ArrowLeftOutlined />} onClick={() => navigate("/courses")}>
          返回课程列表
        </Button>
      </div>

      <div className="flex gap-4 items-start flex-wrap">
        <Card title="章节" size="small" className="w-60 flex-shrink-0">
          <Button type="default" icon={<FolderOutlined />} onClick={handleCreateChapter} className="mb-2 w-full" size="small">
            新建章节
          </Button>
          <div
            className={`px-2 py-1 mb-1 rounded cursor-pointer text-sm ${
              selectedChapterId === null ? "bg-blue-50 text-blue-600" : "hover:bg-gray-50"
            }`}
            onClick={() => setSelectedChapterId(null)}
          >
            全部课节
          </div>
          {chapterTree.length === 0 ? (
            <Empty description="暂无章节" image={Empty.PRESENTED_IMAGE_SIMPLE} />
          ) : (
            <Tree
              treeData={toChapterTreeData(chapterTree)}
              selectedKeys={selectedChapterId ? [selectedChapterId] : []}
              onSelect={(keys) => setSelectedChapterId((keys[0] as string | undefined) ?? null)}
              blockNode
            />
          )}
        </Card>

        <Card
          title="课节列表"
          size="small"
          className="flex-1 min-w-0"
          extra={
            <Button type="primary" size="small" icon={<PlusOutlined />} onClick={handleCreateLesson}>
              新建课节
            </Button>
          }
        >
          <div className="mb-2 flex items-center justify-between gap-3 flex-wrap">
            <Text type="secondary" className="text-xs">
              {selectedChapterId ? "当前章节下" : "该课程全部"} 共 {lessonPagination.total} 节课
              {lessonKeyword ? `，匹配「${lessonKeyword}」` : ""}
            </Text>
            <Input.Search
              placeholder="搜索课节名称或介绍"
              allowClear
              size="small"
              style={{ width: 240 }}
              value={lessonKeywordInput}
              onChange={(e) => setLessonKeywordInput(e.target.value)}
              onSearch={handleLessonSearch}
            />
          </div>
          <Table<Lesson>
            columns={lessonColumns}
            dataSource={lessons}
            rowKey="id"
            loading={lessonsLoading}
            size="small"
            scroll={{ x: "max-content" }}
            pagination={{
              current: lessonPagination.current,
              pageSize: lessonPagination.pageSize,
              total: lessonPagination.total,
              showSizeChanger: true,
              pageSizeOptions: PAGE_SIZE_OPTIONS,
              showQuickJumper: true,
              showTotal: (total) => `共 ${total} 节课`,
            }}
            onChange={handleLessonTableChange}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    lessonKeyword
                      ? `没有匹配「${lessonKeyword}」的课节`
                      : selectedChapterId
                        ? "该章节下暂无课节"
                        : "该课程暂无课节"
                  }
                >
                  {lessonKeyword ? (
                    <Button
                      size="small"
                      onClick={() => {
                        setLessonKeywordInput("");
                        handleLessonSearch("");
                      }}
                    >
                      清空搜索
                    </Button>
                  ) : null}
                </Empty>
              ),
            }}
          />
        </Card>
      </div>

      <Modal
        title="新建章节"
        open={chapterModalOpen}
        onCancel={() => setChapterModalOpen(false)}
        onOk={handleChapterSubmit}
        confirmLoading={submitting}
        destroyOnHidden
      >
        <Form form={chapterForm} layout="vertical">
          <Form.Item name="parent_id" label="父章节">
            <Select allowClear options={chapterOptions} placeholder="不选为根章节" />
          </Form.Item>
          <Form.Item name="name" label="章节名称" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
        </Form>
      </Modal>

      <LessonFormModal
        open={lessonModalOpen}
        courseId={courseId}
        chapterOptions={chapterOptions}
        defaultChapterId={selectedChapterId}
        courseLanguage={course?.language}
        lesson={editingLesson}
        onCancel={() => {
          setLessonModalOpen(false);
          setEditingLesson(null);
        }}
        onSaved={(created) => {
          const wasEditing = editingLesson !== null;
          setLessonModalOpen(false);
          setEditingLesson(null);
          // 新建的课节按时间倒序落在第一页，编辑则停留在当前页
          void fetchLessons(wasEditing ? lessonPagination.current : 1);
          if (created?.subtitle_task_id) void watchSubtitleTask(created.subtitle_task_id);
        }}
      />
    </div>
  );
}
