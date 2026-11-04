import { Button, Dropdown, Popconfirm, Space, Tag } from "antd";
import type { MenuProps } from "antd";
import type { ColumnsType } from "antd/es/table";
import {
  AudioOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EyeOutlined,
  MoreOutlined,
  ScissorOutlined,
  SwapOutlined,
} from "@ant-design/icons";
import type { FileRecord } from "@/types";
import { isPlayableMediaFile } from "@/utils/fileKind";
import { formatDuration, formatSize } from "@/utils/format";

export interface ChildColumnOptions {
  /** 当前打开的详情文件；不是音视频时不给拆分/转换入口 */
  currentFile: FileRecord | null;
  onOpen: (record: FileRecord) => void;
  onDownload: (record: FileRecord) => void;
  onDelete: (fileId: string) => void;
  onRecognize: (record: FileRecord) => void;
  onTrim: (record: FileRecord) => void;
  onSplit: () => void;
  onConvert: () => void;
}

/** 详情页子文件表格的列定义。 */
export function buildChildColumns(options: ChildColumnOptions): ColumnsType<FileRecord> {
  const { currentFile, onOpen, onDownload, onDelete, onRecognize, onTrim, onSplit, onConvert } =
    options;

  return [
    { title: "文件名", dataIndex: "original_filename", key: "original_filename", ellipsis: true },
    { title: "时长", dataIndex: "duration", key: "duration", width: 80, render: formatDuration },
    { title: "大小", dataIndex: "file_size", key: "file_size", width: 100, render: formatSize },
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
      // 同名文件（比如重复识别生成的 .lrc/.srt）靠创建时间区分
      title: "创建时间",
      dataIndex: "created_at",
      key: "created_at",
      width: 180,
      render: (text: string) => (text ? new Date(text).toLocaleString() : "-"),
    },
    {
      title: "操作",
      key: "action",
      width: 150,
      render: (_, record) => {
        const mediaRowItems: NonNullable<MenuProps["items"]> = [];
        if (isPlayableMediaFile(record)) {
          mediaRowItems.push(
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
          );
        }

        const pageMediaItems: NonNullable<MenuProps["items"]> =
          currentFile && isPlayableMediaFile(currentFile)
            ? [
                {
                  key: "split",
                  label: "拆分",
                  icon: <SwapOutlined />,
                  onClick: (e) => {
                    e.domEvent.stopPropagation();
                    onSplit();
                  },
                },
                {
                  key: "convert",
                  label: "转换",
                  icon: <SwapOutlined />,
                  onClick: (e) => {
                    e.domEvent.stopPropagation();
                    onConvert();
                  },
                },
              ]
            : [];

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
          ...mediaRowItems,
          ...pageMediaItems,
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
            icon: <DeleteOutlined />,
            danger: true,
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
