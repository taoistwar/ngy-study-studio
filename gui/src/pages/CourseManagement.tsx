import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Card, Empty, Form, Input, Modal, Popconfirm, Spin, Typography, message } from "antd";
import {
  ArrowRightOutlined,
  BookOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import { courseSetApi, type CourseSet } from "@/services/api";

const { Title, Text } = Typography;
const { TextArea } = Input;

/**
 * 课程集管理：只负责课程集本身的增删改，点击卡片进入课程集详情
 * （详情页 /courses/:courseSetId 里管理目录与课程）。
 */
export default function CourseManagement() {
  const navigate = useNavigate();
  const [courseSets, setCourseSets] = useState<CourseSet[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingSetId, setEditingSetId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm();

  const loadCourseSets = async () => {
    setLoading(true);
    try {
      const res = await courseSetApi.list();
      setCourseSets(res.items ?? []);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载课程集失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCourseSets();
  }, []);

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
      void loadCourseSets();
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
      void loadCourseSets();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "删除失败");
    }
  };

  const enterSet = (id: string) => navigate(`/courses/${id}`);

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <Title level={5} style={{ marginBottom: 4 }}>
            课程集管理
          </Title>
          <Text type="secondary">
            共 {courseSets.length} 个课程集，点击卡片进入该课程集，管理其中的目录与课程
          </Text>
        </div>
        <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate}>
          新建课程集
        </Button>
      </div>

      {loading ? (
        <div className="py-16 flex justify-center">
          <Spin />
        </div>
      ) : courseSets.length === 0 ? (
        <Card size="small">
          <Empty description="还没有课程集">
            <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate}>
              新建课程集
            </Button>
          </Empty>
        </Card>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {courseSets.map((s) => (
            <Card
              key={s.id}
              size="small"
              hoverable
              onClick={() => enterSet(s.id)}
              title={
                <span className="flex items-center gap-2 min-w-0">
                  <BookOutlined className="text-blue-500" />
                  <Text strong ellipsis>
                    {s.name}
                  </Text>
                </span>
              }
              actions={[
                <Button
                  key="enter"
                  type="link"
                  size="small"
                  icon={<ArrowRightOutlined />}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    enterSet(s.id);
                  }}
                >
                  进入
                </Button>,
                <Button
                  key="edit"
                  type="link"
                  size="small"
                  icon={<EditOutlined />}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    handleEdit(s);
                  }}
                />,
                <Popconfirm key="delete" title="确定删除该课程集？" onConfirm={() => handleDelete(s.id)}>
                  <Button
                    type="link"
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    onClick={(ev) => ev.stopPropagation()}
                  />
                </Popconfirm>,
              ]}
            >
              <div className="h-16 overflow-hidden text-sm text-gray-600">{s.introduction || "暂无介绍"}</div>
              <Text type="secondary" className="text-xs">
                创建于 {new Date(s.created_at).toLocaleString()}
              </Text>
            </Card>
          ))}
        </div>
      )}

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
