import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Button,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Space,
  Table,
  Typography,
  message,
} from "antd";
import {
  ArrowRightOutlined,
  BookOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import type { ColumnsType, TableProps } from "antd/es/table";
import { courseSetApi, type CourseSet } from "@/services/api";

const { Title, Text } = Typography;
const { TextArea } = Input;

const PAGE_SIZE_OPTIONS = [20, 50, 100];

type SortField = "created_at" | "name";
type SortOrder = "asc" | "desc";

/**
 * 课程集管理：只负责课程集本身的增删改，点击行进入课程集详情
 * （详情页 /courses/:courseSetId 里管理目录与课程）。
 * 课程集可能上万，列表走服务端搜索 + 分页，不做全量加载。
 */
export default function CourseManagement() {
  const navigate = useNavigate();
  const [courseSets, setCourseSets] = useState<CourseSet[]>([]);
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
  const [editingSetId, setEditingSetId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm();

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
      const res = await courseSetApi.list({
        page,
        page_size: size,
        search: kw.trim() || undefined,
        sort_by: sBy ?? undefined,
        sort_order: sOrder ?? undefined,
      });
      setCourseSets(res.items ?? []);
      setPagination({ current: page, pageSize: size, total: res.total ?? 0 });
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载课程集失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchData(1);
  }, []);

  const handleSearch = (value: string) => {
    const kw = value.trim();
    setKeyword(kw);
    void fetchData(1, { keyword: kw });
  };

  const handleTableChange: TableProps<CourseSet>["onChange"] = (pg, _filters, sorter) => {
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
    setEditingSetId(null);
    form.setFieldsValue({ name: "", introduction: "" });
    setModalOpen(true);
  };

  const handleEdit = (s: CourseSet) => {
    setEditingSetId(s.id);
    form.setFieldsValue({ name: s.name, introduction: s.introduction });
    setModalOpen(true);
  };

  const handleSubmit = async () => {
    try {
      const v = await form.validateFields();
      setSubmitting(true);
      if (editingSetId) {
        await courseSetApi.update(editingSetId, { name: v.name, introduction: v.introduction });
        message.success("已更新课程集");
      } else {
        await courseSetApi.create({ name: v.name, introduction: v.introduction });
        message.success("已创建课程集");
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
      await courseSetApi.delete(id);
      message.success("已删除课程集");
      // 删掉当前页最后一条时回退一页，避免停在空白页
      const nextPage =
        courseSets.length === 1 && pagination.current > 1 ? pagination.current - 1 : pagination.current;
      void fetchData(nextPage);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "删除失败");
    }
  };

  const enterSet = (id: string) => navigate(`/courses/${id}`);

  const sortOrderOf = (field: SortField) =>
    sortField === field ? (sortOrder === "asc" ? "ascend" : "descend") : null;

  const columns: ColumnsType<CourseSet> = [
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
            onClick={() => enterSet(record.id)}
          >
            进入
          </Button>
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => handleEdit(record)}
          />
          <Popconfirm title="确定删除该课程集？" onConfirm={() => handleDelete(record.id)}>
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
            课程集管理
          </Title>
          <Text type="secondary">
            {keyword
              ? `「${keyword}」匹配到 ${pagination.total} 个课程集，点击行进入该课程集`
              : `共 ${pagination.total} 个课程集，点击行进入该课程集，管理其中的目录与课程`}
          </Text>
        </div>
        <Space>
          <Input.Search
            placeholder="搜索课程集名称或介绍"
            allowClear
            enterButton="搜索"
            value={keywordInput}
            onChange={(e) => setKeywordInput(e.target.value)}
            onSearch={handleSearch}
            style={{ width: 300 }}
          />
          <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate}>
            新建课程集
          </Button>
        </Space>
      </div>

      <Table<CourseSet>
        columns={columns}
        dataSource={courseSets}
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
          showTotal: (total) => `共 ${total} 个课程集`,
        }}
        onChange={handleTableChange}
        onRow={(record) => ({
          onClick: () => enterSet(record.id),
          className: "cursor-pointer hover:bg-gray-50",
        })}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={keyword ? `没有匹配「${keyword}」的课程集` : "还没有课程集"}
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
                  新建课程集
                </Button>
              )}
            </Empty>
          ),
        }}
      />

      <Modal
        title={editingSetId ? "编辑课程集" : "新建课程集"}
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
          <Form.Item name="introduction" label="介绍">
            <TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
