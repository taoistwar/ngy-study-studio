import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Breadcrumb,
  Button,
  Card,
  Empty,
  Form,
  Input,
  List,
  Modal,
  Popconfirm,
  Select,
  Spin,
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

  const loadCourses = useCallback(async () => {
    if (!courseSetId) return;
    setCoursesLoading(true);
    try {
      const res = await courseApi.listBySet(courseSetId, selectedDirId ?? undefined);
      setCourses(res.items ?? []);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载课程列表失败");
    } finally {
      setCoursesLoading(false);
    }
  }, [courseSetId, selectedDirId]);

  useEffect(() => {
    setSelectedDirId(null);
    setEditingCourse(null);
    void loadCourseSet();
  }, [loadCourseSet]);

  useEffect(() => {
    void loadDirTree();
  }, [loadDirTree]);

  useEffect(() => {
    void loadCourses();
  }, [loadCourses]);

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
      void loadCourses();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "删除失败");
    }
  };

  const dirOptions = toDirOptions(dirTree);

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
          <div className="mb-2">
            <Text type="secondary" className="text-xs">
              {selectedDirId ? "当前目录下" : "该课程集全部"} 共 {courses.length} 门课程
            </Text>
          </div>
          {coursesLoading ? (
            <Spin />
          ) : courses.length === 0 ? (
            <Empty description={selectedDirId ? "该目录下暂无课程" : "该课程集暂无课程"} />
          ) : (
            <List
              size="small"
              dataSource={courses}
              renderItem={(c) => (
                <List.Item
                  actions={[
                    <Button type="link" size="small" icon={<PlayCircleOutlined />} onClick={() => navigate(`/study/${c.id}`)}>
                      进入学习
                    </Button>,
                    <Button
                      type="link"
                      size="small"
                      icon={<BulbOutlined />}
                      onClick={() => navigate(`/interpretation?courseId=${c.id}`)}
                    >
                      解读
                    </Button>,
                    <Button type="link" size="small" icon={<EditOutlined />} onClick={() => handleEditCourse(c)} />,
                    <Popconfirm title="确定删除该课程？" onConfirm={() => handleDeleteCourse(c.id)}>
                      <Button type="link" size="small" danger icon={<DeleteOutlined />} />
                    </Popconfirm>,
                  ]}
                >
                  <List.Item.Meta
                    title={c.name}
                    description={
                      <>
                        {c.directory_path?.length ? (
                          <Text type="secondary" className="text-xs">
                            {c.directory_path.map((p) => p.name).join(" / ")}
                          </Text>
                        ) : null}
                        {c.introduction ? (
                          <div className="text-sm text-gray-600">
                            {c.introduction.slice(0, 80) + (c.introduction.length > 80 ? "…" : "")}
                          </div>
                        ) : null}
                      </>
                    }
                  />
                </List.Item>
              )}
            />
          )}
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
          setCourseModalOpen(false);
          setEditingCourse(null);
          void loadCourses();
        }}
      />
    </div>
  );
}
