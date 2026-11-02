import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  Modal,
  Popconfirm,
  Result,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  message,
} from "antd";
import { PlusOutlined, ReloadOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import {
  authApi,
  userApi,
  type AuthMeta,
  type AuthUser,
  type UserRole,
} from "@/services/api";
import { courseLanguageOptions, languageLabel, useLanguages } from "@/services/languages";
import { useAuthStore } from "@/stores";

const { Title, Paragraph, Text } = Typography;

const ROLE_COLORS: Record<string, string> = {
  user: "default",
  advanced: "blue",
  admin: "gold",
  superadmin: "red",
};

interface UserFormValues {
  username?: string;
  password?: string;
  display_name?: string;
  role: UserRole;
  default_language: string;
  enabled?: boolean;
}

export default function Users() {
  const [form] = Form.useForm<UserFormValues>();
  const languages = useLanguages();
  const currentUser = useAuthStore((s) => s.user);
  const canManage = useAuthStore((s) => s.can("manage_users"));

  const [users, setUsers] = useState<AuthUser[]>([]);
  const [meta, setMeta] = useState<AuthMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<AuthUser | null>(null);

  const isSuperAdmin = currentUser?.role === "superadmin";
  const roleOptions = (meta?.roles ?? [])
    .filter((r) => isSuperAdmin || r.value !== "superadmin")
    .map((r) => ({ value: r.value, label: r.label }));
  const languageOptions = courseLanguageOptions(languages);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await userApi.list();
      setUsers(res.users ?? []);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载用户失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!canManage) return;
    void load();
    authApi
      .meta()
      .then(setMeta)
      .catch(() => null);
  }, [canManage, load]);

  if (!canManage) {
    return (
      <Result
        status="403"
        title="没有权限"
        subTitle="用户管理仅对系统管理员和超级管理员开放。"
      />
    );
  }

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ role: "user", default_language: "zh" });
    setModalOpen(true);
  };

  const openEdit = (user: AuthUser) => {
    setEditing(user);
    form.resetFields();
    form.setFieldsValue({
      display_name: user.display_name,
      role: user.role,
      default_language: user.default_language,
      enabled: user.enabled,
    });
    setModalOpen(true);
  };

  const handleSave = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      if (editing) {
        await userApi.update(editing.id, {
          display_name: values.display_name,
          role: values.role,
          default_language: values.default_language,
          enabled: values.enabled,
          password: values.password?.trim() ? values.password : undefined,
        });
      } else {
        await userApi.create({
          username: values.username ?? "",
          password: values.password ?? "",
          role: values.role,
          display_name: values.display_name,
          default_language: values.default_language,
        });
      }
      message.success(editing ? "用户已更新" : "用户已创建");
      setModalOpen(false);
      setEditing(null);
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (user: AuthUser) => {
    try {
      await userApi.remove(user.id);
      message.success("已删除");
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "删除失败");
    }
  };

  const columns: ColumnsType<AuthUser> = [
    {
      title: "用户名",
      dataIndex: "username",
      key: "username",
      render: (_, row) => (
        <Space size={6}>
          <Text strong>{row.username}</Text>
          {row.id === currentUser?.id && <Tag color="processing">当前账号</Tag>}
          {!row.enabled && <Tag>已停用</Tag>}
        </Space>
      ),
    },
    { title: "显示名", dataIndex: "display_name", key: "display_name" },
    {
      title: "角色",
      dataIndex: "role",
      key: "role",
      render: (_, row) => <Tag color={ROLE_COLORS[row.role]}>{row.role_label}</Tag>,
    },
    {
      title: "默认语言",
      dataIndex: "default_language",
      key: "default_language",
      render: (_, row) => languageLabel(languages, row.default_language) || row.default_language,
    },
    {
      title: "最后登录",
      dataIndex: "last_login_at",
      key: "last_login_at",
      render: (_, row) =>
        row.last_login_at ? new Date(row.last_login_at).toLocaleString() : "-",
    },
    {
      title: "操作",
      key: "action",
      width: 160,
      render: (_, row) => {
        const locked = row.role === "superadmin" && !isSuperAdmin;
        return (
          <Space size="small">
            <Button type="link" size="small" disabled={locked} onClick={() => openEdit(row)}>
              编辑
            </Button>
            <Popconfirm
              title="删除该用户？"
              description="删除后该账号立即失效，历史解读记录保留。"
              okText="删除"
              okType="danger"
              cancelText="取消"
              disabled={locked || row.id === currentUser?.id}
              onConfirm={() => handleDelete(row)}
            >
              <Button
                type="link"
                size="small"
                danger
                disabled={locked || row.id === currentUser?.id}
              >
                删除
              </Button>
            </Popconfirm>
          </Space>
        );
      },
    },
  ];

  const permissionColumns: ColumnsType<{ label: string; value: string }> = [
    { title: "权限", dataIndex: "label", key: "label" },
    ...(meta?.roles ?? []).map((role) => ({
      title: role.label,
      key: role.value,
      align: "center" as const,
      render: (_: unknown, row: { value: string }) =>
        role.permissions.includes(row.value) ? <Tag color="green">可</Tag> : <Text type="secondary">—</Text>,
    })),
  ];

  return (
    <div className="space-y-4 max-w-6xl mx-auto">
      <div className="flex items-start justify-between gap-4">
        <div>
          <Title level={3} className="!mb-1">
            用户管理
          </Title>
          <Paragraph className="text-gray-500 !mb-0">
            账号的默认语言用于界面国际化和提问作答；角色决定可执行的操作。
          </Paragraph>
        </div>
        <Space>
          <Button icon={<ReloadOutlined />} loading={loading} onClick={() => load()}>
            刷新
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            新建用户
          </Button>
        </Space>
      </div>

      {!isSuperAdmin && (
        <Alert
          type="info"
          showIcon
          message="系统管理员不能创建或修改超级管理员账号"
          description="超级管理员账号只接受超级管理员本人的管理操作。"
        />
      )}

      <Card title="账号列表" className="shadow-card">
        <Table
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={users}
          size="small"
          pagination={{ pageSize: 20, showSizeChanger: false }}
        />
      </Card>

      <Card title="角色权限对照" className="shadow-card">
        <Table
          rowKey="value"
          size="small"
          pagination={false}
          columns={permissionColumns}
          dataSource={meta?.permissions ?? []}
        />
      </Card>

      <Modal
        title={editing ? `编辑用户 · ${editing.username}` : "新建用户"}
        open={modalOpen}
        onCancel={() => {
          setModalOpen(false);
          setEditing(null);
        }}
        onOk={handleSave}
        confirmLoading={saving}
        okText="保存"
        cancelText="取消"
        forceRender
        width={560}
      >
        <Form form={form} layout="vertical">
          {!editing && (
            <Form.Item
              name="username"
              label="用户名"
              rules={[{ required: true, min: 2, message: "用户名至少 2 个字符" }]}
            >
              <Input placeholder="登录用户名" autoComplete="off" />
            </Form.Item>
          )}
          <Form.Item
            name="display_name"
            label="显示名"
            extra={editing ? undefined : "留空则与用户名相同"}
          >
            <Input placeholder="界面上显示的名字" />
          </Form.Item>
          <Form.Item
            name="password"
            label={editing ? "重置密码" : "密码"}
            rules={
              editing
                ? [{ min: 6, message: "密码至少 6 位" }]
                : [{ required: true, min: 6, message: "密码至少 6 位" }]
            }
            extra={editing ? "留空表示不修改；修改后该账号会被强制下线" : undefined}
          >
            <Input.Password placeholder={editing ? "不修改请留空" : "至少 6 位"} autoComplete="new-password" />
          </Form.Item>
          <Form.Item name="role" label="角色" rules={[{ required: true }]}>
            <Select
              options={roleOptions}
              disabled={editing?.id === currentUser?.id}
              placeholder="选择角色"
            />
          </Form.Item>
          <Form.Item
            name="default_language"
            label="默认语言"
            rules={[{ required: true, message: "请选择默认语言" }]}
            extra="界面国际化与提问作答都使用该语言"
          >
            <Select options={languageOptions} />
          </Form.Item>
          {editing && (
            <Form.Item
              name="enabled"
              label="账号状态"
              valuePropName="checked"
              extra="停用后该账号立即无法登录"
            >
              <Switch checkedChildren="启用" unCheckedChildren="停用" />
            </Form.Item>
          )}
        </Form>
      </Modal>
    </div>
  );
}
