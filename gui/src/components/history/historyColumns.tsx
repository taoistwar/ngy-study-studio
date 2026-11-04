import { Button, Popconfirm, Space, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import { DeleteOutlined, EyeOutlined } from "@ant-design/icons";
import type { ASRHistory } from "@/types";
import { languageLabel } from "@/services/languages";
import type { LanguageInfo } from "@/services/api";

interface HistoryColumnOptions {
  languages: LanguageInfo[];
  onViewDetail: (record: ASRHistory) => void;
  onDelete: (id: string) => void;
}

/** 识别记录表格的列定义。 */
export function buildHistoryColumns(options: HistoryColumnOptions): ColumnsType<ASRHistory> {
  const { languages, onViewDetail, onDelete } = options;

  return [
    {
      title: "时间",
      dataIndex: "created_at",
      key: "created_at",
      width: 180,
      render: (text: string) => new Date(text).toLocaleString(),
    },
    {
      title: "文件名",
      dataIndex: "original_filename",
      key: "original_filename",
      width: 300,
      ellipsis: true,
      render: (text: string | null) => text || "-",
    },
    {
      title: "来源",
      dataIndex: "source_type",
      key: "source_type",
      width: 100,
      render: (text: string) => (
        <Tag color={text === "realtime" ? "green" : "blue"}>
          {text === "realtime" ? "录音" : "离线"}
        </Tag>
      ),
    },
    { title: "模型", dataIndex: "model_name", key: "model_name", width: 150 },
    {
      title: "语言",
      dataIndex: "language",
      key: "language",
      width: 100,
      render: (text: string) => languageLabel(languages, text) || "自动检测",
    },
    {
      title: "识别结果预览",
      dataIndex: "text_preview",
      key: "text_preview",
      width: 120,
      ellipsis: true,
      render: (text: string) => {
        if (!text) return "-";
        return text.length > 10 ? text.substring(0, 10) + "..." : text;
      },
    },
    {
      title: "操作",
      key: "action",
      width: 150,
      fixed: "right",
      render: (_, record) => (
        <Space>
          <Button
            type="link"
            size="small"
            icon={<EyeOutlined />}
            onClick={() => onViewDetail(record)}
          >
            查看
          </Button>
          <Popconfirm
            title="确定删除此记录?"
            onConfirm={() => onDelete(record.id)}
            okText="确定"
            cancelText="取消"
          >
            <Button type="link" size="small" danger icon={<DeleteOutlined />}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];
}
