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

const { Title, Paragraph, Text } = Typography;
const { TextArea } = Input;

const LANGUAGES = [
  { value: "zh", label: "中文模板" },
  { value: "en", label: "English" },
];

export default function Prompts() {
  const canEdit = useAuthStore((s) => s.can("edit_prompt"));
  const [templates, setTemplates] = useState<PromptTemplate[]>([]);
  const [activeKey, setActiveKey] = useState<string>("interpret");
  const [activeLang, setActiveLang] = useState<string>("zh");
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const current = useMemo(
    () => templates.find((t) => t.key === activeKey && t.language === activeLang),
    [templates, activeKey, activeLang]
  );

  const load = async () => {
    setLoading(true);
    try {
      const res = await promptApi.list();
      setTemplates(res.templates ?? []);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载提示词模板失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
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
        prev.map((t) => (t.key === saved.key && t.language === saved.language ? saved : t))
      );
      message.success("提示词模板已保存，下一次解读立即生效");
    } catch (e) {
      message.error(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    if (!current) return;
    Modal.confirm({
      title: "恢复内置模板？",
      content: "当前修改会被内置文案覆盖，无法撤销。",
      okText: "恢复",
      okType: "danger",
      cancelText: "取消",
      onOk: async () => {
        try {
          const restored = await promptApi.reset(activeKey, activeLang);
          setTemplates((prev) =>
            prev.map((t) =>
              t.key === restored.key && t.language === restored.language ? restored : t
            )
          );
          message.success("已恢复内置模板");
        } catch (e) {
          message.error(e instanceof Error ? e.message : "恢复失败");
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
          placeholder={loading ? "加载中…" : "在此编辑提示词模板"}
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
              保存
            </Button>
            <Button
              icon={<UndoOutlined />}
              disabled={!canEdit || !dirty}
              onClick={() => setDraft(current?.content ?? "")}
            >
              放弃修改
            </Button>
            <Button icon={<ReloadOutlined />} disabled={!canEdit} onClick={handleReset} danger>
              恢复内置
            </Button>
          </Space>
          {dirty && <Text type="warning">有未保存的修改</Text>}
        </div>
      </Col>
      <Col xs={24} lg={8}>
        <Card size="small" title="可用占位符">
          <Paragraph type="secondary" className="text-xs">
            解读时按实际内容替换；未出现在此列表的花括号会原样保留。
          </Paragraph>
          <Space size={[6, 6]} wrap>
            {(current?.placeholders ?? []).map((p) => (
              <Tag
                key={p.name}
                color="blue"
                className={canEdit ? "cursor-pointer" : undefined}
                onClick={() => appendPlaceholder(p.name)}
                title={p.desc}
              >
                {`{${p.name}}`}
              </Tag>
            ))}
          </Space>
        </Card>
        <Card size="small" title="说明" className="mt-3">
          <ul className="text-xs text-gray-500 pl-4 space-y-1">
            <li>中文模板用于中文语言版本，英文模板用于其它语言版本。</li>
            <li>系统会在模板末尾自动追加一条强制输出语言规则。</li>
            <li>改动只影响之后新生成的解读/回答，已有内容不变。</li>
          </ul>
          {current && (
            <Text type="secondary" className="text-xs block mt-2">
              最近更新：{new Date(current.updated_at).toLocaleString()}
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
          提示词模板
        </Title>
        <Paragraph className="text-gray-500 !mb-0">
          逐句解读与用户提问各有一套模板，中英文分开维护；
          <Text strong>只有超级管理员可以修改</Text>。
        </Paragraph>
      </div>

      {!canEdit && (
        <Alert
          type="warning"
          showIcon
          message="当前账号只能查看模板"
          description="修改提示词模板需要「超级管理员」权限。"
        />
      )}

      <Card loading={loading} className="shadow-card">
        <Tabs
          activeKey={activeKey}
          onChange={setActiveKey}
          items={[
            { key: "interpret", label: "逐句解读" },
            { key: "qa", label: "用户提问" },
          ]}
          tabBarExtraContent={
            <Segmented
              value={activeLang}
              onChange={(value) => setActiveLang(String(value))}
              options={LANGUAGES}
            />
          }
        />
        {editor}
      </Card>
    </div>
  );
}
