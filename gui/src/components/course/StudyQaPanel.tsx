import { useEffect, useState } from "react";
import { Alert, Button, Card, Input, Modal, Select, Tag, Typography, message as antMessage } from "antd";
import { BulbOutlined, SendOutlined } from "@ant-design/icons";
import {
  interpretationApi,
  llmApi,
  type InterpretationItem,
  type LlmProvider,
} from "@/services/api";
import { useAuthStore } from "@/stores";
import { useI18n } from "@/i18n";
import { useLanguageName } from "@/i18n/languageName";
import { EmptyHint, InterpretationBlock, QaBlock } from "@/components/course/InterpretationBlocks";

const { Text } = Typography;
const { TextArea } = Input;

interface StudyQaPanelProps {
  lessonId: string;
  /** 当前解读/提问依据的语言版本（原文即课节自身语言） */
  language: string;
  languageLabel: string;
  sentenceIndex: number;
  sentenceText?: string;
  canAsk: boolean;
  canInterpret: boolean;
  canEdit: boolean;
  currentUserId?: string | number;
}

/** 课节学习页右侧：当前句解读 + 追问列表 + 编辑弹窗。 */
export function StudyQaPanel({
  lessonId,
  language,
  languageLabel,
  sentenceIndex,
  sentenceText,
  canAsk,
  canInterpret,
  canEdit,
  currentUserId,
}: StudyQaPanelProps) {
  const { t } = useI18n();
  const languageName = useLanguageName();
  const defaultLanguage = useAuthStore((s) => s.user?.default_language ?? "zh");

  const [items, setItems] = useState<InterpretationItem[]>([]);
  const [providers, setProviders] = useState<LlmProvider[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState("");
  const [selectedModelId, setSelectedModelId] = useState("");
  const [question, setQuestion] = useState("");
  const [error, setError] = useState("");
  const [qaLoading, setQaLoading] = useState(false);
  const [interpreting, setInterpreting] = useState(false);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<InterpretationItem | null>(null);
  const [editAnswer, setEditAnswer] = useState("");
  const [editSaving, setEditSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const provRes = await llmApi.listProviders();
        if (cancelled) return;
        setProviders(provRes.providers ?? []);
        if ((provRes.providers?.length ?? 0) > 0) {
          setSelectedProviderId(provRes.providers![0].id);
          setSelectedModelId(provRes.providers![0].models?.[0]?.id ?? "");
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : t("study.loadFailed"));
      }
    })();
    return () => {
      cancelled = true;
    };
    // 仅在挂载时加载一次；文案随界面语言单独渲染
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 切换语言版本时重新拉取该版本的解读与追问
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await interpretationApi.listItems(lessonId, language);
        if (!cancelled) setItems(res.items ?? []);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : t("study.versionLoadFailed"));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lessonId, language]);

  const refreshItems = async () => {
    const res = await interpretationApi.listItems(lessonId, language || undefined);
    setItems(res.items ?? []);
  };

  const currentItem = items.find(
    (i) => i.category === "interpretation" && i.sentence_index === sentenceIndex && i.language === language
  );
  const qaItems = items
    .filter(
      (i) =>
        i.category === "qa" &&
        i.language === language &&
        (i.sentence_index == null || i.sentence_index === sentenceIndex)
    )
    .sort((a, b) => a.created_at.localeCompare(b.created_at));

  const handleAsk = async () => {
    if (!question.trim() || !selectedProviderId || !selectedModelId) return;
    setQaLoading(true);
    setError("");
    try {
      await interpretationApi.addQA(lessonId, {
        provider_id: selectedProviderId,
        model_id: selectedModelId,
        question: question.trim(),
        sentence_index: sentenceText != null ? sentenceIndex : undefined,
        language,
      });
      setQuestion("");
      await refreshItems();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("study.askFailed"));
    } finally {
      setQaLoading(false);
    }
  };

  const handleInterpret = async () => {
    if (!selectedProviderId || !selectedModelId) {
      setError(t("study.needModel"));
      return;
    }
    setInterpreting(true);
    setError("");
    try {
      await interpretationApi.interpretSentence(lessonId, {
        provider_id: selectedProviderId,
        model_id: selectedModelId,
        sentence_index: sentenceIndex,
        language,
      });
      await refreshItems();
      antMessage.success(t("study.interpreted", { language: languageLabel }));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("study.interpretFailed"));
    } finally {
      setInterpreting(false);
    }
  };

  const openEditModal = (item: InterpretationItem) => {
    setEditingItem(item);
    setEditAnswer(item.answer);
    setEditModalOpen(true);
  };

  const handleEditSave = async () => {
    if (!editingItem) return;
    setEditSaving(true);
    setError("");
    try {
      await interpretationApi.updateItem(lessonId, editingItem.id, { answer: editAnswer });
      await refreshItems();
      setEditModalOpen(false);
      setEditingItem(null);
      antMessage.success(t("common.saved"));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("common.saveFailed"));
    } finally {
      setEditSaving(false);
    }
  };

  const handleDeleteItem = (item: InterpretationItem) => {
    Modal.confirm({
      title: item.category === "qa" ? t("study.deleteQa") : t("study.deleteInterpretation"),
      content: item.category === "qa" ? t("study.deleteQaConfirm") : t("study.deleteConfirm"),
      okText: t("common.delete"),
      okType: "danger",
      cancelText: t("common.cancel"),
      onOk: async () => {
        try {
          await interpretationApi.deleteItem(lessonId, item.id);
          await refreshItems();
          antMessage.success(t("common.deleted"));
        } catch (e) {
          setError(e instanceof Error ? e.message : t("common.deleteFailed"));
        }
      },
    });
  };

  return (
    <Card
      title={t("study.qaTitle")}
      size="small"
      extra={<Tag color="blue">{languageLabel}</Tag>}
      bodyStyle={{ maxHeight: "calc(100vh - 140px)", overflowY: "auto" }}
    >
      {error && (
        <Alert
          className="mb-3"
          message={error}
          type="error"
          showIcon
          closable
          onClose={() => setError("")}
        />
      )}

      {sentenceText != null ? (
        <div className="mb-3 p-2 rounded bg-gray-50">
          <Text strong>{t("study.currentSentence")}</Text>
          <div className="text-gray-700">{sentenceText}</div>
        </div>
      ) : (
        <Alert className="mb-3" type="info" showIcon message={t("study.noSentencesForVersion")} />
      )}

      {!canAsk && !canInterpret && (
        <Alert
          className="mb-3"
          type="info"
          showIcon
          message={t("study.readonlyTitle")}
          description={t("study.readonlyDesc")}
        />
      )}

      {(canAsk || canInterpret) && (
        <div className="mb-3 flex flex-wrap gap-2 items-center">
          <Select
            value={selectedProviderId || undefined}
            onChange={(id) => {
              setSelectedProviderId(id);
              const p = providers.find((x) => x.id === id);
              setSelectedModelId(p?.models?.[0]?.id ?? "");
            }}
            options={providers.map((p) => ({ value: p.id, label: p.name }))}
            style={{ width: 140 }}
          />
          <Select
            value={selectedModelId || undefined}
            onChange={setSelectedModelId}
            options={(providers.find((p) => p.id === selectedProviderId)?.models ?? []).map((m) => ({
              value: m.id,
              label: m.name || m.id,
            }))}
            style={{ width: 160 }}
          />
          {canInterpret && (
            <Button
              type="primary"
              icon={<BulbOutlined />}
              loading={interpreting}
              disabled={sentenceText == null || !selectedProviderId || !selectedModelId}
              onClick={handleInterpret}
            >
              {currentItem ? t("study.reinterpretThis") : t("study.interpretThis")}
            </Button>
          )}
        </div>
      )}

      {canAsk && (
        <div className="mb-4">
          <div className="flex gap-2">
            <TextArea
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={t("study.askPlaceholder", {
                language: languageName(defaultLanguage) || defaultLanguage,
              })}
              rows={2}
              onPressEnter={(e) => {
                if (!e.shiftKey) {
                  e.preventDefault();
                  handleAsk();
                }
              }}
            />
            <Button
              type="primary"
              icon={<SendOutlined />}
              loading={qaLoading}
              disabled={!question.trim() || !selectedProviderId || !selectedModelId}
              onClick={handleAsk}
            >
              {t("study.ask")}
            </Button>
          </div>
          <Text type="secondary" className="text-xs">
            {t("study.answerLanguage", {
              language: languageName(defaultLanguage) || defaultLanguage,
            })}
          </Text>
        </div>
      )}

      <div className="text-gray-600 text-sm font-medium mb-2">
        {t("study.sectionInterpretation")}
      </div>
      <div className="mb-4">
        {currentItem ? (
          <InterpretationBlock
            item={currentItem}
            languageLabel={languageLabel}
            canEdit={canEdit}
            canRegenerate={canInterpret}
            regenerating={interpreting}
            onEdit={openEditModal}
            onDelete={handleDeleteItem}
            onRegenerate={() => handleInterpret()}
          />
        ) : (
          <EmptyHint
            text={canInterpret ? t("study.noInterpretation") : t("study.noInterpretationReadonly")}
          />
        )}
      </div>

      <div className="text-gray-600 text-sm font-medium mb-2">
        {t("study.sectionQa")}
        {qaItems.length > 0 ? ` (${qaItems.length})` : ""}
      </div>
      <div className="space-y-2">
        {qaItems.length === 0 ? (
          <EmptyHint text={t("study.noQa")} />
        ) : (
          qaItems.map((entry) => (
            <QaBlock
              key={entry.id}
              item={entry}
              canDelete={canEdit || (canAsk && entry.user_id === currentUserId)}
              onDelete={handleDeleteItem}
            />
          ))
        )}
      </div>

      <Modal
        title={t("study.editInterpretation")}
        open={editModalOpen}
        onCancel={() => {
          setEditModalOpen(false);
          setEditingItem(null);
        }}
        onOk={handleEditSave}
        confirmLoading={editSaving}
        okText={t("common.save")}
        cancelText={t("common.cancel")}
        width={640}
        destroyOnClose
      >
        {editingItem && (
          <div>
            <Text className="text-gray-600">{t("study.interpretationContent")}</Text>
            <TextArea
              value={editAnswer}
              onChange={(e) => setEditAnswer(e.target.value)}
              rows={10}
              className="mt-1 w-full"
            />
          </div>
        )}
      </Modal>
    </Card>
  );
}
