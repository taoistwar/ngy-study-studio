import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Alert, Button, Card, Dropdown, Form, Input, Typography } from "antd";
import { GlobalOutlined, LockOutlined, UserOutlined } from "@ant-design/icons";
import Logo from "@/components/Logo";
import { useAuthStore } from "@/stores";
import { UI_LANGUAGE_OPTIONS, useI18n, type LocaleCode } from "@/i18n";

const { Title, Text } = Typography;

interface LoginForm {
  username: string;
  password: string;
}

export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const token = useAuthStore((s) => s.token);
  const login = useAuthStore((s) => s.login);
  const { t, locale, setLocale } = useI18n();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const from = (location.state as { from?: string } | null)?.from || "/";

  useEffect(() => {
    if (token) navigate(from, { replace: true });
  }, [token, from, navigate]);

  const handleSubmit = async (values: LoginForm) => {
    setLoading(true);
    setError("");
    try {
      await login(values.username.trim(), values.password);
      navigate(from, { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : t("auth.loginFailed"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-100 to-blue-50 dark:from-slate-900 dark:to-slate-800 px-4">
      <Card className="w-full max-w-md shadow-card" bordered={false}>
        <div className="flex items-start justify-between mb-6">
          <div className="flex items-center gap-3">
            <Logo size={44} />
            <div>
              <Title level={4} className="!mb-0">
                Study Studio
              </Title>
              <Text type="secondary" className="text-xs">
                {t("auth.loginSubtitle")}
              </Text>
            </div>
          </div>
          <Dropdown
            trigger={["click"]}
            placement="bottomRight"
            menu={{
              items: UI_LANGUAGE_OPTIONS.map((item) => ({ key: item.value, label: item.label })),
              selectable: true,
              selectedKeys: [locale],
              onClick: ({ key }) => setLocale(key as LocaleCode),
            }}
          >
            <Button
              type="text"
              size="small"
              icon={<GlobalOutlined />}
              aria-label={t("auth.uiLanguage")}
            />
          </Dropdown>
        </div>

        {error && (
          <Alert
            type="error"
            showIcon
            message={error}
            className="mb-4"
            closable
            onClose={() => setError("")}
          />
        )}

        <Form<LoginForm>
          layout="vertical"
          onFinish={handleSubmit}
          disabled={loading}
          requiredMark={false}
        >
          <Form.Item
            name="username"
            label={t("auth.username")}
            rules={[{ required: true, message: t("auth.usernameRequired") }]}
          >
            <Input
              size="large"
              prefix={<UserOutlined />}
              placeholder={t("auth.username")}
              autoComplete="username"
              autoFocus
            />
          </Form.Item>
          <Form.Item
            name="password"
            label={t("auth.password")}
            rules={[{ required: true, message: t("auth.passwordRequired") }]}
          >
            <Input.Password
              size="large"
              prefix={<LockOutlined />}
              placeholder={t("auth.password")}
              autoComplete="current-password"
            />
          </Form.Item>
          <Button type="primary" size="large" htmlType="submit" block loading={loading}>
            {t("auth.login")}
          </Button>
        </Form>

        <Text type="secondary" className="text-xs block mt-4 leading-5">
          {t("auth.bootstrapHint", { username: "admin", password: "admin123" })}
        </Text>
      </Card>
    </div>
  );
}
