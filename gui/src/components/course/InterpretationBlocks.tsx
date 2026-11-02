import { Button, Collapse, Empty, Space, Tag, Typography } from "antd";
import { DeleteOutlined, EditOutlined, ReloadOutlined } from "@ant-design/icons";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { InterpretationItem } from "@/services/api";
import { useI18n } from "@/i18n";

const { Text } = Typography;

/** 解析解读内容：<think> 内为思考过程，其余为 markdown */
export function parseInterpretation(raw: string): { think: string; markdown: string } {
  const thinkMatch = raw.match(/<think>([\s\S]*?)<\/think>/i);
  if (thinkMatch) {
    const think = thinkMatch[1].trim();
    const after = raw.slice(thinkMatch.index! + thinkMatch[0].length).trim();
    return { think, markdown: after || "" };
  }
  return { think: "", markdown: raw };
}

const formatClock = (seconds: number) => {
  const total = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};

/** 逐句解读卡片：蓝色标识，与「用户的提问」区分开 */
export function InterpretationBlock({
  item,
  languageLabel,
  canEdit,
  canRegenerate,
  regenerating,
  onEdit,
  onDelete,
  onRegenerate,
}: {
  item: InterpretationItem;
  languageLabel: string;
  canEdit: boolean;
  canRegenerate: boolean;
  regenerating: boolean;
  onEdit: (item: InterpretationItem) => void;
  onDelete: (item: InterpretationItem) => void;
  onRegenerate: (item: InterpretationItem) => void;
}) {
  const { t } = useI18n();
  const { think, markdown } = parseInterpretation(item.answer);
  return (
    <div className="p-3 rounded border border-blue-200 bg-blue-50/40 text-sm">
      <div className="flex justify-between items-center mb-2 gap-2 flex-wrap">
        <Space size={6}>
          <Tag color="blue" className="!mr-0">
            {t("blocks.interpretation")}
          </Tag>
          {languageLabel && <Tag className="!mr-0">{languageLabel}</Tag>}
          {item.sentence_index != null && item.start_time != null && (
            <Text type="secondary" className="text-xs">
              {formatClock(item.start_time)}
            </Text>
          )}
        </Space>
        <Space size="small">
          {canEdit && (
            <>
              <Button type="link" size="small" icon={<EditOutlined />} onClick={() => onEdit(item)}>
                {t("common.edit")}
              </Button>
              <Button
                type="link"
                size="small"
                danger
                icon={<DeleteOutlined />}
                onClick={() => onDelete(item)}
              >
                {t("common.delete")}
              </Button>
            </>
          )}
          {canRegenerate && (
            <Button
              type="link"
              size="small"
              icon={<ReloadOutlined />}
              loading={regenerating}
              onClick={() => onRegenerate(item)}
            >
              {t("interp.reinterpret")}
            </Button>
          )}
        </Space>
      </div>

      {item.question?.trim() && (
        <Collapse
          size="small"
          className="mb-2"
          items={[
            {
              key: "prompt",
              label: t("blocks.prompt"),
              children: (
                <pre className="text-xs text-gray-600 whitespace-pre-wrap bg-white/70 p-2 rounded overflow-x-auto">
                  {item.question}
                </pre>
              ),
            },
          ]}
        />
      )}

      {think && (
        <Collapse
          size="small"
          className="mb-2"
          items={[
            {
              key: "think",
              label: t("blocks.thinking"),
              children: (
                <div className="prose prose-sm max-w-none text-gray-600 text-xs">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{think}</ReactMarkdown>
                </div>
              ),
            },
          ]}
        />
      )}

      {markdown ? (
        <div className="text-gray-700 prose prose-sm max-w-none">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{markdown}</ReactMarkdown>
        </div>
      ) : (
        !think && <Text type="secondary">{t("blocks.empty")}</Text>
      )}
    </div>
  );
}

/** 用户提问卡片：绿色标识，问 / 答分开显示；本人提问可删除（回答随之删除） */
export function QaBlock({
  item,
  canDelete,
  onDelete,
}: {
  item: InterpretationItem;
  canDelete?: boolean;
  onDelete?: (item: InterpretationItem) => void;
}) {
  const { t } = useI18n();
  const { markdown } = parseInterpretation(item.answer);
  return (
    <div className="p-3 rounded border border-green-200 bg-green-50/50 text-sm">
      <div className="flex justify-between items-center mb-1 gap-2">
        <Tag color="green" className="!mr-0">
          {t("blocks.qa")}
        </Tag>
        <Space size="small">
          <Text type="secondary" className="text-xs">
            {new Date(item.created_at).toLocaleString()}
          </Text>
          {canDelete && onDelete && (
            <Button
              type="link"
              size="small"
              danger
              icon={<DeleteOutlined />}
              onClick={() => onDelete(item)}
            >
              {t("common.delete")}
            </Button>
          )}
        </Space>
      </div>
      <div className="flex gap-2">
        <Text type="secondary" className="flex-shrink-0">
          {t("blocks.question")}
        </Text>
        <div className="whitespace-pre-wrap">{item.question}</div>
      </div>
      <div className="flex gap-2 mt-2">
        <Text type="secondary" className="flex-shrink-0">
          {t("blocks.answer")}
        </Text>
        <div className="text-gray-700 prose prose-sm max-w-none flex-1">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{markdown}</ReactMarkdown>
        </div>
      </div>
    </div>
  );
}

export function EmptyHint({ text }: { text: string }) {
  return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={text} />;
}
