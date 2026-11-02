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
import { useI18n, type TranslateVars } from "@/i18n";

const { Title, Paragraph, Text } = Typography;

const DEFAULT_SETTINGS: AppSettings = {
  gpu_idle_unload_enabled: true,
  gpu_idle_unload_minutes: 5,
  gpu_startup_load_models: false,
};

const IDLE_MIN = 1;
const IDLE_MAX = 24 * 60;

function formatIdle(seconds: number, t: (key: string, vars?: TranslateVars) => string): string {
  const total = Math.max(Math.floor(seconds || 0), 0);
  if (total < 60) return t("settings.durationSeconds", { n: total });
  const minutes = Math.floor(total / 60);
  if (minutes < 60) {
    return t("settings.durationMinutes", { m: minutes, s: total % 60 });
  }
  return t("settings.durationHours", { h: Math.floor(minutes / 60), m: minutes % 60 });
}

export default function Settings() {
  const { t } = useI18n();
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
          message.error(error instanceof Error ? error.message : t("settings.loadFailed"));
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [applyResponse, t]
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
      message.success(t("settings.saved"));
    } catch (error) {
      message.error(error instanceof Error ? error.message : t("common.saveFailed"));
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
        message.success(t("settings.released", { models: data.released.join(", ") }));
      } else {
        message.info(t("settings.nothingToRelease"));
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : t("settings.releaseFailed"));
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
            {t("settings.title")}
          </Title>
          <Paragraph className="text-gray-500 !mb-0">{t("settings.desc")}</Paragraph>
        </div>
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => refresh()}>
          {t("common.refresh")}
        </Button>
      </div>

      <Row gutter={16}>
        <Col xs={24} lg={14}>
          <Card title={t("settings.gpuTitle")} className="shadow-card">
            <Alert
              type="info"
              showIcon
              icon={<InfoCircleOutlined />}
              className="mb-4"
              message={t("settings.gpuAlertTitle")}
              description={t("settings.gpuAlertDesc")}
            />
            <Form
              form={form}
              layout="vertical"
              initialValues={DEFAULT_SETTINGS}
              disabled={loading}
            >
              <Form.Item
                name="gpu_idle_unload_enabled"
                label={t("settings.idleUnload")}
                valuePropName="checked"
                extra={t("settings.idleUnloadExtra")}
              >
                <Switch
                  checkedChildren={t("common.enabled")}
                  unCheckedChildren={t("common.disabled")}
                />
              </Form.Item>

              <Form.Item
                name="gpu_idle_unload_minutes"
                label={t("settings.idleMinutes")}
                extra={t("settings.idleMinutesExtra", { min: IDLE_MIN, max: IDLE_MAX })}
                rules={[
                  {
                    required: Boolean(unloadEnabled),
                    message: t("settings.idleMinutesRequired"),
                  },
                ]}
              >
                <InputNumber
                  min={IDLE_MIN}
                  max={IDLE_MAX}
                  precision={0}
                  disabled={!unloadEnabled}
                  style={{ width: 160 }}
                  addonAfter={t("settings.minutesUnit")}
                />
              </Form.Item>

              <Form.Item
                name="gpu_startup_load_models"
                label={t("settings.startupLoad")}
                valuePropName="checked"
                extra={t("settings.startupLoadExtra")}
              >
                <Switch
                  checkedChildren={t("settings.preload")}
                  unCheckedChildren={t("settings.doNotLoad")}
                />
              </Form.Item>

              <Space>
                <Button
                  type="primary"
                  icon={<SaveOutlined />}
                  loading={saving}
                  onClick={handleSave}
                >
                  {t("common.save")}
                </Button>
                <Button
                  onClick={() => {
                    form.setFieldsValue(settings);
                    message.info(t("settings.reverted"));
                  }}
                >
                  {t("settings.revert")}
                </Button>
              </Space>
            </Form>
          </Card>
        </Col>

        <Col xs={24} lg={10}>
          <Card
            title={t("settings.gpuStatusTitle")}
            className="shadow-card"
            extra={
              <Popconfirm
                title={t("settings.releaseConfirm")}
                description={t("settings.releaseDesc")}
                okText={t("common.ok")}
                cancelText={t("common.cancel")}
                onConfirm={handleUnload}
              >
                <Button size="small" icon={<ClearOutlined />} loading={unloading}>
                  {t("settings.releaseNow")}
                </Button>
              </Popconfirm>
            }
          >
            <Descriptions column={1} size="small" colon={false}>
              <Descriptions.Item label={t("settings.loadedModels")}>
                {loadedModels.length > 0 ? (
                  <Space size={[4, 4]} wrap>
                    {loadedModels.map((name) => (
                      <Tag key={name} color="blue">
                        {name}
                      </Tag>
                    ))}
                  </Space>
                ) : (
                  <Text type="secondary">{t("settings.noModel")}</Text>
                )}
              </Descriptions.Item>
              <Descriptions.Item label={t("settings.gpuStatus")}>
                {gpu?.gpu_busy ? (
                  <Tag color="processing">{t("settings.gpuBusy")}</Tag>
                ) : (
                  <Tag>{t("settings.gpuIdle")}</Tag>
                )}
              </Descriptions.Item>
              <Descriptions.Item label={t("settings.idleDuration")}>
                {gpu ? formatIdle(gpu.idle_seconds, t) : "-"}
              </Descriptions.Item>
              <Descriptions.Item label={t("settings.pendingTasks")}>
                {gpu ? t("settings.count", { n: gpu.pending_gpu_tasks }) : "-"}
              </Descriptions.Item>
              <Descriptions.Item label={t("settings.streamingSessions")}>
                {gpu ? t("settings.count", { n: gpu.streaming_sessions }) : "-"}
              </Descriptions.Item>
              <Descriptions.Item label={t("settings.lastRelease")}>
                {gpu?.last_release_at
                  ? dayjs(gpu.last_release_at).format("MM-DD HH:mm:ss")
                  : t("settings.neverReleased")}
              </Descriptions.Item>
            </Descriptions>
            <Text type="secondary" className="text-xs">
              {t("settings.releaseFootnote", { interval: gpu?.check_interval_seconds ?? 20 })}
            </Text>
          </Card>
        </Col>
      </Row>
    </div>
  );
}
