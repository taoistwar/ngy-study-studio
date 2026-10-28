import { useEffect, useState, type ReactNode } from "react";
import { Input, Modal, Table, Tag, Tree } from "antd";
import { FolderOpenOutlined, FolderOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { fileApi, type Folder } from "@/services/api";
import type { FileRecord } from "@/types";

const PAGE_SIZE = 20;

const FILE_TYPE_COLORS: Record<string, string> = {
  audio: "blue",
  video: "purple",
  lyrics: "orange",
  subtitles: "cyan",
};

const FILE_CATEGORY_MAP: Record<string, { color: string; label: string }> = {
  original: { color: "blue", label: "原始" },
  extract: { color: "purple", label: "提取" },
  convert: { color: "green", label: "转换" },
  split: { color: "orange", label: "拆分" },
};

function formatDuration(seconds: number | null) {
  if (!seconds) return "-";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function formatSize(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

const COLUMNS: ColumnsType<FileRecord> = [
  { title: "文件ID", dataIndex: "id", key: "id", ellipsis: true, width: 120 },
  { title: "文件名", dataIndex: "original_filename", key: "original_filename", ellipsis: true, width: 200 },
  {
    title: "类型",
    dataIndex: "file_type",
    key: "file_type",
    width: 80,
    render: (value: string) => <Tag color={FILE_TYPE_COLORS[value] ?? "default"}>{value}</Tag>,
  },
  { title: "时长", dataIndex: "duration", key: "duration", width: 80, render: formatDuration },
  { title: "大小", dataIndex: "file_size", key: "file_size", width: 100, render: formatSize },
  {
    title: "采样率",
    dataIndex: "sample_rate",
    key: "sample_rate",
    width: 100,
    render: (value: number | null) => (value ? `${(value / 1000).toFixed(1)} kHz` : "-"),
  },
  {
    title: "声道",
    dataIndex: "channels",
    key: "channels",
    width: 70,
    render: (value: number | null) =>
      value ? (value === 1 ? "单声道" : value === 2 ? "立体声" : `${value}声道`) : "-",
  },
  { title: "比特率", dataIndex: "bitrate", key: "bitrate", width: 100, render: (value: string | null) => value || "-" },
  {
    title: "音质",
    dataIndex: "is_lossless",
    key: "is_lossless",
    width: 80,
    render: (value: boolean | null) =>
      value === true ? <Tag color="green">无损</Tag> : value === false ? <Tag color="blue">有损</Tag> : <Tag>未知</Tag>,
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
    render: (value: string | undefined) => {
      const config = FILE_CATEGORY_MAP[value || ""];
      return config ? <Tag color={config.color}>{config.label}</Tag> : "-";
    },
  },
  {
    title: "创建时间",
    dataIndex: "created_at",
    key: "created_at",
    width: 180,
    render: (value: string) => new Date(value).toLocaleString(),
  },
];

type FolderTreeNode = { key: string; title: ReactNode; children?: FolderTreeNode[] };

function buildFolderTree(folderList: Folder[]): FolderTreeNode[] {
  return folderList.map((folder) => ({
    key: folder.id,
    title: (
      <span className="flex items-center gap-1">
        <FolderOutlined className="text-yellow-500" />
        {folder.name}
      </span>
    ),
    children: folder.children?.length ? buildFolderTree(folder.children) : undefined,
  }));
}

interface FilePickerModalProps {
  open: boolean;
  title: string;
  /** 只有返回 true 的文件才能被选中 */
  accept: (record: FileRecord) => boolean;
  onCancel: () => void;
  onOk: (record: FileRecord) => void;
}

/** 目录树 + 服务端搜索分页的文件选择弹窗 */
export default function FilePickerModal({ open, title, accept, onCancel, onOk }: FilePickerModalProps) {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [expandedKeys, setExpandedKeys] = useState<string[]>(["root"]);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [pagination, setPagination] = useState({ current: 1, total: 0 });
  const [selected, setSelected] = useState<FileRecord | null>(null);

  const fetchFiles = async (page: number, keyword: string, targetFolderId: string | null) => {
    setLoading(true);
    try {
      const response = await fileApi.getList(page, PAGE_SIZE, targetFolderId, {
        search: keyword || undefined,
      });
      setFiles(response.items);
      setPagination({ current: page, total: response.total });
    } catch (error) {
      console.error("Failed to fetch files:", error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setSelected(null);
    setFolderId(null);
    setSearch("");
    setExpandedKeys(["root"]);
    fileApi.getFolderTree().then((res) => setFolders(res.folders)).catch(() => {});
    fetchFiles(1, "", null);
  }, [open]);

  const treeData: FolderTreeNode[] = [
    {
      key: "root",
      title: (
        <span className="flex items-center gap-1">
          <FolderOpenOutlined className="text-yellow-500" />
          根目录
        </span>
      ),
      children: buildFolderTree(folders),
    },
  ];

  return (
    <Modal
      title={title}
      open={open}
      onCancel={onCancel}
      onOk={() => {
        if (selected) onOk(selected);
      }}
      okText="确定"
      cancelText="取消"
      width={900}
      okButtonProps={{ disabled: !selected }}
    >
      <div className="flex gap-4" style={{ minHeight: 320 }}>
        <div
          className="flex-shrink-0 flex flex-col rounded border border-gray-200 bg-gray-50/50"
          style={{ width: 200 }}
        >
          <div className="px-3 py-2 border-b border-gray-200 font-medium text-sm">目录</div>
          <div className="flex-1 overflow-auto p-2">
            <Tree
              treeData={treeData}
              selectedKeys={[folderId ?? "root"]}
              expandedKeys={expandedKeys}
              onExpand={(keys) => setExpandedKeys(keys as string[])}
              onSelect={(keys) => {
                const key = keys[0];
                if (!key) return;
                const nextFolderId = key === "root" ? null : (key as string);
                setFolderId(nextFolderId);
                fetchFiles(1, search, nextFolderId);
              }}
              blockNode
            />
          </div>
        </div>
        <div className="flex-1 flex flex-col min-w-0">
          <div className="mb-2">
            <Input.Search
              placeholder="搜索文件名..."
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onSearch={(value) => fetchFiles(1, value, folderId)}
              allowClear
            />
          </div>
          <Table
            columns={COLUMNS}
            dataSource={files}
            rowKey="id"
            size="small"
            loading={loading}
            pagination={{
              current: pagination.current,
              pageSize: PAGE_SIZE,
              total: pagination.total,
              showSizeChanger: false,
              showTotal: (total) => `共 ${total} 个文件`,
              onChange: (page) => fetchFiles(page, search, folderId),
            }}
            onRow={(record) => {
              const selectable = accept(record);
              return {
                onClick: () => selectable && setSelected(record),
                className: [selected?.id === record.id ? "bg-blue-50" : "", selectable ? "cursor-pointer" : "opacity-60 cursor-not-allowed"]
                  .filter(Boolean)
                  .join(" "),
              };
            }}
            scroll={{ x: 1100, y: 260 }}
          />
        </div>
      </div>
    </Modal>
  );
}
