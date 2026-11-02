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
  Tooltip,
  Tree,
  Typography,
  message,
} from "antd";
import type { TreeProps } from "antd";
import {
  ArrowLeftOutlined,
  BulbOutlined,
  DeleteOutlined,
  EditOutlined,
  FolderOutlined,
  PlusOutlined,
  TranslationOutlined,
} from "@ant-design/icons";
import type { ColumnsType, TableProps } from "antd/es/table";
import {
  courseApi,
  courseChapterApi,
  lessonApi,
  type ChapterOrderItem,
  type Course,
  type CourseChapterTreeItem,
  type Lesson,
  type LessonLanguageVersion,
} from "@/services/api";
import { languageLabel, useLanguages } from "@/services/languages";
import LessonFormModal from "@/components/course/LessonFormModal";
import LessonConvertModal from "@/components/course/LessonConvertModal";

const { Title, Text } = Typography;

const PAGE_SIZE_OPTIONS = [20, 50, 100];

type SortField = "created_at" | "name";
type SortOrder = "asc" | "desc";

type ChapterTreeNode = {
  key: string;
  title: string;
  chapter: CourseChapterTreeItem;
  children?: ChapterTreeNode[];
};

const toChapterTreeData = (nodes: CourseChapterTreeItem[]): ChapterTreeNode[] =>
  nodes.map((n) => ({
    key: n.id,
    title: n.name,
    chapter: n,
    children: n.children?.length ? toChapterTreeData(n.children) : undefined,
  }));

const toChapterOptions = (
  nodes: CourseChapterTreeItem[],
  prefix = "",
  excluded?: Set<string>
): { value: string; label: string }[] =>
  nodes
    .filter((n) => !excluded?.has(n.id))
    .flatMap((n) => [
      { value: n.id, label: prefix + n.name },
      ...(n.children?.length ? toChapterOptions(n.children, prefix + "  ", excluded) : []),
    ]);

const collectChapterIds = (node: CourseChapterTreeItem): string[] => [
  node.id,
  ...(node.children ?? []).flatMap(collectChapterIds),
];

const containsChapter = (node: CourseChapterTreeItem, id: string): boolean =>
  (node.children ?? []).some((c) => c.id === id || containsChapter(c, id));

// 拖拽提交用：按父级展开成扁平顺序，sort_order 就是同级下标
const flattenChapterOrder = (
  nodes: CourseChapterTreeItem[],
  parentId: string | null = null
): ChapterOrderItem[] =>
  nodes.flatMap((n, index) => [
    { id: n.id, parent_id: parentId, sort_order: index },
    ...flattenChapterOrder(n.children ?? [], n.id),
  ]);

// 从树里摘掉一个节点（同时复制整棵树，避免直接改 state）
const detachChapter = (
  nodes: CourseChapterTreeItem[],
  id: string
): [CourseChapterTreeItem[], CourseChapterTreeItem | null] => {
  let removed: CourseChapterTreeItem | null = null;
  const walk = (list: CourseChapterTreeItem[]): CourseChapterTreeItem[] => {
    const next: CourseChapterTreeItem[] = [];
    for (const node of list) {
      if (node.id === id) {
        removed = node;
        continue;
      }
      next.push({ ...node, children: walk(node.children ?? []) });
    }
    return next;
  };
  const tree = walk(nodes);
  return [tree, removed];
};

// child = 挂成目标的子章节，before/after = 插成目标的兄弟节点
const attachChapter = (
  nodes: CourseChapterTreeItem[],
  targetId: string,
  node: CourseChapterTreeItem,
  mode: "child" | "before" | "after"
): boolean => {
  for (let i = 0; i < nodes.length; i += 1) {
    const current = nodes[i];
    if (current.id === targetId) {
      if (mode === "child") {
        current.children = [...(current.children ?? []), node];
      } else {
        nodes.splice(mode === "before" ? i : i + 1, 0, node);
      }
      return true;
    }
    if (current.children?.length && attachChapter(current.children, targetId, node, mode)) {
      return true;
    }
  }
  return false;
};

const isValidateError = (e: unknown) =>
  e instanceof Error && (e as unknown as { errorFields?: unknown[] }).errorFields !== undefined;

/**
 * 课程详情：左侧章节树（选中即筛选），右侧该章节下的课节列表。
 * 新建/编辑课节的表单在 LessonFormModal 里。
 */
export default function CourseDetail() {
  const { courseId = "" } = useParams();
  const navigate = useNavigate();

  const languages = useLanguages();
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
  const [editingChapter, setEditingChapter] = useState<CourseChapterTreeItem | null>(null);
  const [chapterForm] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);

  const [lessonModalOpen, setLessonModalOpen] = useState(false);
  const [editingLesson, setEditingLesson] = useState<Lesson | null>(null);
  const [convertingLesson, setConvertingLesson] = useState<Lesson | null>(null);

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
        include_versions: true,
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
    setEditingChapter(null);
    chapterForm.setFieldsValue({ name: "", parent_id: selectedChapterId });
    setChapterModalOpen(true);
  };

  const handleEditChapter = (chapter: CourseChapterTreeItem) => {
    setEditingChapter(chapter);
    chapterForm.setFieldsValue({ name: chapter.name, parent_id: chapter.parent_id });
    setChapterModalOpen(true);
  };

  const handleChapterSubmit = async () => {
    if (!courseId) return;
    try {
      const v = await chapterForm.validateFields();
      setSubmitting(true);
      if (editingChapter) {
        // parent_id 传 null 表示移到根，后端才能区分「不改父级」
        await courseChapterApi.update(editingChapter.id, {
          name: v.name,
          parent_id: v.parent_id || null,
        });
        message.success("已保存章节");
      } else {
        await courseChapterApi.create(courseId, {
          name: v.name,
          parent_id: v.parent_id || null,
        });
        message.success("已创建章节");
      }
      setChapterModalOpen(false);
      setEditingChapter(null);
      void loadChapterTree();
    } catch (e) {
      if (isValidateError(e)) return;
      message.error(e instanceof Error ? e.message : "操作失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteChapter = async (chapter: CourseChapterTreeItem) => {
    try {
      await courseChapterApi.delete(chapter.id);
      message.success("已删除章节");
      // 删的正好是当前筛选的章节，就回到「全部课节」
      if (selectedChapterId === chapter.id) setSelectedChapterId(null);
      void loadChapterTree();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "删除失败");
    }
  };

  const submitChapterOrder = async (nextTree: CourseChapterTreeItem[]) => {
    if (!courseId) return;
    try {
      const res = await courseChapterApi.reorder(courseId, flattenChapterOrder(nextTree));
      if (res.tree) setChapterTree(res.tree);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "保存章节顺序失败");
      void loadChapterTree();
    }
  };

  const handleChapterDrop: TreeProps["onDrop"] = (info) => {
    const dragId = String(info.dragNode.key);
    const dropId = String(info.node.key);
    if (dragId === dropId) return;

    const dropPos = info.node.pos.split("-");
    const relative = info.dropPosition - Number(dropPos[dropPos.length - 1]);
    const mode: "child" | "before" | "after" =
      relative === 0 ? "child" : relative < 0 ? "before" : "after";

    const [withoutDragged, dragged] = detachChapter(chapterTree, dragId);
    if (!dragged) return;
    if (containsChapter(dragged, dropId)) {
      message.error("不能把章节移动到它自己的子章节下");
      return;
    }
    if (!attachChapter(withoutDragged, dropId, dragged, mode)) {
      message.error("调整章节失败，请重试");
      return;
    }
    setChapterTree(withoutDragged); // 乐观更新，保存失败再拉回来
    void submitChapterOrder(withoutDragged);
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

  // 删除课节的一个转换语言版本：入口是语言列 Tag 上的关闭按钮
  const confirmDeleteVersion = (lesson: Lesson, version: LessonLanguageVersion) => {
    const label = languageLabel(languages, version.language);
    Modal.confirm({
      title: `删除${label}版本？`,
      content: "会同时删掉该版本生成的字幕/歌词/配音文件和对应解读，删除后不可恢复。",
      okText: "删除",
      cancelText: "取消",
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const res = await lessonApi.deleteVersion(lesson.id, version.language);
          message.success(
            res.deleted_files
              ? `已删除${label}版本，清理 ${res.deleted_files} 个文件`
              : `已删除${label}版本`
          );
          void fetchLessons(lessonPagination.current);
        } catch (e) {
          message.error(e instanceof Error ? e.message : "删除语言版本失败");
        }
      },
    });
  };

  const lessonChapterOptions = toChapterOptions(chapterTree);

  // 编辑章节时，父级下拉要排除自己和自己的后代，否则会拖成环
  const chapterOptions = toChapterOptions(
    chapterTree,
    "",
    editingChapter ? new Set(collectChapterIds(editingChapter)) : undefined
  );

  const renderChapterTitle = (node: ChapterTreeNode) => {
    const chapter = node.chapter;
    const childCount = chapter.children?.length ?? 0;
    const lessonCount = chapter.lesson_count ?? 0;
    const blockedReason = [
      childCount ? `${childCount} 个子章节` : "",
      lessonCount ? `${lessonCount} 节课` : "",
    ]
      .filter(Boolean)
      .join("、");

    return (
      <span className="group flex items-center gap-1 min-w-0">
        <span className="truncate flex-1" title={chapter.name}>
          {chapter.name}
        </span>
        {lessonCount > 0 && (
          <span className="text-[11px] text-gray-400 flex-shrink-0">{lessonCount} 节</span>
        )}
        <span className="flex items-center flex-shrink-0 opacity-0 group-hover:opacity-100">
          <Button
            type="text"
            size="small"
            className="!h-5 !w-5 !min-w-0"
            icon={<EditOutlined />}
            onClick={(e) => {
              e.stopPropagation();
              handleEditChapter(chapter);
            }}
          />
          {blockedReason ? (
            <Tooltip title={`还有 ${blockedReason}，请先移走或删除`}>
              <span onClick={(e) => e.stopPropagation()}>
                <Button
                  type="text"
                  size="small"
                  disabled
                  className="!h-5 !w-5 !min-w-0"
                  icon={<DeleteOutlined />}
                />
              </span>
            </Tooltip>
          ) : (
            <Popconfirm
              title="删除该章节？"
              description="该章节下没有课节和子章节，删除后不可恢复。"
              okText="删除"
              cancelText="取消"
              okButtonProps={{ danger: true }}
              onConfirm={() => handleDeleteChapter(chapter)}
            >
              <Button
                type="text"
                size="small"
                danger
                className="!h-5 !w-5 !min-w-0"
                icon={<DeleteOutlined />}
                onClick={(e) => e.stopPropagation()}
              />
            </Popconfirm>
          )}
        </span>
      </span>
    );
  };

  const lessonSortOrderOf = (field: SortField) =>
    lessonSortField === field ? (lessonSortOrder === "asc" ? "ascend" : "descend") : null;

  const lessonColumns: ColumnsType<Lesson> = [
    {
      title: "课节名称",
      dataIndex: "name",
      sorter: true,
      sortOrder: lessonSortOrderOf("name"),
      ellipsis: true,
      render: (name: string, record) => (
        <a className="font-medium" onClick={() => navigate(`/study/${record.id}`)}>
          {name}
        </a>
      ),
    },
    {
      title: "语言 / 版本",
      dataIndex: "language",
      width: 180,
      render: (v: string | null, record) => {
        // 原始版本 = 课节语言（缺省取课程默认语言），它对应课节自己的字幕/歌词，不给删除入口
        const originalLanguage = v ?? course?.language ?? null;
        const extras = (record.versions ?? []).filter(
          (x) =>
            x.language !== originalLanguage &&
            (x.subtitle_file_ids.length > 0 ||
              x.lyrics_file_ids.length > 0 ||
              (x.dub_file_ids?.length ?? 0) > 0)
        );
        return (
          <Space size={4} wrap>
            {v ? <Tag color="blue">{languageLabel(languages, v)}</Tag> : <Text type="secondary">未设置</Text>}
            {extras.map((x) => (
              <Tag
                key={x.id}
                color="green"
                closable
                onClose={(e) => {
                  // 阻止 Tag 自己隐藏，改弹确认框，确认成功后再刷新列表
                  e.preventDefault();
                  confirmDeleteVersion(record, x);
                }}
              >
                {languageLabel(languages, x.language)}
                {(x.dub_file_ids?.length ?? 0) > 0 ? " · 配音" : ""}
              </Tag>
            ))}
          </Space>
        );
      },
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
      width: 260,
      render: (_, record) => (
        <Space size={0}>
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
            icon={<TranslationOutlined />}
            onClick={() => setConvertingLesson(record)}
          >
            转换语言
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
                {languageLabel(languages, course.language)}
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
          <Text type="secondary" className="block text-[11px] leading-tight mb-2">
            悬停章节可改名/删除，拖拽可调整顺序与层级
          </Text>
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
              titleRender={(node) => renderChapterTitle(node as unknown as ChapterTreeNode)}
              draggable={{ icon: false }}
              onDrop={handleChapterDrop}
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
        title={editingChapter ? "编辑章节" : "新建章节"}
        open={chapterModalOpen}
        onCancel={() => {
          setChapterModalOpen(false);
          setEditingChapter(null);
        }}
        onOk={handleChapterSubmit}
        confirmLoading={submitting}
        destroyOnHidden
      >
        <Form form={chapterForm} layout="vertical">
          <Form.Item name="parent_id" label="父章节" extra="清空即移到根层级">
            <Select allowClear options={chapterOptions} placeholder="不选为根章节" />
          </Form.Item>
          <Form.Item
            name="name"
            label="章节名称"
            rules={[{ required: true, whitespace: true, message: "请输入章节名称" }]}
          >
            <Input maxLength={100} />
          </Form.Item>
        </Form>
      </Modal>

      <LessonFormModal
        open={lessonModalOpen}
        courseId={courseId}
        chapterOptions={lessonChapterOptions}
        defaultChapterId={selectedChapterId}
        courseLanguage={course?.language}
        courseFolderId={course?.folder_id}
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

      <LessonConvertModal
        open={convertingLesson !== null}
        lesson={convertingLesson}
        sourceLanguage={course?.language}
        onCancel={() => setConvertingLesson(null)}
        onDone={() => void fetchLessons(lessonPagination.current)}
      />
    </div>
  );
}
