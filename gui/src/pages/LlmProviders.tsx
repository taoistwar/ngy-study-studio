import { useState, useEffect } from "react";
import { Card, Button, Typography, Input, Modal, Table, Alert, Spin, Empty, message, InputNumber, Popconfirm } from "antd";
import { PlusOutlined, DeleteOutlined, EditOutlined, CheckCircleOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { llmApi, type LlmProvider } from "@/services/api";

const { Title, Paragraph, Text } = Typography;

/** 提供方管理：只管连接信息与限流；模型列表在「模型管理」页维护 */
export default function LlmProviders() {
  const [providers, setProviders] = useState<LlmProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [modalVisible, setModalVisible] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formName, setFormName] = useState("");
  const [formBaseUrl, setFormBaseUrl] = useState("");
  const [formApiKey, setFormApiKey] = useState("");
  const [formApiType, setFormApiType] = useState("openai-completions");
  const [formRpm, setFormRpm] = useState(0);
  const [submitLoading, setSubmitLoading] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState<string | null>(null);
  const [validateLoading, setValidateLoading] = useState(false);

  const loadProviders = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await llmApi.listProviders();
      setProviders(res.providers ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadProviders();
  }, []);

  const openAdd = () => {
    setEditingId(null);
    setFormName("");
    setFormBaseUrl("");
    setFormApiKey("");
    setFormApiType("openai-completions");
    setFormRpm(0);
    setModalVisible(true);
  };

  const openEdit = (p: LlmProvider) => {
    setEditingId(p.id);
    setFormName(p.name);
    setFormBaseUrl(p.base_url);
    setFormApiKey(p.api_key);
    setFormApiType(p.api_type || "openai-completions");
    setFormRpm(p.rpm ?? 0);
    setModalVisible(true);
  };

  const handleSubmit = async () => {
    if (!formName.trim()) {
      setError("名称不能为空");
      return;
    }
    if (!formBaseUrl.trim()) {
      setError("Base URL 不能为空");
      return;
    }
    setSubmitLoading(true);
    setError("");
    const payload = {
      name: formName.trim(),
      base_url: formBaseUrl.trim(),
      api_key: formApiKey,
      api_type: formApiType.trim() || "openai-completions",
      rpm: formRpm ?? 0,
    };
    try {
      if (editingId) {
        await llmApi.updateProvider(editingId, payload);
      } else {
        await llmApi.createProvider(payload);
      }
      setModalVisible(false);
      void loadProviders();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSubmitLoading(false);
    }
  };

  const handleDelete = async (id: string) => {
    setDeleteLoading(id);
    try {
      await llmApi.deleteProvider(id);
      message.success("已删除提供方及其模型配置");
      void loadProviders();
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除失败");
    } finally {
      setDeleteLoading(null);
    }
  };

  const handleValidate = async () => {
    if (!formBaseUrl.trim()) {
      message.warning("请先填写 Base URL");
      return;
    }
    setValidateLoading(true);
    try {
      await llmApi.validateProvider({ base_url: formBaseUrl.trim(), api_key: formApiKey });
      message.success("配置正确，连接成功");
    } catch (e) {
      message.error(e instanceof Error ? e.message : "校验失败");
    } finally {
      setValidateLoading(false);
    }
  };

  const columns: ColumnsType<LlmProvider> = [
    {
      title: "名称",
      dataIndex: "name",
      key: "name",
      render: (name: string, record) => (
        <div>
          <Text strong>{name}</Text>
          <div className="text-gray-500 text-xs mt-0.5">
            {record.models?.length ? `${record.models.length} 个模型` : "未配置模型"}
          </div>
        </div>
      ),
    },
    {
      title: "Base URL",
      dataIndex: "base_url",
      key: "base_url",
      ellipsis: true,
      render: (url: string) => <Text type="secondary" className="text-xs">{url}</Text>,
    },
    {
      title: "API 类型",
      dataIndex: "api_type",
      key: "api_type",
      width: 170,
    },
    {
      title: "限流 RPM",
      dataIndex: "rpm",
      key: "rpm",
      width: 120,
      render: (rpm: number) =>
        rpm > 0 ? <Text>{rpm} 次/分</Text> : <Text type="secondary">不限</Text>,
    },
    {
      title: "操作",
      key: "action",
      width: 150,
      render: (_, record) => (
        <>
          <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEdit(record)}>
            编辑
          </Button>
          <Popconfirm
            title="删除该提供方？"
            description="其下的模型配置会一并删除，已生成的解读记录不受影响。"
            okText="删除"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={() => handleDelete(record.id)}
          >
            <Button
              type="link"
              size="small"
              danger
              icon={<DeleteOutlined />}
              loading={deleteLoading === record.id}
            >
              删除
            </Button>
          </Popconfirm>
        </>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div>
        <Title level={4}>提供方管理</Title>
        <Paragraph type="secondary">
          配置 OpenAI 兼容的大模型服务连接信息（Base URL、API Key、API 类型）与提供方级 RPM 限流；
          提供方下的模型在「模型管理」页维护。
        </Paragraph>
      </div>

      {error && (
        <Alert message={error} type="error" showIcon closable onClose={() => setError("")} />
      )}

      <Card
        title="提供方列表"
        extra={
          <Button type="primary" icon={<PlusOutlined />} onClick={openAdd}>
            添加提供方
          </Button>
        }
      >
        {loading ? (
          <div className="flex justify-center py-8">
            <Spin />
          </div>
        ) : providers.length === 0 ? (
          <Empty description="暂无提供方，点击「添加提供方」添加" />
        ) : (
          <Table
            rowKey="id"
            columns={columns}
            dataSource={providers}
            pagination={false}
            size="middle"
          />
        )}
      </Card>

      <Modal
        title={editingId ? "编辑提供方" : "添加提供方"}
        open={modalVisible}
        onOk={handleSubmit}
        onCancel={() => setModalVisible(false)}
        confirmLoading={submitLoading}
        width={640}
        destroyOnClose
      >
        <div className="space-y-3 pt-2">
          <div>
            <span className="text-gray-600">名称</span>
            <Input value={formName} onChange={(e) => setFormName(e.target.value)} placeholder="例如：MiniMax" />
          </div>
          <div>
            <span className="text-gray-600">Base URL</span>
            <Input
              value={formBaseUrl}
              onChange={(e) => setFormBaseUrl(e.target.value)}
              placeholder="https://api.example.com/v1"
            />
          </div>
          <div>
            <span className="text-gray-600">API Key</span>
            <Input.Password
              value={formApiKey}
              onChange={(e) => setFormApiKey(e.target.value)}
              placeholder="sk-..."
            />
            <div className="mt-2">
              <Button icon={<CheckCircleOutlined />} loading={validateLoading} onClick={handleValidate}>
                校验配置
              </Button>
            </div>
          </div>
          <div>
            <span className="text-gray-600">API 类型</span>
            <Input
              value={formApiType}
              onChange={(e) => setFormApiType(e.target.value)}
              placeholder="openai-completions"
            />
          </div>
          <div>
            <span className="text-gray-600">限流 RPM（次/分）</span>
            <InputNumber
              min={0}
              precision={0}
              value={formRpm}
              onChange={(v) => setFormRpm(v ?? 0)}
              placeholder="0（不限）"
              className="w-full"
            />
            <div className="text-gray-500 text-xs mt-1">
              按「提供方 + Base URL」共享配额，该提供方下的所有模型共用这一份；0 表示不限，超出后请求排队等待。
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
