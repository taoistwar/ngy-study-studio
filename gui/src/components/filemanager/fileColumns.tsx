import { Button, Dropdown, Popconfirm, Space, Tag } from "antd";
import type { MenuProps } from "antd";
import type { ColumnsType } from "antd/es/table";
import {
  ApartmentOutlined,
  AudioOutlined,
  CustomerServiceOutlined,
  DeleteOutlined,
  DownloadOutlined,
  DragOutlined,
  EyeOutlined,
  MoreOutlined,
  ScissorOutlined,
  SwapOutlined,
  TranslationOutlined,
} from "@ant-design/icons";
import type { FileRecord } from "@/types";

const formatDuration = (seconds: number | null) => {
  if (!seconds) return "-";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
};

const formatSize = (bytes: number) => {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
};

export interface FileColumnOptions {
  sortField?: string;
  sortOrder?: "asc" | "desc";
  /** 点行或「查看」按钮 */
  onOpen: (record: FileRecord) => void;
  onDownload: (record: FileRecord) => void;
  onDelete: (fileId: string) => void;
  onRecognize: (record: FileRecord) => void;
  onTrim: (record: FileRecord) => void;
  onSplit: (fileId: string) => void;
  onConvert: (fileId: string) => void;
  onMove: (record: FileRecord) => void;
  onSetParent: (fileId: string) => void;
  /** 字幕/歌词的翻译与配音走独立页面 */
  onNavigate: (path: string) => void;
}

/** 文件管理主表格的列定义；行内操作通过回调交给页面。 */
export function buildFileColumns(options: FileColumnOptions): ColumnsType<FileRecord> {
  const {
    sortField,
    sortOrder,
    onOpen,
    onDownload,
    onDelete,
    onRecognize,
    onTrim,
    onSplit,
    onConvert,
    onMove,
    onSetParent,
    onNavigate,
  } = options;

  const sortOf = (field: string, current: string | undefined) =>
    current === field ? (sortOrder === "asc" ? "ascend" : "descend") : undefined;

  return [
    {
      title: "文件ID",
      dataIndex: "id",
      key: "id",
      ellipsis: true,
      width: 120,
      sorter: true,
      sortOrder: sortOf("id", sortField),
    },
    {
      title: "文件名",
      dataIndex: "original_filename",
      key: "original_filename",
      ellipsis: true,
      width: 200,
      sorter: true,
      sortOrder: sortOf("original_filename", sortField),
    },
    {
      title: "类型",
      dataIndex: "file_type",
      key: "file_type",
      width: 80,
      sorter: true,
      sortOrder: sortOf("file_type", sortField),
      render: (v: string) => {
        const colorMap: Record<string, string> = {
          audio: "blue",
          video: "purple",
          lyrics: "orange",
          subtitles: "cyan",
          text: "geekblue",
        };
        return <Tag color={colorMap[v] ?? "default"}>{v}</Tag>;
      },
    },
    {
      title: "时长",
      dataIndex: "duration",
      key: "duration",
      width: 80,
      sorter: true,
      sortOrder: sortOf("duration", sortField),
      render: formatDuration,
    },
    {
      title: "大小",
      dataIndex: "file_size",
      key: "file_size",
      width: 100,
      sorter: true,
      sortOrder: sortOf("file_size", sortField),
      render: formatSize,
    },
    {
      title: "采样率",
      dataIndex: "sample_rate",
      key: "sample_rate",
      width: 100,
      render: (v: number | null) => (v ? `${(v / 1000).toFixed(1)} kHz` : "-"),
    },
    {
      title: "声道",
      dataIndex: "channels",
      key: "channels",
      width: 70,
      render: (v: number | null) =>
        v ? (v === 1 ? "单声道" : v === 2 ? "立体声" : `${v}声道`) : "-",
    },
    {
      title: "比特率",
      dataIndex: "bitrate",
      key: "bitrate",
      width: 100,
      render: (v: string | null) => v || "-",
    },
    {
      title: "音质",
      dataIndex: "is_lossless",
      key: "is_lossless",
      width: 80,
      render: (v: boolean | null) =>
        v === true ? (
          <Tag color="green">无损</Tag>
        ) : v === false ? (
          <Tag color="blue">有损</Tag>
        ) : (
          <Tag>未知</Tag>
        ),
    },
    {
      title: "子文件",
      dataIndex: "children_count",
      key: "children_count",
      width: 80,
      render: (count: number) => (count > 0 ? <Tag color="purple">{count}</Tag> : "-"),
    },
    {
      title: "分类",
      dataIndex: "file_category",
      key: "file_category",
      width: 80,
      render: (v: string | undefined) => {
        const categoryMap: Record<string, { color: string; label: string }> = {
          original: { color: "blue", label: "原始" },
          extract: { color: "purple", label: "提取" },
          convert: { color: "green", label: "转换" },
          split: { color: "orange", label: "拆分" },
        };
        const config = categoryMap[v || ""];
        return config ? <Tag color={config.color}>{config.label}</Tag> : "-";
      },
    },
    {
      title: "创建时间",
      dataIndex: "created_at",
      key: "created_at",
      width: 180,
      sorter: true,
      sortOrder: sortOf("created_at", sortField),
      render: (text: string) => new Date(text).toLocaleString(),
    },
    {
      title: "操作",
      key: "action",
      width: 100,
      fixed: "right",
      render: (_, record) => {
        const isLyricsOrSubtitles =
          record.file_type === "lyrics" || record.file_type === "subtitles";
        const menuItems: MenuProps["items"] = [
          {
            key: "download",
            label: "下载",
            icon: <DownloadOutlined />,
            onClick: (e) => {
              e.domEvent.stopPropagation();
              onDownload(record);
            },
          },
          ...(isLyricsOrSubtitles
            ? [
                {
                  key: "translate",
                  label: "翻译",
                  icon: <TranslationOutlined />,
                  onClick: (e: { domEvent: { stopPropagation: () => void } }) => {
                    e.domEvent.stopPropagation();
                    onNavigate(`/files/translate/${record.id}`);
                  },
                },
                {
                  key: "dub",
                  label: "配音",
                  icon: <CustomerServiceOutlined />,
                  onClick: (e: { domEvent: { stopPropagation: () => void } }) => {
                    e.domEvent.stopPropagation();
                    onNavigate(`/files/dub/${record.id}`);
                  },
                },
              ]
            : []),
          {
            key: "recognize",
            label: "识别",
            icon: <AudioOutlined />,
            onClick: (e) => {
              e.domEvent.stopPropagation();
              onRecognize(record);
            },
          },
          {
            key: "trim",
            label: "剪切",
            icon: <ScissorOutlined />,
            onClick: (e) => {
              e.domEvent.stopPropagation();
              onTrim(record);
            },
          },
          {
            key: "split",
            label: "拆分",
            icon: <SwapOutlined />,
            onClick: (e) => {
              e.domEvent.stopPropagation();
              onSplit(record.id);
            },
          },
          {
            key: "convert",
            label: "转换",
            icon: <SwapOutlined />,
            onClick: (e) => {
              e.domEvent.stopPropagation();
              onConvert(record.id);
            },
          },
          {
            key: "move",
            label: "移动到",
            icon: <DragOutlined />,
            onClick: (e) => {
              e.domEvent.stopPropagation();
              onMove(record);
            },
          },
          {
            key: "set-parent",
            label: "设为子文件",
            icon: <ApartmentOutlined />,
            onClick: (e) => {
              e.domEvent.stopPropagation();
              onSetParent(record.id);
            },
          },
          { type: "divider" },
          {
            key: "delete",
            label: (
              <Popconfirm
                title="确定删除此文件?"
                onConfirm={(e) => {
                  e?.stopPropagation();
                  onDelete(record.id);
                }}
                okText="确定"
                cancelText="取消"
              >
                <span style={{ color: "inherit" }}>删除</span>
              </Popconfirm>
            ),
            icon: (
              <Popconfirm
                title="确定删除此文件?"
                onConfirm={(e) => {
                  e?.stopPropagation();
                  onDelete(record.id);
                }}
                okText="确定"
                cancelText="取消"
              >
                <DeleteOutlined />
              </Popconfirm>
            ),
            danger: true,
            onClick: (e) => {
              e.domEvent.stopPropagation();
            },
          },
        ];

        return (
          <Space size="small">
            <Button
              type="link"
              size="small"
              icon={<EyeOutlined />}
              onClick={(e) => {
                e.stopPropagation();
                onOpen(record);
              }}
            >
              查看
            </Button>
            <Dropdown menu={{ items: menuItems }} trigger={["click"]}>
              <Button
                type="link"
                size="small"
                icon={<MoreOutlined />}
                onClick={(e) => e.stopPropagation()}
              />
            </Dropdown>
          </Space>
        );
      },
    },
  ];
}
