import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  Input,
  Modal,
  Row,
  Segmented,
  Space,
  Tabs,
  Tag,
  Typography,
  message,
} from "antd";
import { ReloadOutlined, SaveOutlined, UndoOutlined } from "@ant-design/icons";
import { promptApi, type PromptTemplate } from "@/services/api";
import { useAuthStore } from "@/stores";
import { useI18n } from "@/i18n";

const { Title, Paragraph, Text } = Typography;
const { TextArea } = Input;

export default function Prompts() {
  const { t } = useI18n();
  const canEdit = useAuthStore((s) => s.can("edit_prompt"));
  const [templates, setTemplates] = useState<PromptTemplate[]>([]);
  const [activeKey, setActiveKey] = useState<string>("interpret");
  const [activeLang, setActiveLang] = useState<string>("zh");
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const current = useMemo(
    () => templates.find((tpl) => tpl.key === activeKey && tpl.language === activeLang),
    [templates, activeKey, activeLang]
  );

  const languageOptions = [
    { value: "zh", label: t("prompts.langZh") },
    { value: "en", label: t("prompts.langEn") },
  ];

  const load = async () => {
    setLoading(true);
    try {
      const res = await promptApi.list();
      setTemplates(res.templates ?? []);
    } catch (e) {
      message.error(e instanceof Error ? e.message : t("prompts.loadFailed"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // 只在挂载时加载一次；切换 tabs 不重新请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setDraft(current?.content ?? "");
  }, [current]);

  const dirty = !!current && draft !== current.content;

  const handleSave = async () => {
    if (!current) return;
    setSaving(true);
    try {
      const saved = await promptApi.save(activeKey, activeLang, {
        content: draft,
        title: current.title,
      });
      setTemplates((prev) =>
        prev.map((tpl) => (tpl.key === saved.key && tpl.language === saved.language ? saved : tpl))
      );
      message.success(t("prompts.saved"));
    } catch (e) {
      message.error(e instanceof Error ? e.message : t("common.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    if (!current) return;
    Modal.confirm({
      title: t("prompts.resetConfirm"),
      content: t("prompts.resetDesc"),
      okText: t("prompts.resetOk"),
      okType: "danger",
      cancelText: t("common.cancel"),
      onOk: async () => {
        try {
          const restored = await promptApi.reset(activeKey, activeLang);
          setTemplates((prev) =>
            prev.map((tpl) =>
              tpl.key === restored.key && tpl.language === restored.language ? restored : tpl
            )
          );
          message.success(t("prompts.resetDone"));
        } catch (e) {
          message.error(e instanceof Error ? e.message : t("prompts.resetFailed"));
        }
      },
    });
  };

  const appendPlaceholder = (name: string) => {
    if (!canEdit) return;
    setDraft((prev) => `${prev}{${name}}`);
  };

  const editor = (
    <Row gutter={16}>
      <Col xs={24} lg={16}>
        <TextArea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          readOnly={!canEdit}
          rows={18}
          className="font-mono"
          placeholder={loading ? t("common.loading") : t("prompts.editorPlaceholder")}
        />
        <div className="flex items-center justify-between mt-3">
          <Space>
            <Button
              type="primary"
              icon={<SaveOutlined />}
              disabled={!canEdit || !dirty}
              loading={saving}
              onClick={handleSave}
            >
              {t("common.save")}
            </Button>
            <Button
              icon={<UndoOutlined />}
              disabled={!canEdit || !dirty}
              onClick={() => setDraft(current?.content ?? "")}
            >
              {t("prompts.discard")}
            </Button>
            <Button icon={<ReloadOutlined />} disabled={!canEdit} onClick={handleReset} danger>
              {t("prompts.reset")}
            </Button>
          </Space>
          {dirty && <Text type="warning">{t("prompts.unsaved")}</Text>}
        </div>
      </Col>
      <Col xs={24} lg={8}>
        <Card size="small" title={t("prompts.fields")}>
          <Paragraph type="secondary" className="text-xs">
            {t("prompts.fieldsHint")}
          </Paragraph>
          <Space size={[6, 6]} wrap>
            {(current?.placeholders ?? []).map((placeholder) => (
              <Tag
                key={placeholder.name}
                color="blue"
                className={canEdit ? "cursor-pointer" : undefined}
                onClick={() => appendPlaceholder(placeholder.name)}
                title={placeholder.desc}
              >
                {`{${placeholder.name}}`}
              </Tag>
            ))}
          </Space>
        </Card>
        <Card size="small" title={t("prompts.notes")} className="mt-3">
          <ul className="text-xs text-gray-500 pl-4 space-y-1">
            <li>{t("prompts.note1")}</li>
            <li>{t("prompts.note2")}</li>
            <li>{t("prompts.note3")}</li>
          </ul>
          {current && (
            <Text type="secondary" className="text-xs block mt-2">
              {t("prompts.updated", { time: new Date(current.updated_at).toLocaleString() })}
              {current.updated_by ? ` · ${current.updated_by}` : ""}
            </Text>
          )}
        </Card>
      </Col>
    </Row>
  );

  return (
    <div className="space-y-4 max-w-6xl mx-auto">
      <div>
        <Title level={3} className="!mb-1">
          {t("prompts.title")}
        </Title>
        <Paragraph className="text-gray-500 !mb-0">
          {t("prompts.desc")}
          <Text strong>{t("prompts.descStrong")}</Text>
        </Paragraph>
      </div>

      {!canEdit && (
        <Alert type="warning" showIcon message={t("prompts.readonlyTitle")} description={t("prompts.readonlyDesc")} />
      )}

      <Card loading={loading} className="shadow-card">
        <Tabs
          activeKey={activeKey}
          onChange={setActiveKey}
          items={[
            { key: "interpret", label: t("prompts.tabInterpret") },
            { key: "qa", label: t("prompts.tabQa") },
          ]}
          tabBarExtraContent={
            <Segmented
              value={activeLang}
              onChange={(value) => setActiveLang(String(value))}
              options={languageOptions}
            />
          }
        />
        {editor}
      </Card>
    </div>
  );
}
