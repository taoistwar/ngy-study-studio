import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Alert, Button, Card, Form, Input, Typography } from "antd";
import { LockOutlined, UserOutlined } from "@ant-design/icons";
import Logo from "@/components/Logo";
import { useAuthStore } from "@/stores";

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
      setError(e instanceof Error ? e.message : "登录失败");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-100 to-blue-50 dark:from-slate-900 dark:to-slate-800 px-4">
      <Card className="w-full max-w-md shadow-card" bordered={false}>
        <div className="flex items-center gap-3 mb-6">
          <Logo size={44} />
          <div>
            <Title level={4} className="!mb-0">
              Study Studio
            </Title>
            <Text type="secondary" className="text-xs">
              多媒体学习工作台 · 请先登录
            </Text>
          </div>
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

        <Form<LoginForm> layout="vertical" onFinish={handleSubmit} disabled={loading} requiredMark={false}>
          <Form.Item
            name="username"
            label="用户名"
            rules={[{ required: true, message: "请输入用户名" }]}
          >
            <Input
              size="large"
              prefix={<UserOutlined />}
              placeholder="用户名"
              autoComplete="username"
              autoFocus
            />
          </Form.Item>
          <Form.Item
            name="password"
            label="密码"
            rules={[{ required: true, message: "请输入密码" }]}
          >
            <Input.Password
              size="large"
              prefix={<LockOutlined />}
              placeholder="密码"
              autoComplete="current-password"
            />
          </Form.Item>
          <Button type="primary" size="large" htmlType="submit" block loading={loading}>
            登录
          </Button>
        </Form>

        <Text type="secondary" className="text-xs block mt-4 leading-5">
          首次启动会自动创建超级管理员账号 <Text code>admin</Text>，默认密码{" "}
          <Text code>admin123</Text>（可用环境变量 <Text code>ADMIN_PASSWORD</Text> 覆盖）。
          登录后请立即在右上角账号菜单里修改密码。
        </Text>
      </Card>
    </div>
  );
}
