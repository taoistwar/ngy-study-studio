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
import { authApi, userApi, type AuthMeta, type AuthUser, type UserRole } from "@/services/api";
import { useAuthStore } from "@/stores";
import {
  UI_LANGUAGE_OPTIONS,
  localeToAccountLanguage,
  normalizeLocale,
  useI18n,
  type LocaleCode,
} from "@/i18n";

const { Title, Paragraph, Text } = Typography;

const ROLE_COLORS: Record<string, string> = {
  user: "default",
  advanced: "blue",
  admin: "gold",
  superadmin: "red",
};

const LANGUAGE_OPTIONS = UI_LANGUAGE_OPTIONS.map((item) => ({
  value: item.value,
  label: item.label,
}));

function languageLabelOf(value: string): string {
  return (
    UI_LANGUAGE_OPTIONS.find((item) => item.value === normalizeLocale(value))?.label ?? value
  );
}

interface UserFormValues {
  username?: string;
  password?: string;
  display_name?: string;
  role: UserRole;
  default_language: LocaleCode;
  enabled?: boolean;
}

export default function Users() {
  const { t } = useI18n();
  const [form] = Form.useForm<UserFormValues>();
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
    .map((r) => ({ value: r.value, label: t(`role.${r.value}`) }));

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await userApi.list();
      setUsers(res.users ?? []);
    } catch (e) {
      message.error(e instanceof Error ? e.message : t("users.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [t]);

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
      <Result status="403" title={t("users.noPermission")} subTitle={t("users.noPermissionDesc")} />
    );
  }

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ role: "user", default_language: "zh-CN" });
    setModalOpen(true);
  };

  const openEdit = (user: AuthUser) => {
    setEditing(user);
    form.resetFields();
    form.setFieldsValue({
      display_name: user.display_name,
      role: user.role,
      default_language: normalizeLocale(user.default_language),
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
          default_language: localeToAccountLanguage(values.default_language),
          enabled: values.enabled,
          password: values.password?.trim() ? values.password : undefined,
        });
      } else {
        await userApi.create({
          username: values.username ?? "",
          password: values.password ?? "",
          role: values.role,
          display_name: values.display_name,
          default_language: localeToAccountLanguage(values.default_language),
        });
      }
      message.success(editing ? t("users.updated") : t("users.created"));
      setModalOpen(false);
      setEditing(null);
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : t("common.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (user: AuthUser) => {
    try {
      await userApi.remove(user.id);
      message.success(t("common.deleted"));
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : t("common.deleteFailed"));
    }
  };

  const columns: ColumnsType<AuthUser> = [
    {
      title: t("users.username"),
      dataIndex: "username",
      key: "username",
      render: (_, row) => (
        <Space size={6}>
          <Text strong>{row.username}</Text>
          {row.id === currentUser?.id && <Tag color="processing">{t("users.current")}</Tag>}
          {!row.enabled && <Tag>{t("users.disabledTag")}</Tag>}
        </Space>
      ),
    },
    { title: t("users.displayName"), dataIndex: "display_name", key: "display_name" },
    {
      title: t("users.role"),
      dataIndex: "role",
      key: "role",
      render: (_, row) => (
        <Tag color={ROLE_COLORS[row.role]}>{t(`role.${row.role}`)}</Tag>
      ),
    },
    {
      title: t("users.defaultLanguage"),
      dataIndex: "default_language",
      key: "default_language",
      render: (_, row) => languageLabelOf(row.default_language),
    },
    {
      title: t("users.lastLogin"),
      dataIndex: "last_login_at",
      key: "last_login_at",
      render: (_, row) =>
        row.last_login_at ? new Date(row.last_login_at).toLocaleString() : "-",
    },
    {
      title: t("common.actions"),
      key: "action",
      width: 160,
      render: (_, row) => {
        const locked = row.role === "superadmin" && !isSuperAdmin;
        return (
          <Space size="small">
            <Button type="link" size="small" disabled={locked} onClick={() => openEdit(row)}>
              {t("common.edit")}
            </Button>
            <Popconfirm
              title={t("users.deleteConfirm")}
              description={t("users.deleteDesc")}
              okText={t("common.delete")}
              okType="danger"
              cancelText={t("common.cancel")}
              disabled={locked || row.id === currentUser?.id}
              onConfirm={() => handleDelete(row)}
            >
              <Button
                type="link"
                size="small"
                danger
                disabled={locked || row.id === currentUser?.id}
              >
                {t("common.delete")}
              </Button>
            </Popconfirm>
          </Space>
        );
      },
    },
  ];

  const permissionColumns: ColumnsType<{ label: string; value: string }> = [
    { title: t("users.permission"), dataIndex: "label", key: "label" },
    ...(meta?.roles ?? []).map((role) => ({
      title: t(`role.${role.value}`),
      key: role.value,
      align: "center" as const,
      render: (_: unknown, row: { value: string }) =>
        role.permissions.includes(row.value) ? (
          <Tag color="green">{t("users.allowed")}</Tag>
        ) : (
          <Text type="secondary">—</Text>
        ),
    })),
  ];

  return (
    <div className="space-y-4 max-w-6xl mx-auto">
      <div className="flex items-start justify-between gap-4">
        <div>
          <Title level={3} className="!mb-1">
            {t("users.title")}
          </Title>
          <Paragraph className="text-gray-500 !mb-0">{t("users.desc")}</Paragraph>
        </div>
        <Space>
          <Button icon={<ReloadOutlined />} loading={loading} onClick={() => load()}>
            {t("common.refresh")}
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            {t("users.new")}
          </Button>
        </Space>
      </div>

      {!isSuperAdmin && (
        <Alert
          type="info"
          showIcon
          message={t("users.adminCannotSuper")}
          description={t("users.adminCannotSuperDesc")}
        />
      )}

      <Card title={t("users.accountList")} className="shadow-card">
        <Table
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={users}
          size="small"
          pagination={{ pageSize: 20, showSizeChanger: false }}
        />
      </Card>

      <Card title={t("users.permissionTable")} className="shadow-card">
        <Table
          rowKey="value"
          size="small"
          pagination={false}
          columns={permissionColumns}
          dataSource={(meta?.permissions ?? []).map((p) => ({
            value: p.value,
            label: t(`perm.${p.value}`),
          }))}
        />
      </Card>

      <Modal
        title={editing ? t("users.editTitle", { username: editing.username }) : t("users.new")}
        open={modalOpen}
        onCancel={() => {
          setModalOpen(false);
          setEditing(null);
        }}
        onOk={handleSave}
        confirmLoading={saving}
        okText={t("common.save")}
        cancelText={t("common.cancel")}
        forceRender
        width={560}
      >
        <Form form={form} layout="vertical">
          {!editing && (
            <Form.Item
              name="username"
              label={t("users.username")}
              rules={[{ required: true, min: 2, message: t("users.usernameMin") }]}
            >
              <Input placeholder={t("users.usernamePlaceholder")} autoComplete="off" />
            </Form.Item>
          )}
          <Form.Item
            name="display_name"
            label={t("users.displayName")}
            extra={editing ? undefined : t("users.displayNameExtra")}
          >
            <Input placeholder={t("users.displayName")} />
          </Form.Item>
          <Form.Item
            name="password"
            label={editing ? t("users.passwordReset") : t("users.password")}
            rules={
              editing
                ? [{ min: 6, message: t("users.passwordMin") }]
                : [{ required: true, min: 6, message: t("users.passwordMin") }]
            }
            extra={editing ? t("users.passwordResetExtra") : undefined}
          >
            <Input.Password
              placeholder={
                editing ? t("users.passwordKeep") : t("users.passwordPlaceholder")
              }
              autoComplete="new-password"
            />
          </Form.Item>
          <Form.Item name="role" label={t("users.role")} rules={[{ required: true }]}>
            <Select
              options={roleOptions}
              disabled={editing?.id === currentUser?.id}
              placeholder={t("users.rolePlaceholder")}
            />
          </Form.Item>
          <Form.Item
            name="default_language"
            label={t("users.defaultLanguage")}
            rules={[{ required: true }]}
            extra={t("users.defaultLanguageExtra")}
          >
            <Select options={LANGUAGE_OPTIONS} />
          </Form.Item>
          {editing && (
            <Form.Item
              name="enabled"
              label={t("users.accountStatus")}
              valuePropName="checked"
              extra={t("users.accountStatusExtra")}
            >
              <Switch
                checkedChildren={t("common.enabled")}
                unCheckedChildren={t("common.disabled")}
              />
            </Form.Item>
          )}
        </Form>
      </Modal>
    </div>
  );
}
