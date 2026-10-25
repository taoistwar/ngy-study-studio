import { useState, useEffect } from "react";
import { Card, Button, Typography, Input, Modal, Table, Alert, Spin, Empty, message, Tabs, InputNumber, Select, Switch } from "antd";
import { PlusOutlined, DeleteOutlined, EditOutlined, CheckCircleOutlined, UnorderedListOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { llmApi, type LlmProvider } from "@/services/api";

const { Title, Paragraph, Text } = Typography;
const { TextArea } = Input;

interface FetchedModel {
  id: string;
  name: string;
}

/** 模型列表中的一项，与 JSON 数组元素一致 */
interface ModelRow {
  id: string;
  name?: string;
  /** 支持的输入模态：text=纯文本，image=支持图片 */
  input?: string[];
  /** 是否支持推理模式（如 o1 思维链） */
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  /** 每分钟最多请求次数，0 或留空表示不限 */
  rpm?: number;
  [key: string]: unknown;
}

export default function LlmManagement() {
  const [providers, setProviders] = useState<LlmProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>("");

  const [modalVisible, setModalVisible] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formName, setFormName] = useState("");
  const [formBaseUrl, setFormBaseUrl] = useState("");
  const [formApiKey, setFormApiKey] = useState("");
  const [formApiType, setFormApiType] = useState("openai-completions");
  const [formModelsJson, setFormModelsJson] = useState("[]");
  const [submitLoading, setSubmitLoading] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState<string | null>(null);
  const [validateLoading, setValidateLoading] = useState(false);
  const [listModelsLoading, setListModelsLoading] = useState(false);
  const [listModelsModalVisible, setListModelsModalVisible] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<FetchedModel[]>([]);
  /** 模型列表 Tab：'json' | 'list' */
  const [modelsTab, setModelsTab] = useState<"json" | "list">("list");
  /** 列表 Tab 下的模型数据，与 formModelsJson 同步 */
  const [listModels, setListModels] = useState<ModelRow[]>([]);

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
    loadProviders();
  }, []);

  const parseModelsJson = (json: string): ModelRow[] => {
    try {
      const arr = JSON.parse(json || "[]");
      return Array.isArray(arr) ? arr.map((m) => ({ ...m, id: m?.id ?? "", name: m?.name ?? m?.id ?? "" })) : [];
    } catch {
      return [];
    }
  };

  const openAdd = () => {
    setEditingId(null);
    setFormName("");
    setFormBaseUrl("");
    setFormApiKey("");
    setFormApiType("openai-completions");
    const initial = `[
  {
    "id": "model-id",
    "name": "模型显示名",
    "input": ["text"],
    "reasoning": false,
    "contextWindow": 16000,
    "maxTokens": 4096,
    "rpm": 0
  }
]`;
    setFormModelsJson(initial);
    setListModels(parseModelsJson(initial));
    setModelsTab("list");
    setModalVisible(true);
  };

  const openEdit = (p: LlmProvider) => {
    setEditingId(p.id);
    setFormName(p.name);
    setFormBaseUrl(p.base_url);
    setFormApiKey(p.api_key);
    setFormApiType(p.api_type || "openai-completions");
    const json = JSON.stringify(p.models ?? [], null, 2);
    setFormModelsJson(json);
    setListModels(parseModelsJson(json));
    setModelsTab("list");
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
    let models: Record<string, unknown>[] = [];
    if (modelsTab === "list") {
      setFormModelsJson(JSON.stringify(listModels, null, 2));
      models = listModels.map((m) => ({ ...m }));
    } else {
      try {
        models = JSON.parse(formModelsJson || "[]");
        if (!Array.isArray(models)) models = [];
      } catch {
        setError("models 必须是合法的 JSON 数组");
        return;
      }
    }
    setSubmitLoading(true);
    setError("");
    try {
      if (editingId) {
        await llmApi.updateProvider(editingId, {
          name: formName.trim(),
          base_url: formBaseUrl.trim(),
          api_key: formApiKey,
          api_type: formApiType.trim() || "openai-completions",
          models,
        });
      } else {
        await llmApi.createProvider({
          name: formName.trim(),
          base_url: formBaseUrl.trim(),
          api_key: formApiKey,
          api_type: formApiType.trim() || "openai-completions",
          models,
        });
      }
      setModalVisible(false);
      loadProviders();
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
      loadProviders();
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

  const handleListModels = async () => {
    if (!formBaseUrl.trim()) {
      message.warning("请先填写 Base URL");
      return;
    }
    setListModelsLoading(true);
    setFetchedModels([]);
    try {
      const res = await llmApi.listModels({ base_url: formBaseUrl.trim(), api_key: formApiKey });
      setFetchedModels(res.models ?? []);
      setListModelsModalVisible(true);
      if ((res.models?.length ?? 0) === 0) {
        message.info("该提供方未返回可用模型");
      }
    } catch (e) {
      message.error(e instanceof Error ? e.message : "获取模型列表失败");
    } finally {
      setListModelsLoading(false);
    }
  };

  const handleAddModel = (model: FetchedModel) => {
    let arr: ModelRow[] = parseModelsJson(formModelsJson);
    if (arr.some((m) => m.id === model.id)) {
      message.info("该模型已在列表中");
      return;
    }
    const newRow: ModelRow = {
      id: model.id,
      name: model.name || model.id,
      input: ["text"],
      reasoning: false,
      contextWindow: 16000,
      maxTokens: 4096,
      rpm: 0,
    };
    arr = [...arr, newRow];
    setFormModelsJson(JSON.stringify(arr, null, 2));
    setListModels(arr);
    message.success(`已添加模型：${model.name || model.id}`);
  };

  /** 切换模型列表 Tab 时同步数据 */
  const handleModelsTabChange = (key: string) => {
    if (key === "list") {
      const parsed = parseModelsJson(formModelsJson);
      setListModels(parsed);
      setModelsTab("list");
    } else {
      setFormModelsJson(JSON.stringify(listModels, null, 2));
      setModelsTab("json");
    }
  };

  const updateListModel = (index: number, field: keyof ModelRow, value: unknown) => {
    setListModels((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], [field]: value };
      return next;
    });
  };

  const removeListModel = (index: number) => {
    setListModels((prev) => prev.filter((_, i) => i !== index));
  };

  const addEmptyListModel = () => {
    setListModels((prev) => [
      ...prev,
      { id: "", name: "", input: ["text"], reasoning: false, contextWindow: 16000, maxTokens: 4096, rpm: 0 },
    ]);
  };

  const columns: ColumnsType<LlmProvider> = [
    {
      title: "名称",
      dataIndex: "name",
      key: "name",
      render: (name: string, record) => (
        <div>
          <Text strong>{name}</Text>
          {record.models?.length ? (
            <div className="text-gray-500 text-xs mt-0.5">
              {record.models.length} 个模型
            </div>
          ) : null}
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
      width: 160,
    },
    {
      title: "操作",
      key: "action",
      width: 140,
      render: (_, record) => (
        <>
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => openEdit(record)}
          >
            编辑
          </Button>
          <Button
            type="link"
            size="small"
            danger
            icon={<DeleteOutlined />}
            loading={deleteLoading === record.id}
            onClick={() => handleDelete(record.id)}
          >
            删除
          </Button>
        </>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div>
        <Title level={4}>大模型管理</Title>
        <Paragraph type="secondary">
          添加 OpenAI 兼容的大模型服务（baseUrl、apiKey、api 类型及模型列表），用于解读等功能。
        </Paragraph>
      </div>

      {error && (
        <Alert
          message={error}
          type="error"
          showIcon
          closable
          onClose={() => setError("")}
        />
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
        width={960}
        destroyOnClose
      >
        <div className="space-y-3 pt-2">
          <div>
            <span className="text-gray-600">名称</span>
            <Input
              value={formName}
              onChange={(e) => setFormName(e.target.value)}
              placeholder="例如：MiniMax"
            />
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
            <div className="flex gap-2 mt-2">
              <Button
                icon={<CheckCircleOutlined />}
                loading={validateLoading}
                onClick={handleValidate}
              >
                校验配置
              </Button>
              <Button
                icon={<UnorderedListOutlined />}
                loading={listModelsLoading}
                onClick={handleListModels}
              >
                列出模型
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
            <span className="text-gray-600">模型列表</span>
            <Tabs
              activeKey={modelsTab}
              onChange={handleModelsTabChange}
              className="mt-1"
              items={[
                {
                  key: "json",
                  label: "JSON 数组",
                  children: (
                    <TextArea
                      value={formModelsJson}
                      onChange={(e) => setFormModelsJson(e.target.value)}
                      rows={8}
                      placeholder='[{"id":"model-id","name":"显示名","input":["text"],"reasoning":false,"contextWindow":16000,"maxTokens":4096,"rpm":0}]'
                    />
                  ),
                },
                {
                  key: "list",
                  label: "列表",
                  children: (
                    <div>
                      <Button type="dashed" icon={<PlusOutlined />} onClick={addEmptyListModel} className="mb-2">
                        添加模型
                      </Button>
                      {listModels.length === 0 ? (
                        <Empty description="暂无模型，可切换 JSON 编辑或点击添加" />
                      ) : (
                        <Table
                          size="small"
                          pagination={false}
                          dataSource={listModels.map((m, i) => ({ ...m, _index: i }))}
                          rowKey={(_, i) => String(i)}
                          columns={[
                            {
                              title: "ID",
                              dataIndex: "id",
                              width: 140,
                              render: (val: string, record: ModelRow & { _index: number }) => (
                                <Input
                                  value={val}
                                  onChange={(e) => updateListModel(record._index, "id", e.target.value)}
                                  placeholder="model-id"
                                />
                              ),
                            },
                            {
                              title: "名称",
                              dataIndex: "name",
                              width: 140,
                              render: (val: string, record: ModelRow & { _index: number }) => (
                                <Input
                                  value={val ?? ""}
                                  onChange={(e) => updateListModel(record._index, "name", e.target.value)}
                                  placeholder="显示名"
                                />
                              ),
                            },
                            {
                              title: "input",
                              dataIndex: "input",
                              width: 140,
                              render: (val: string[] | undefined, record: ModelRow & { _index: number }) => (
                                <Select
                                  mode="multiple"
                                  value={Array.isArray(val) ? val : ["text"]}
                                  onChange={(v) => updateListModel(record._index, "input", v)}
                                  options={[
                                    { value: "text", label: "text" },
                                    { value: "image", label: "image" },
                                  ]}
                                  placeholder="输入模态"
                                  className="w-full"
                                />
                              ),
                            },
                            {
                              title: "reasoning",
                              dataIndex: "reasoning",
                              width: 90,
                              render: (val: boolean | undefined, record: ModelRow & { _index: number }) => (
                                <Switch
                                  checked={val === true}
                                  onChange={(v) => updateListModel(record._index, "reasoning", v)}
                                />
                              ),
                            },
                            {
                              title: "contextWindow",
                              dataIndex: "contextWindow",
                              width: 110,
                              render: (val: number | undefined, record: ModelRow & { _index: number }) => (
                                <InputNumber
                                  min={1}
                                  value={val}
                                  onChange={(v) => updateListModel(record._index, "contextWindow", v ?? undefined)}
                                  placeholder="16000"
                                  className="w-full"
                                />
                              ),
                            },
                            {
                              title: "maxTokens",
                              dataIndex: "maxTokens",
                              width: 100,
                              render: (val: number | undefined, record: ModelRow & { _index: number }) => (
                                <InputNumber
                                  min={1}
                                  value={val}
                                  onChange={(v) => updateListModel(record._index, "maxTokens", v ?? undefined)}
                                  placeholder="4096"
                                  className="w-full"
                                />
                              ),
                            },
                            {
                              title: "RPM",
                              dataIndex: "rpm",
                              width: 96,
                              render: (val: number | undefined, record: ModelRow & { _index: number }) => (
                                <InputNumber
                                  min={0}
                                  precision={0}
                                  value={val ?? 0}
                                  onChange={(v) => updateListModel(record._index, "rpm", v ?? 0)}
                                  placeholder="0（不限）"
                                  className="w-full"
                                />
                              ),
                            },
                            {
                              title: "操作",
                              key: "action",
                              width: 80,
                              render: (_, record: ModelRow & { _index: number }) => (
                                <Button
                                  type="link"
                                  size="small"
                                  danger
                                  icon={<DeleteOutlined />}
                                  onClick={() => removeListModel(record._index)}
                                >
                                  删除
                                </Button>
                              ),
                            },
                          ]}
                        />
                      )}
                    </div>
                  ),
                },
              ]}
            />
            <div className="text-gray-500 text-xs mt-1">
              RPM 为每分钟最多请求次数，0 或留空表示不限；按「提供方 + 模型」分别计数，超出后请求会排队等待。
            </div>
          </div>
        </div>
      </Modal>

      <Modal
        title="可用模型列表"
        open={listModelsModalVisible}
        onCancel={() => setListModelsModalVisible(false)}
        footer={null}
        width={560}
      >
        <p className="text-gray-500 text-sm mb-2">从提供方获取的模型，点击「添加模型」可加入下方模型列表 JSON。</p>
        {fetchedModels.length === 0 ? (
          <Empty description="暂无模型" />
        ) : (
          <Table
            rowKey="id"
            size="small"
            dataSource={fetchedModels}
            columns={[
              { title: "ID", dataIndex: "id", key: "id", ellipsis: true },
              { title: "名称", dataIndex: "name", key: "name", ellipsis: true },
              {
                title: "操作",
                key: "action",
                width: 100,
                render: (_, record) => (
                  <Button type="link" size="small" onClick={() => handleAddModel(record)}>
                    添加模型
                  </Button>
                ),
              },
            ]}
            pagination={{ pageSize: 10 }}
          />
        )}
      </Modal>
    </div>
  );
}
