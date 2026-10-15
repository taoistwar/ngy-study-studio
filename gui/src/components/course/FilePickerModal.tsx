import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Input, Modal, Table, Tag, Tree, Typography } from "antd";
import { FolderOpenOutlined, FolderOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { fileApi, type Folder } from "@/services/api";
import type { FileRecord } from "@/types";

export interface PickedFileLabel {
  id: string;
  label: string;
}

export interface FilePickerModalProps {
  open: boolean;
  title: string;
  /** 限制媒体类型（视频/音频）；字幕、歌词文件不传 */
  mediaType?: "audio" | "video";
  /** 只看某个扩展名（如 .srt / .lrc），不传则不过滤 */
  extension?: string;
  /** 打开时默认勾选的文件 id */
  selectedIds: string[];
  /** 允许一个都不选（用于字幕/歌词这类可选文件），默认必须至少选一个 */
  allowEmpty?: boolean;
  onCancel: () => void;
  onOk: (ids: string[], labels: PickedFileLabel[]) => void;
}

const { Text } = Typography;
const PAGE_SIZE = 20;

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

const fileTypeColorMap: Record<string, string> = {
  audio: "blue",
  video: "purple",
  lyrics: "orange",
  subtitles: "cyan",
};

const fileCategoryMap: Record<string, { color: string; label: string }> = {
  original: { color: "blue", label: "原始" },
  extract: { color: "purple", label: "提取" },
  convert: { color: "green", label: "转换" },
  split: { color: "orange", label: "拆分" },
};

const columns: ColumnsType<FileRecord> = [
  { title: "文件ID", dataIndex: "id", key: "id", ellipsis: true, width: 120 },
  { title: "文件名", dataIndex: "original_filename", key: "original_filename", ellipsis: true, width: 200 },
  {
    title: "类型",
    dataIndex: "file_type",
    key: "file_type",
    width: 80,
    render: (v: string) => <Tag color={fileTypeColorMap[v] ?? "default"}>{v}</Tag>,
  },
  { title: "时长", dataIndex: "duration", key: "duration", width: 80, render: formatDuration },
  { title: "大小", dataIndex: "file_size", key: "file_size", width: 100, render: formatSize },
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
    render: (v: number | null) => (v ? (v === 1 ? "单声道" : v === 2 ? "立体声" : `${v}声道`) : "-"),
  },
  { title: "比特率", dataIndex: "bitrate", key: "bitrate", width: 100, render: (v: string | null) => v || "-" },
  {
    title: "音质",
    dataIndex: "is_lossless",
    key: "is_lossless",
    width: 80,
    render: (v: boolean | null) =>
      v === true ? <Tag color="green">无损</Tag> : v === false ? <Tag color="blue">有损</Tag> : <Tag>未知</Tag>,
  },
  {
    title: "子文件",
    dataIndex: "children_count",
    key: "children_count",
    width: 80,
    render: (count: number) => (count != null && count > 0 ? <Tag color="purple">{count}</Tag> : "-"),
  },
  {
    title: "分类",
    dataIndex: "file_category",
    key: "file_category",
    width: 80,
    render: (v: string) =>
      v && fileCategoryMap[v] ? <Tag color={fileCategoryMap[v].color}>{fileCategoryMap[v].label}</Tag> : "-",
  },
  {
    title: "创建时间",
    dataIndex: "created_at",
    key: "created_at",
    width: 180,
    render: (text: string) => new Date(text).toLocaleString(),
  },
];

type FolderTreeNode = { key: string; title: ReactNode; children?: FolderTreeNode[] };

const buildFolderTreeData = (folderList: Folder[]): FolderTreeNode[] =>
  folderList.map((folder) => ({
    key: folder.id,
    title: (
      <span className="flex items-center gap-1">
        <FolderOutlined className="text-yellow-500" />
        {folder.name}
      </span>
    ),
    children: folder.children?.length ? buildFolderTreeData(folder.children) : undefined,
  }));

/**
 * 通用文件选择弹窗：左侧选文件所在目录，右侧按文件名搜索并勾选（支持多选、跨页保留）。
 * 确定时把选中文件的 id 与文件名一起回传，调用方不必再逐个查文件详情。
 */
export default function FilePickerModal({
  open,
  title,
  mediaType,
  extension,
  selectedIds,
  allowEmpty = false,
  onCancel,
  onOk,
}: FilePickerModalProps) {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [expandedKeys, setExpandedKeys] = useState<string[]>(["root"]);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [current, setCurrent] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  /** 已加载过的文件名，用于跨页保留勾选项的名称 */
  const [labels, setLabels] = useState<Record<string, string>>({});

  const fetchFiles = useCallback(
    async (page: number, keyword: string, fid: string | null) => {
      setLoading(true);
      try {
        const res = await fileApi.getList(page, PAGE_SIZE, fid, {
          search: keyword || undefined,
          media_type: mediaType,
        });
        const items = (res.items ?? []).filter((f) =>
          extension ? (f.original_filename || "").toLowerCase().endsWith(extension) : true
        );
        setFiles(items);
        setLabels((prev) => {
          const next = { ...prev };
          items.forEach((f) => {
            next[f.id] = f.original_filename || f.id;
          });
          return next;
        });
        setCurrent(page);
        setTotal(res.total ?? 0);
      } catch {
        setFiles([]);
        setTotal(0);
      } finally {
        setLoading(false);
      }
    },
    [mediaType, extension]
  );

  useEffect(() => {
    if (!open) return;
    setPicked(selectedIds);
    setSearch("");
    setFolderId(null);
    setExpandedKeys(["root"]);
    fileApi
      .getFolderTree()
      .then((r) => setFolders(r.folders ?? []))
      .catch(() => setFolders([]));
    void fetchFiles(1, "", null);
    // 只在弹窗打开时重置，避免输入过程中的多余请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const folderTreeData: FolderTreeNode[] = [
    {
      key: "root",
      title: (
        <span className="flex items-center gap-1">
          <FolderOpenOutlined className="text-yellow-500" />
          根目录
        </span>
      ),
      children: buildFolderTreeData(folders),
    },
  ];

  return (
    <Modal
      title={title}
      open={open}
      onCancel={onCancel}
      onOk={() => onOk(picked, picked.map((id) => ({ id, label: labels[id] ?? id })))}
      okText="确定"
      cancelText="取消"
      width={900}
      okButtonProps={{ disabled: !allowEmpty && picked.length === 0 }}
      zIndex={1100}
      destroyOnHidden
    >
      <div className="flex gap-4" style={{ minHeight: 320 }}>
        <div className="flex-shrink-0 flex flex-col rounded border border-gray-200 bg-gray-50/50" style={{ width: 200 }}>
          <div className="px-3 py-2 border-b border-gray-200 font-medium text-sm">目录</div>
          <div className="flex-1 overflow-auto p-2">
            <Tree
              treeData={folderTreeData}
              selectedKeys={[folderId ?? "root"]}
              expandedKeys={expandedKeys}
              onExpand={(keys) => setExpandedKeys(keys as string[])}
              onSelect={(keys) => {
                const key = keys[0];
                if (!key) return;
                const next = key === "root" ? null : (key as string);
                setFolderId(next);
                void fetchFiles(1, search, next);
              }}
              blockNode
            />
          </div>
        </div>
        <div className="flex-1 flex flex-col min-w-0">
          <div className="mb-2 flex items-center gap-2">
            <Input.Search
              placeholder="搜索文件名..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onSearch={(v) => void fetchFiles(1, v, folderId)}
              allowClear
            />
            <Text type="secondary" className="text-sm whitespace-nowrap">
              已选 {picked.length} 个
            </Text>
          </div>
          <Table
            columns={columns}
            dataSource={files}
            rowKey="id"
            size="small"
            loading={loading}
            rowSelection={{
              selectedRowKeys: picked,
              onChange: (keys) => setPicked(keys as string[]),
            }}
            pagination={{
              current,
              pageSize: PAGE_SIZE,
              total,
              showSizeChanger: false,
              showTotal: (t) => `共 ${t} 个文件`,
              onChange: (page) => void fetchFiles(page, search, folderId),
            }}
            scroll={{ x: 1100, y: 260 }}
          />
        </div>
      </div>
    </Modal>
  );
}
