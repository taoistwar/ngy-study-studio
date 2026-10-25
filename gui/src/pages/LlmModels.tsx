import { useState, useEffect, useMemo } from "react";
import {
  Card,
  Button,
  Typography,
  Input,
  Modal,
  Table,
  Alert,
  Spin,
  Empty,
  message,
  InputNumber,
  Select,
  Switch,
  Tag,
  Space,
  Popconfirm,
} from "antd";
import { PlusOutlined, DeleteOutlined, EditOutlined, CloudDownloadOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { llmApi, type LlmProvider, type LlmModelRow } from "@/services/api";

const { Title, Paragraph, Text } = Typography;

interface FetchedModel {
  id: string;
  name: string;
}

interface ModelForm {
  provider_id: string;
  id: string;
  name: string;
  input: string[];
  reasoning: boolean;
  contextWindow?: number;
  maxTokens?: number;
}

const EMPTY_FORM: ModelForm = {
  provider_id: "",
  id: "",
  name: "",
  input: ["text"],
  reasoning: false,
  contextWindow: 16000,
  maxTokens: 4096,
};

/** 模型管理：模型挂在提供方下，能力参数在此维护；限流 RPM 属于提供方，不在这里配 */
export default function LlmModels() {
  const [providers, setProviders] = useState<LlmProvider[]>([]);
  const [models, setModels] = useState<LlmModelRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [providerFilter, setProviderFilter] = useState<string>("");
  const [keyword, setKeyword] = useState("");

  const [modalVisible, setModalVisible] = useState(false);
  const [editing, setEditing] = useState<{ providerId: string; modelId: string } | null>(null);
  const [form, setForm] = useState<ModelForm>(EMPTY_FORM);
  const [submitLoading, setSubmitLoading] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState<string | null>(null);

  const [fetchLoading, setFetchLoading] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<FetchedModel[]>([]);
  const [fetchModalVisible, setFetchModalVisible] = useState(false);
  const [addingId, setAddingId] = useState<string | null>(null);

  const loadAll = async () => {
    setLoading(true);
    setError("");
    try {
      const [providerRes, modelRes] = await Promise.all([
        llmApi.listProviders(),
        llmApi.listAllModels(),
      ]);
      setProviders(providerRes.providers ?? []);
      setModels(modelRes.models ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const providerOptions = providers.map((p) => ({ value: p.id, label: p.name }));

  const filteredModels = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return models.filter((m) => {
      if (providerFilter && m.provider_id !== providerFilter) return false;
      if (!kw) return true;
      return m.id.toLowerCase().includes(kw) || (m.name ?? "").toLowerCase().includes(kw);
    });
  }, [models, providerFilter, keyword]);

  const currentProvider = providers.find((p) => p.id === providerFilter);

  const openAdd = () => {
    setEditing(null);
    setForm({ ...EMPTY_FORM, provider_id: providerFilter || providers[0]?.id || "" });
    setModalVisible(true);
  };

  const openEdit = (row: LlmModelRow) => {
    setEditing({ providerId: row.provider_id, modelId: row.id });
    setForm({
      provider_id: row.provider_id,
      id: row.id,
      name: row.name ?? "",
      input: Array.isArray(row.input) && row.input.length > 0 ? row.input : ["text"],
      reasoning: row.reasoning === true,
      contextWindow: row.contextWindow,
      maxTokens: row.maxTokens,
    });
    setModalVisible(true);
  };

  const handleSubmit = async () => {
    const modelId = form.id.trim();
    if (!form.provider_id) {
      setError("请选择提供方");
      return;
    }
    if (!modelId) {
      setError("模型 ID 不能为空");
      return;
    }
    const payload = {
      provider_id: editing?.providerId ?? form.provider_id,
      id: editing?.modelId ?? modelId,
      name: form.name.trim() || modelId,
      input: form.input,
      reasoning: form.reasoning,
      contextWindow: form.contextWindow,
      maxTokens: form.maxTokens,
    };
    setSubmitLoading(true);
    setError("");
    try {
      if (editing) {
        await llmApi.updateModel(payload);
      } else {
        await llmApi.createModel(payload);
      }
      setModalVisible(false);
      void loadAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSubmitLoading(false);
    }
  };

  const handleDelete = async (row: LlmModelRow) => {
    setDeleteLoading(`${row.provider_id}:${row.id}`);
    try {
      await llmApi.deleteModel({ provider_id: row.provider_id, id: row.id });
      message.success(`已删除模型 ${row.id}`);
      void loadAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除失败");
    } finally {
      setDeleteLoading(null);
    }
  };

  const handleFetchModels = async () => {
    if (!currentProvider) {
      message.warning("请先在上方选择要拉取的提供方");
      return;
    }
    setFetchLoading(true);
    setFetchedModels([]);
    try {
      const res = await llmApi.listModels({
        base_url: currentProvider.base_url,
        api_key: currentProvider.api_key,
      });
      setFetchedModels(res.models ?? []);
      setFetchModalVisible(true);
      if ((res.models?.length ?? 0) === 0) {
        message.info("该提供方未返回可用模型");
      }
    } catch (e) {
      message.error(e instanceof Error ? e.message : "获取模型列表失败");
    } finally {
      setFetchLoading(false);
    }
  };

  const handleAddFetched = async (model: FetchedModel) => {
    if (!currentProvider) return;
    setAddingId(model.id);
    try {
      await llmApi.createModel({
        provider_id: currentProvider.id,
        id: model.id,
        name: model.name || model.id,
        input: ["text"],
        reasoning: false,
        contextWindow: 16000,
        maxTokens: 4096,
      });
      message.success(`已添加模型：${model.name || model.id}`);
      void loadAll();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "添加失败");
    } finally {
      setAddingId(null);
    }
  };

  const existingIds = useMemo(
    () => new Set(models.filter((m) => m.provider_id === currentProvider?.id).map((m) => m.id)),
    [models, currentProvider?.id]
  );

  const columns: ColumnsType<LlmModelRow> = [
    {
      title: "提供方",
      dataIndex: "provider_name",
      key: "provider_name",
      width: 150,
      render: (name: string) => <Text>{name}</Text>,
    },
    {
      title: "模型 ID",
      dataIndex: "id",
      key: "id",
      ellipsis: true,
      render: (id: string) => <Text code>{id}</Text>,
    },
    {
      title: "名称",
      dataIndex: "name",
      key: "name",
      width: 180,
      ellipsis: true,
    },
    {
      title: "输入模态",
      dataIndex: "input",
      key: "input",
      width: 130,
      render: (input: string[] | undefined) => (
        <Space size={4} wrap>
          {(input ?? ["text"]).map((item) => (
            <Tag key={item}>{item}</Tag>
          ))}
        </Space>
      ),
    },
    {
      title: "推理",
      dataIndex: "reasoning",
      key: "reasoning",
      width: 80,
      render: (reasoning: boolean | undefined) =>
        reasoning ? <Tag color="blue">是</Tag> : <Text type="secondary">否</Text>,
    },
    {
      title: "上下文",
      dataIndex: "contextWindow",
      key: "contextWindow",
      width: 110,
      render: (val: number | undefined) => (val ? val.toLocaleString() : "-"),
    },
    {
      title: "maxTokens",
      dataIndex: "maxTokens",
      key: "maxTokens",
      width: 110,
      render: (val: number | undefined) => (val ? val.toLocaleString() : "-"),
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
            title="删除该模型？"
            okText="删除"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={() => handleDelete(record)}
          >
            <Button
              type="link"
              size="small"
              danger
              icon={<DeleteOutlined />}
              loading={deleteLoading === `${record.provider_id}:${record.id}`}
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
        <Title level={4}>模型管理</Title>
        <Paragraph type="secondary">
          维护各提供方下可用的模型（ID、名称、输入模态、上下文长度等）；限流 RPM 在「提供方管理」页按提供方配置。
        </Paragraph>
      </div>

      {error && (
        <Alert message={error} type="error" showIcon closable onClose={() => setError("")} />
      )}

      <Card
        title="模型列表"
        extra={
          <Space>
            <Button
              icon={<CloudDownloadOutlined />}
              loading={fetchLoading}
              disabled={!providerFilter}
              onClick={handleFetchModels}
            >
              从提供方拉取
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={openAdd} disabled={providers.length === 0}>
              添加模型
            </Button>
          </Space>
        }
      >
        <Space className="mb-3" wrap>
          <Select
            allowClear
            placeholder="全部提供方"
            value={providerFilter || undefined}
            onChange={(v) => setProviderFilter(v ?? "")}
            options={providerOptions}
            style={{ width: 200 }}
          />
          <Input.Search
            allowClear
            placeholder="搜索模型 ID / 名称"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            style={{ width: 260 }}
          />
          {providers.length === 0 && !loading ? (
            <Text type="secondary">尚未配置提供方，请先到「提供方管理」添加</Text>
          ) : null}
        </Space>

        {loading ? (
          <div className="flex justify-center py-8">
            <Spin />
          </div>
        ) : filteredModels.length === 0 ? (
          <Empty description="暂无模型" />
        ) : (
          <Table
            rowKey={(record) => `${record.provider_id}:${record.id}`}
            columns={columns}
            dataSource={filteredModels}
            size="middle"
            pagination={{ pageSize: 20, showSizeChanger: false }}
          />
        )}
      </Card>

      <Modal
        title={editing ? "编辑模型" : "添加模型"}
        open={modalVisible}
        onOk={handleSubmit}
        onCancel={() => setModalVisible(false)}
        confirmLoading={submitLoading}
        width={720}
        destroyOnClose
      >
        <div className="space-y-3 pt-2">
          <div>
            <span className="text-gray-600">提供方</span>
            <Select
              value={form.provider_id || undefined}
              onChange={(v) => setForm((prev) => ({ ...prev, provider_id: v }))}
              options={providerOptions}
              placeholder="选择提供方"
              disabled={!!editing}
              className="w-full"
            />
          </div>
          <div>
            <span className="text-gray-600">模型 ID</span>
            <Input
              value={form.id}
              onChange={(e) => setForm((prev) => ({ ...prev, id: e.target.value }))}
              placeholder="例如：MiniMax-Text-01"
              disabled={!!editing}
            />
            {editing ? (
              <div className="text-gray-500 text-xs mt-1">模型 ID 是标识，需要改名请删除后重新添加。</div>
            ) : null}
          </div>
          <div>
            <span className="text-gray-600">名称</span>
            <Input
              value={form.name}
              onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
              placeholder="模型显示名，留空用 ID"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <span className="text-gray-600">输入模态</span>
              <Select
                mode="multiple"
                value={form.input}
                onChange={(v) => setForm((prev) => ({ ...prev, input: v }))}
                options={[
                  { value: "text", label: "text" },
                  { value: "image", label: "image" },
                ]}
                className="w-full"
              />
            </div>
            <div>
              <span className="text-gray-600">推理模式</span>
              <div>
                <Switch
                  checked={form.reasoning}
                  onChange={(v) => setForm((prev) => ({ ...prev, reasoning: v }))}
                />
              </div>
            </div>
            <div>
              <span className="text-gray-600">上下文窗口</span>
              <InputNumber
                min={1}
                value={form.contextWindow}
                onChange={(v) => setForm((prev) => ({ ...prev, contextWindow: v ?? undefined }))}
                placeholder="16000"
                className="w-full"
              />
            </div>
            <div>
              <span className="text-gray-600">最大输出 tokens</span>
              <InputNumber
                min={1}
                value={form.maxTokens}
                onChange={(v) => setForm((prev) => ({ ...prev, maxTokens: v ?? undefined }))}
                placeholder="4096"
                className="w-full"
              />
            </div>
          </div>
        </div>
      </Modal>

      <Modal
        title={`可用模型列表${currentProvider ? ` · ${currentProvider.name}` : ""}`}
        open={fetchModalVisible}
        onCancel={() => setFetchModalVisible(false)}
        footer={null}
        width={620}
      >
        <p className="text-gray-500 text-sm mb-2">
          从提供方接口获取的模型，点击「添加」写入该提供方的模型列表。
        </p>
        {fetchedModels.length === 0 ? (
          <Empty description="暂无模型" />
        ) : (
          <Table
            rowKey="id"
            size="small"
            dataSource={fetchedModels}
            pagination={{ pageSize: 10 }}
            columns={[
              { title: "ID", dataIndex: "id", key: "id", ellipsis: true },
              { title: "名称", dataIndex: "name", key: "name", ellipsis: true },
              {
                title: "操作",
                key: "action",
                width: 110,
                render: (_, record) =>
                  existingIds.has(record.id) ? (
                    <Text type="secondary">已添加</Text>
                  ) : (
                    <Button
                      type="link"
                      size="small"
                      loading={addingId === record.id}
                      onClick={() => handleAddFetched(record)}
                    >
                      添加
                    </Button>
                  ),
              },
            ]}
          />
        )}
      </Modal>
    </div>
  );
}
