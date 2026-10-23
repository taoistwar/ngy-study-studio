import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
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
  TreeSelect,
  Typography,
  message,
} from "antd";
import {
  ArrowRightOutlined,
  BookOutlined,
  DeleteOutlined,
  EditOutlined,
  FolderOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import type { ColumnsType, TableProps } from "antd/es/table";
import { LANGUAGE_OPTIONS, courseApi, fileApi, type Course, type Folder } from "@/services/api";

const { Title, Text } = Typography;
const { TextArea } = Input;

const PAGE_SIZE_OPTIONS = [20, 50, 100];

type SortField = "created_at" | "name";
type SortOrder = "asc" | "desc";

const languageLabel = (value?: string | null) =>
  LANGUAGE_OPTIONS.find((o) => o.value === value)?.label ?? value ?? "";

interface FolderOption {
  value: string;
  title: string;
  children?: FolderOption[];
}

/** 文件管理的目录树 → TreeSelect 数据 */
const buildFolderOptions = (folders: Folder[]): FolderOption[] =>
  folders.map((folder) => ({
    value: folder.id,
    title: folder.name,
    children: folder.children?.length ? buildFolderOptions(folder.children) : undefined,
  }));

/** 目录 id → 「父 / 子」完整路径，用于列表展示 */
const buildFolderPathMap = (folders: Folder[]): Record<string, string> => {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const paths: Record<string, string> = {};
  const resolve = (id: string, seen: Set<string>): string => {
    if (paths[id]) return paths[id];
    const folder = byId.get(id);
    if (!folder || seen.has(id)) return "";
    seen.add(id);
    const parentPath = folder.parent_id ? resolve(folder.parent_id, seen) : "";
    paths[id] = parentPath ? `${parentPath} / ${folder.name}` : folder.name;
    return paths[id];
  };
  folders.forEach((folder) => resolve(folder.id, new Set()));
  return paths;
};

/**
 * 课程管理：只负责课程本身的增删改，点击行进入课程详情
 * （详情页 /courses/:courseId 里管理章节与课节）。
 * 课程可能上万，列表走服务端搜索 + 分页，不做全量加载。
 */
export default function CourseManagement() {
  const navigate = useNavigate();
  const [courses, setCourses] = useState<Course[]>([]);
  const [loading, setLoading] = useState(true);
  const [keyword, setKeyword] = useState("");
  const [keywordInput, setKeywordInput] = useState("");
  const [sortField, setSortField] = useState<SortField | null>(null);
  const [sortOrder, setSortOrder] = useState<SortOrder | null>(null);
  const [pagination, setPagination] = useState({
    current: 1,
    pageSize: 20,
    total: 0,
  });
  const [modalOpen, setModalOpen] = useState(false);
  const [editingCourseId, setEditingCourseId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [folderOptions, setFolderOptions] = useState<FolderOption[]>([]);
  const [folderPaths, setFolderPaths] = useState<Record<string, string>>({});
  const [form] = Form.useForm();

  const loadFolders = async () => {
    try {
      const res = await fileApi.getFolderTree();
      setFolderOptions(buildFolderOptions(res.folders ?? []));
      setFolderPaths(buildFolderPathMap(res.all_folders ?? []));
    } catch {
      setFolderOptions([]);
      setFolderPaths({});
    }
  };

  const fetchData = async (
    page: number = 1,
    overrides?: {
      keyword?: string;
      sortBy?: SortField | null;
      sortOrder?: SortOrder | null;
      pageSize?: number;
    }
  ) => {
    setLoading(true);
    const kw = overrides?.keyword !== undefined ? overrides.keyword : keyword;
    const sBy = overrides?.sortBy !== undefined ? overrides.sortBy : sortField;
    const sOrder = overrides?.sortOrder !== undefined ? overrides.sortOrder : sortOrder;
    const size = overrides?.pageSize ?? pagination.pageSize;
    try {
      const res = await courseApi.list({
        page,
        page_size: size,
        search: kw.trim() || undefined,
        sort_by: sBy ?? undefined,
        sort_order: sOrder ?? undefined,
      });
      setCourses(res.items ?? []);
      setPagination({ current: page, pageSize: size, total: res.total ?? 0 });
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载课程失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchData(1);
    void loadFolders();
  }, []);

  const handleSearch = (value: string) => {
    const kw = value.trim();
    setKeyword(kw);
    void fetchData(1, { keyword: kw });
  };

  const handleTableChange: TableProps<Course>["onChange"] = (pg, _filters, sorter) => {
    const s = Array.isArray(sorter) ? sorter[0] : sorter;
    const nextSortBy: SortField | null = s?.order ? (String(s.field) as SortField) : null;
    const nextSortOrder: SortOrder | null =
      s?.order === "ascend" ? "asc" : s?.order === "descend" ? "desc" : null;
    const sortChanged = nextSortBy !== sortField || nextSortOrder !== sortOrder;
    const size = pg.pageSize ?? pagination.pageSize;
    const sizeChanged = size !== pagination.pageSize;
    setSortField(nextSortBy);
    setSortOrder(nextSortOrder);
    const nextPage = sortChanged || sizeChanged ? 1 : pg.current ?? 1;
    void fetchData(nextPage, {
      sortBy: nextSortBy,
      sortOrder: nextSortOrder,
      pageSize: size,
    });
  };

  const handleCreate = () => {
    setEditingCourseId(null);
    form.setFieldsValue({ name: "", introduction: "", language: undefined, folder_id: undefined });
    void loadFolders();
    setModalOpen(true);
  };

  const handleEdit = (c: Course) => {
    setEditingCourseId(c.id);
    form.setFieldsValue({
      name: c.name,
      introduction: c.introduction,
      language: c.language ?? undefined,
      folder_id: c.folder_id ?? undefined,
    });
    void loadFolders();
    setModalOpen(true);
  };

  const handleSubmit = async () => {
    try {
      const v = await form.validateFields();
      setSubmitting(true);
      if (editingCourseId) {
        await courseApi.update(editingCourseId, {
          name: v.name,
          introduction: v.introduction,
          language: v.language || undefined,
          folder_id: v.folder_id ?? null,
        });
        message.success("已更新课程");
      } else {
        await courseApi.create({
          name: v.name,
          introduction: v.introduction,
          language: v.language || undefined,
          folder_id: v.folder_id ?? null,
        });
        message.success("已创建课程");
      }
      setModalOpen(false);
      void fetchData(pagination.current);
    } catch (e) {
      if (e instanceof Error && (e as unknown as { errorFields?: unknown[] }).errorFields) return;
      message.error(e instanceof Error ? e.message : "操作失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await courseApi.delete(id);
      message.success("已删除课程");
      // 删掉当前页最后一条时回退一页，避免停在空白页
      const nextPage =
        courses.length === 1 && pagination.current > 1 ? pagination.current - 1 : pagination.current;
      void fetchData(nextPage);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "删除失败");
    }
  };

  const enterCourse = (id: string) => navigate(`/courses/${id}`);

  const sortOrderOf = (field: SortField) =>
    sortField === field ? (sortOrder === "asc" ? "ascend" : "descend") : null;

  const columns: ColumnsType<Course> = [
    {
      title: "名称",
      dataIndex: "name",
      sorter: true,
      sortOrder: sortOrderOf("name"),
      ellipsis: true,
      render: (name: string) => (
        <Space size={6}>
          <BookOutlined className="text-blue-500" />
          <Text strong>{name}</Text>
        </Space>
      ),
    },
    {
      title: "介绍",
      dataIndex: "introduction",
      ellipsis: true,
      render: (v: string) => v || <Text type="secondary">暂无介绍</Text>,
    },
    {
      title: "文件目录",
      dataIndex: "folder_id",
      width: 200,
      ellipsis: true,
      render: (v: string | null) =>
        v ? (
          <Space size={6}>
            <FolderOutlined className="text-yellow-500" />
            <span>{folderPaths[v] ?? v}</span>
          </Space>
        ) : (
          <Text type="secondary">未设置</Text>
        ),
    },
    {
      title: "语言",
      dataIndex: "language",
      width: 110,
      render: (v: string | null) =>
        v ? <Tag color="blue">{languageLabel(v)}</Tag> : <Text type="secondary">未设置</Text>,
    },
    {
      title: "创建时间",
      dataIndex: "created_at",
      width: 190,
      sorter: true,
      sortOrder: sortOrderOf("created_at"),
      render: (v: string) => (v ? new Date(v).toLocaleString() : "-"),
    },
    {
      title: "操作",
      key: "actions",
      width: 200,
      render: (_, record) => (
        <Space size={0} onClick={(ev) => ev.stopPropagation()}>
          <Button
            type="link"
            size="small"
            icon={<ArrowRightOutlined />}
            onClick={() => enterCourse(record.id)}
          >
            进入
          </Button>
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => handleEdit(record)}
          />
          <Popconfirm title="确定删除该课程？" onConfirm={() => handleDelete(record.id)}>
            <Button type="link" size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <Title level={5} style={{ marginBottom: 4 }}>
            课程管理
          </Title>
          <Text type="secondary">
            {keyword
              ? `「${keyword}」匹配到 ${pagination.total} 门课程，点击行进入该课程`
              : `共 ${pagination.total} 门课程，点击行进入该课程，管理其中的章节与课节`}
          </Text>
        </div>
        <Space>
          <Input.Search
            placeholder="搜索课程名称或介绍"
            allowClear
            enterButton="搜索"
            value={keywordInput}
            onChange={(e) => setKeywordInput(e.target.value)}
            onSearch={handleSearch}
            style={{ width: 300 }}
          />
          <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate}>
            新建课程
          </Button>
        </Space>
      </div>

      <Card className="shadow-card" styles={{ body: { padding: 0 } }}>
        <Table<Course>
          columns={columns}
          dataSource={courses}
          rowKey="id"
          loading={loading}
          size="small"
          scroll={{ x: "max-content" }}
          pagination={{
            current: pagination.current,
            pageSize: pagination.pageSize,
            total: pagination.total,
            showSizeChanger: true,
            pageSizeOptions: PAGE_SIZE_OPTIONS,
            showQuickJumper: true,
            showTotal: (total) => `共 ${total} 门课程`,
          }}
          onChange={handleTableChange}
          onRow={(record) => ({
            onClick: () => enterCourse(record.id),
            className: "cursor-pointer hover:bg-gray-50",
          })}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={keyword ? `没有匹配「${keyword}」的课程` : "还没有课程"}
              >
                {keyword ? (
                  <Button
                    onClick={() => {
                      setKeywordInput("");
                      handleSearch("");
                    }}
                  >
                    清空搜索
                  </Button>
                ) : (
                  <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate}>
                    新建课程
                  </Button>
                )}
              </Empty>
            ),
          }}
        />
      </Card>

      <Modal
        title={editingCourseId ? "编辑课程" : "新建课程"}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={handleSubmit}
        confirmLoading={submitting}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="名称" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item
            name="folder_id"
            label="文件目录"
            tooltip="课程下上传的视频/音频/字幕/歌词，以及识别生成的字幕、歌词都归到这个目录"
            rules={[{ required: true, message: "请选择文件管理中的目录" }]}
            extra={
              folderOptions.length === 0
                ? "文件管理中还没有目录，请先到「文件管理」新建目录"
                : undefined
            }
          >
            <TreeSelect
              treeData={folderOptions}
              placeholder="选择文件管理中的目录"
              showSearch
              treeNodeFilterProp="title"
              treeDefaultExpandAll
              allowClear
            />
          </Form.Item>
          <Form.Item name="language" label="语言" tooltip="该课程下课节媒体的默认语言，新建课节时可单独调整">
            <Select
              options={LANGUAGE_OPTIONS}
              placeholder="选择语言（可不选）"
              allowClear
              style={{ width: 200 }}
            />
          </Form.Item>
          <Form.Item name="introduction" label="介绍">
            <TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
