import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Form,
  InputNumber,
  Popconfirm,
  Row,
  Space,
  Switch,
  Tag,
  Typography,
  message,
} from "antd";
import {
  ClearOutlined,
  InfoCircleOutlined,
  ReloadOutlined,
  SaveOutlined,
} from "@ant-design/icons";
import dayjs from "dayjs";
import {
  settingsApi,
  type AppSettings,
  type AppSettingsResponse,
  type GpuRuntimeStatus,
} from "@/services/api";

const { Title, Paragraph, Text } = Typography;

const DEFAULT_SETTINGS: AppSettings = {
  gpu_idle_unload_enabled: true,
  gpu_idle_unload_minutes: 5,
  gpu_startup_load_models: false,
};

const IDLE_MIN = 1;
const IDLE_MAX = 24 * 60;

function formatIdle(seconds: number): string {
  const total = Math.max(Math.floor(seconds || 0), 0);
  if (total < 60) return `${total} 秒`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes} 分 ${total % 60} 秒`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

export default function Settings() {
  const [form] = Form.useForm<AppSettings>();
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [gpu, setGpu] = useState<GpuRuntimeStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [unloading, setUnloading] = useState(false);
  const unloadEnabled = Form.useWatch("gpu_idle_unload_enabled", form);

  const applyResponse = useCallback(
    (data: AppSettingsResponse) => {
      setSettings(data.settings);
      setGpu(data.gpu);
      form.setFieldsValue(data.settings);
    },
    [form]
  );

  const refresh = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const data = await settingsApi.get();
        if (silent) {
          // 轮询只刷新右侧状态，不覆盖用户正在编辑的表单
          setGpu(data.gpu);
          setSettings(data.settings);
        } else {
          applyResponse(data);
        }
      } catch (error) {
        if (!silent) {
          message.error(error instanceof Error ? error.message : "读取全局配置失败");
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [applyResponse]
  );

  useEffect(() => {
    refresh();
  }, [refresh]);

  // 状态卡片每 10 秒自动刷新，方便观察模型是否已被空闲回收
  useEffect(() => {
    const timer = window.setInterval(() => refresh(true), 10000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const handleSave = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      const data = await settingsApi.update(values);
      applyResponse(data);
      message.success("全局配置已保存，立即生效");
    } catch (error) {
      message.error(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleUnload = async () => {
    setUnloading(true);
    try {
      const data = await settingsApi.unloadGpu();
      applyResponse(data);
      if (data.released.length > 0) {
        message.success(`已释放显存：${data.released.join("、")}`);
      } else {
        message.info("当前没有驻留的模型，显存已经是空的");
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : "释放失败");
    } finally {
      setUnloading(false);
    }
  };

  const loadedModels = gpu?.loaded_models ?? [];

  return (
    <div className="max-w-6xl mx-auto">
      <div className="flex items-start justify-between gap-4 mb-4">
        <div>
          <Title level={3} className="!mb-1">
            全局配置
          </Title>
          <Paragraph className="text-gray-500 !mb-0">
            应用级开关，保存后立即生效，不需要重启后端。
          </Paragraph>
        </div>
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => refresh()}>
          刷新
        </Button>
      </div>

      <Row gutter={16}>
        <Col xs={24} lg={14}>
          <Card title="GPU 显存策略" className="shadow-card">
            <Alert
              type="info"
              showIcon
              icon={<InfoCircleOutlined />}
              className="mb-4"
              message="尽量不占显存"
              description="模型只在实际跑任务时加载；连续一段时间没有任务就卸载，把显存还给系统，下一次任务到来时再按需加载。"
            />
            <Form
              form={form}
              layout="vertical"
              initialValues={DEFAULT_SETTINGS}
              disabled={loading}
            >
              <Form.Item
                name="gpu_idle_unload_enabled"
                label="空闲自动卸载"
                valuePropName="checked"
                extra="关闭后模型会一直驻留显存，直到手动释放。"
              >
                <Switch checkedChildren="开启" unCheckedChildren="关闭" />
              </Form.Item>

              <Form.Item
                name="gpu_idle_unload_minutes"
                label="空闲时长"
                extra={`连续这么久没有任务就卸载模型（${IDLE_MIN}~${IDLE_MAX} 分钟）。识别/合成任务排队中或有进行中的流式会话时不算空闲。`}
                rules={[
                  {
                    required: Boolean(unloadEnabled),
                    message: "请输入空闲时长",
                  },
                ]}
              >
                <InputNumber
                  min={IDLE_MIN}
                  max={IDLE_MAX}
                  precision={0}
                  disabled={!unloadEnabled}
                  style={{ width: 160 }}
                  addonAfter="分钟"
                />
              </Form.Item>

              <Form.Item
                name="gpu_startup_load_models"
                label="启动时加载模型"
                valuePropName="checked"
                extra="开启后，服务启动时如果队列里已有识别/合成任务，会先加载该任务需要的模型；没有任何任务时始终不加载。"
              >
                <Switch checkedChildren="预热" unCheckedChildren="不加载" />
              </Form.Item>

              <Space>
                <Button
                  type="primary"
                  icon={<SaveOutlined />}
                  loading={saving}
                  onClick={handleSave}
                >
                  保存
                </Button>
                <Button
                  onClick={() => {
                    form.setFieldsValue(settings);
                    message.info("已还原本页修改");
                  }}
                >
                  还原
                </Button>
              </Space>
            </Form>
          </Card>
        </Col>

        <Col xs={24} lg={10}>
          <Card
            title="当前显存状态"
            className="shadow-card"
            extra={
              <Popconfirm
                title="立即卸载所有模型？"
                description="下次任务到来时会自动重新加载。"
                onConfirm={handleUnload}
              >
                <Button size="small" icon={<ClearOutlined />} loading={unloading}>
                  立即释放
                </Button>
              </Popconfirm>
            }
          >
            <Descriptions column={1} size="small" colon={false}>
              <Descriptions.Item label="驻留模型">
                {loadedModels.length > 0 ? (
                  <Space size={[4, 4]} wrap>
                    {loadedModels.map((name) => (
                      <Tag key={name} color="blue">
                        {name}
                      </Tag>
                    ))}
                  </Space>
                ) : (
                  <Text type="secondary">未加载任何模型</Text>
                )}
              </Descriptions.Item>
              <Descriptions.Item label="GPU 状态">
                {gpu?.gpu_busy ? (
                  <Tag color="processing">有任务执行中</Tag>
                ) : (
                  <Tag>空闲</Tag>
                )}
              </Descriptions.Item>
              <Descriptions.Item label="空闲时长">
                {gpu ? formatIdle(gpu.idle_seconds) : "-"}
              </Descriptions.Item>
              <Descriptions.Item label="排队/执行中任务">
                {gpu ? `${gpu.pending_gpu_tasks} 个` : "-"}
              </Descriptions.Item>
              <Descriptions.Item label="进行中的流式会话">
                {gpu ? `${gpu.streaming_sessions} 个` : "-"}
              </Descriptions.Item>
              <Descriptions.Item label="最近一次释放">
                {gpu?.last_release_at
                  ? dayjs(gpu.last_release_at).format("MM-DD HH:mm:ss")
                  : "本次启动后尚未释放"}
              </Descriptions.Item>
            </Descriptions>
            <Text type="secondary" className="text-xs">
              空闲回收由后台线程每 {gpu?.check_interval_seconds ?? 20} 秒检查一次；
              有流式会话进行中时不会卸载引擎，以免会话中断。
            </Text>
          </Card>
        </Col>
      </Row>
    </div>
  );
}
