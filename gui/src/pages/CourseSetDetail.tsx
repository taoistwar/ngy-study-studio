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
  courseDirectoryApi,
  courseSetApi,
  type Course,
  type CourseDirectoryTreeItem,
  type CourseSet,
} from "@/services/api";
import CourseFormModal from "@/components/course/CourseFormModal";

const { Title, Text } = Typography;

const PAGE_SIZE_OPTIONS = [20, 50, 100];

type SortField = "created_at" | "name";
type SortOrder = "asc" | "desc";

type DirTreeNode = { key: string; title: string; children?: DirTreeNode[] };

const toDirTreeData = (nodes: CourseDirectoryTreeItem[]): DirTreeNode[] =>
  nodes.map((n) => ({
    key: n.id,
    title: n.name,
    children: n.children?.length ? toDirTreeData(n.children) : undefined,
  }));

const toDirOptions = (nodes: CourseDirectoryTreeItem[], prefix = ""): { value: string; label: string }[] =>
  nodes.flatMap((n) => [
    { value: n.id, label: prefix + n.name },
    ...(n.children?.length ? toDirOptions(n.children, prefix + "  ") : []),
  ]);

const isValidateError = (e: unknown) =>
  e instanceof Error && (e as unknown as { errorFields?: unknown[] }).errorFields !== undefined;

/**
 * 课程集详情：左侧目录树（选中即筛选），右侧该目录下的课程列表。
 * 新建/编辑课程的表单在 CourseFormModal 里。
 */
export default function CourseSetDetail() {
  const { courseSetId = "" } = useParams();
  const navigate = useNavigate();

  const [courseSet, setCourseSet] = useState<CourseSet | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [dirTree, setDirTree] = useState<CourseDirectoryTreeItem[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [selectedDirId, setSelectedDirId] = useState<string | null>(null);
  const [coursesLoading, setCoursesLoading] = useState(false);
  const [courseKeyword, setCourseKeyword] = useState("");
  const [courseKeywordInput, setCourseKeywordInput] = useState("");
  const [courseSortField, setCourseSortField] = useState<SortField | null>(null);
  const [courseSortOrder, setCourseSortOrder] = useState<SortOrder | null>(null);
  const [coursePagination, setCoursePagination] = useState({
    current: 1,
    pageSize: 20,
    total: 0,
  });

  const [dirModalOpen, setDirModalOpen] = useState(false);
  const [dirForm] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);

  const [courseModalOpen, setCourseModalOpen] = useState(false);
  const [editingCourse, setEditingCourse] = useState<Course | null>(null);

  const loadCourseSet = useCallback(async () => {
    if (!courseSetId) return;
    try {
      const res = await courseSetApi.get(courseSetId);
      setCourseSet(res);
      setNotFound(false);
    } catch {
      setCourseSet(null);
      setNotFound(true);
    }
  }, [courseSetId]);

  const loadDirTree = useCallback(async () => {
    if (!courseSetId) return;
    try {
      const res = await courseDirectoryApi.getTree(courseSetId);
      setDirTree(res.tree ?? []);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载目录树失败");
    }
  }, [courseSetId]);

  // 单个课程集下课程可能上万，列表走服务端搜索 + 分页，不做全量加载
  const fetchCourses = async (
    page: number = 1,
    overrides?: {
      keyword?: string;
      sortBy?: SortField | null;
      sortOrder?: SortOrder | null;
      pageSize?: number;
    }
  ) => {
    if (!courseSetId) return;
    setCoursesLoading(true);
    const kw = overrides?.keyword !== undefined ? overrides.keyword : courseKeyword;
    const sBy = overrides?.sortBy !== undefined ? overrides.sortBy : courseSortField;
    const sOrder = overrides?.sortOrder !== undefined ? overrides.sortOrder : courseSortOrder;
    const size = overrides?.pageSize ?? coursePagination.pageSize;
    try {
      const res = await courseApi.listBySet(courseSetId, selectedDirId ?? undefined, {
        page,
        page_size: size,
        search: kw.trim() || undefined,
        sort_by: sBy ?? undefined,
        sort_order: sOrder ?? undefined,
      });
      setCourses(res.items ?? []);
      setCoursePagination({ current: page, pageSize: size, total: res.total ?? 0 });
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载课程列表失败");
    } finally {
      setCoursesLoading(false);
    }
  };

  const handleCourseSearch = (value: string) => {
    const kw = value.trim();
    setCourseKeyword(kw);
    void fetchCourses(1, { keyword: kw });
  };

  const handleCourseTableChange: TableProps<Course>["onChange"] = (pg, _filters, sorter) => {
    const s = Array.isArray(sorter) ? sorter[0] : sorter;
    const nextSortBy: SortField | null = s?.order ? (String(s.field) as SortField) : null;
    const nextSortOrder: SortOrder | null =
      s?.order === "ascend" ? "asc" : s?.order === "descend" ? "desc" : null;
    const sortChanged = nextSortBy !== courseSortField || nextSortOrder !== courseSortOrder;
    const size = pg.pageSize ?? coursePagination.pageSize;
    const sizeChanged = size !== coursePagination.pageSize;
    setCourseSortField(nextSortBy);
    setCourseSortOrder(nextSortOrder);
    const nextPage = sortChanged || sizeChanged ? 1 : pg.current ?? 1;
    void fetchCourses(nextPage, {
      sortBy: nextSortBy,
      sortOrder: nextSortOrder,
      pageSize: size,
    });
  };

  useEffect(() => {
    setSelectedDirId(null);
    setEditingCourse(null);
    void loadCourseSet();
  }, [loadCourseSet]);

  useEffect(() => {
    void loadDirTree();
  }, [loadDirTree]);

  useEffect(() => {
    void fetchCourses(1);
  }, [courseSetId, selectedDirId]);

  const handleCreateDir = () => {
    dirForm.setFieldsValue({ name: "", parent_id: selectedDirId });
    setDirModalOpen(true);
  };

  const handleDirSubmit = async () => {
    if (!courseSetId) return;
    try {
      const v = await dirForm.validateFields();
      setSubmitting(true);
      await courseDirectoryApi.create({
        course_set_id: courseSetId,
        name: v.name,
        parent_id: v.parent_id || null,
      });
      message.success("已创建目录");
      setDirModalOpen(false);
      void loadDirTree();
    } catch (e) {
      if (isValidateError(e)) return;
      message.error(e instanceof Error ? e.message : "操作失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateCourse = () => {
    setEditingCourse(null);
    setCourseModalOpen(true);
  };

  const handleEditCourse = (c: Course) => {
    setEditingCourse(c);
    setCourseModalOpen(true);
  };

  const handleDeleteCourse = async (id: string) => {
    try {
      await courseApi.delete(id);
      message.success("已删除课程");
      // 删掉当前页最后一条时回退一页，避免停在空白页
      const nextPage =
        courses.length === 1 && coursePagination.current > 1
          ? coursePagination.current - 1
          : coursePagination.current;
      void fetchCourses(nextPage);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "删除失败");
    }
  };

  const dirOptions = toDirOptions(dirTree);

  const courseSortOrderOf = (field: SortField) =>
    courseSortField === field ? (courseSortOrder === "asc" ? "ascend" : "descend") : null;

  const courseColumns: ColumnsType<Course> = [
    {
      title: "课程名称",
      dataIndex: "name",
      sorter: true,
      sortOrder: courseSortOrderOf("name"),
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
      title: "创建时间",
      dataIndex: "created_at",
      width: 180,
      sorter: true,
      sortOrder: courseSortOrderOf("created_at"),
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
            onClick={() => navigate(`/interpretation?courseId=${record.id}`)}
          >
            解读
          </Button>
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => handleEditCourse(record)}
          />
          <Popconfirm title="确定删除该课程？" onConfirm={() => handleDeleteCourse(record.id)}>
            <Button type="link" size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  if (notFound) {
    return (
      <div className="space-y-4">
        <Breadcrumb items={[{ title: <a onClick={() => navigate("/courses")}>课程集</a> }, { title: "未找到" }]} />
        <Card size="small">
          <Empty description="课程集不存在或已被删除">
            <Button type="primary" icon={<ArrowLeftOutlined />} onClick={() => navigate("/courses")}>
              返回课程集列表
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
            items={[{ title: <a onClick={() => navigate("/courses")}>课程集</a> }, { title: courseSet?.name ?? "…" }]}
          />
          <Title level={5} style={{ marginBottom: courseSet?.introduction ? 4 : 0 }}>
            {courseSet?.name ?? "加载中…"}
          </Title>
          {courseSet?.introduction && <Text type="secondary">{courseSet.introduction}</Text>}
        </div>
        <Button icon={<ArrowLeftOutlined />} onClick={() => navigate("/courses")}>
          返回课程集列表
        </Button>
      </div>

      <div className="flex gap-4 items-start flex-wrap">
        <Card title="目录" size="small" className="w-60 flex-shrink-0">
          <Button type="default" icon={<FolderOutlined />} onClick={handleCreateDir} className="mb-2 w-full" size="small">
            新建目录
          </Button>
          <div
            className={`px-2 py-1 mb-1 rounded cursor-pointer text-sm ${
              selectedDirId === null ? "bg-blue-50 text-blue-600" : "hover:bg-gray-50"
            }`}
            onClick={() => setSelectedDirId(null)}
          >
            全部课程
          </div>
          {dirTree.length === 0 ? (
            <Empty description="暂无目录" image={Empty.PRESENTED_IMAGE_SIMPLE} />
          ) : (
            <Tree
              treeData={toDirTreeData(dirTree)}
              selectedKeys={selectedDirId ? [selectedDirId] : []}
              onSelect={(keys) => setSelectedDirId((keys[0] as string | undefined) ?? null)}
              blockNode
            />
          )}
        </Card>

        <Card
          title="课程列表"
          size="small"
          className="flex-1 min-w-0"
          extra={
            <Button type="primary" size="small" icon={<PlusOutlined />} onClick={handleCreateCourse}>
              新建课程
            </Button>
          }
        >
          <div className="mb-2 flex items-center justify-between gap-3 flex-wrap">
            <Text type="secondary" className="text-xs">
              {selectedDirId ? "当前目录下" : "该课程集全部"} 共 {coursePagination.total} 门课程
              {courseKeyword ? `，匹配「${courseKeyword}」` : ""}
            </Text>
            <Input.Search
              placeholder="搜索课程名称或介绍"
              allowClear
              size="small"
              style={{ width: 240 }}
              value={courseKeywordInput}
              onChange={(e) => setCourseKeywordInput(e.target.value)}
              onSearch={handleCourseSearch}
            />
          </div>
          <Table<Course>
            columns={courseColumns}
            dataSource={courses}
            rowKey="id"
            loading={coursesLoading}
            size="small"
            scroll={{ x: "max-content" }}
            pagination={{
              current: coursePagination.current,
              pageSize: coursePagination.pageSize,
              total: coursePagination.total,
              showSizeChanger: true,
              pageSizeOptions: PAGE_SIZE_OPTIONS,
              showQuickJumper: true,
              showTotal: (total) => `共 ${total} 门课程`,
            }}
            onChange={handleCourseTableChange}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    courseKeyword
                      ? `没有匹配「${courseKeyword}」的课程`
                      : selectedDirId
                        ? "该目录下暂无课程"
                        : "该课程集暂无课程"
                  }
                >
                  {courseKeyword ? (
                    <Button
                      size="small"
                      onClick={() => {
                        setCourseKeywordInput("");
                        handleCourseSearch("");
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
        title="新建目录"
        open={dirModalOpen}
        onCancel={() => setDirModalOpen(false)}
        onOk={handleDirSubmit}
        confirmLoading={submitting}
        destroyOnHidden
      >
        <Form form={dirForm} layout="vertical">
          <Form.Item name="parent_id" label="父目录">
            <Select allowClear options={dirOptions} placeholder="不选为根目录" />
          </Form.Item>
          <Form.Item name="name" label="目录名称" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
        </Form>
      </Modal>

      <CourseFormModal
        open={courseModalOpen}
        courseSetId={courseSetId}
        directoryOptions={dirOptions}
        defaultDirectoryId={selectedDirId}
        course={editingCourse}
        onCancel={() => {
          setCourseModalOpen(false);
          setEditingCourse(null);
        }}
        onSaved={() => {
          const wasEditing = editingCourse !== null;
          setCourseModalOpen(false);
          setEditingCourse(null);
          // 新建的课程按时间倒序落在第一页，编辑则停留在当前页
          void fetchCourses(wasEditing ? coursePagination.current : 1);
        }}
      />
    </div>
  );
}
