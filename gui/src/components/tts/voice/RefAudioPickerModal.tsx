import { useEffect, useState, type ReactNode } from "react";
import { Alert, Button, Empty, Input, Modal, Spin, Table, Tree } from "antd";
import { FolderOpenOutlined, FolderOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { fileApi, type Folder } from "@/services/api";
import type { FileRecord } from "@/types";
import { formatDuration, formatSize } from "./format";

/** 参考音频来源：原始文件，或原始文件拆分出来的子文件 */
export type RefSourceType = "original" | "child";

const PAGE_SIZE = 20;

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

const fileColumns: ColumnsType<FileRecord> = [
  { title: "文件名", dataIndex: "original_filename", key: "original_filename", ellipsis: true },
  { title: "时长", dataIndex: "duration", key: "duration", width: 80, render: formatDuration },
  { title: "大小", dataIndex: "file_size", key: "file_size", width: 100, render: formatSize },
  {
    title: "类型",
    key: "type",
    width: 100,
    render: (_, record) =>
      record.children_count && record.children_count > 0 ? `已拆分(${record.children_count})` : "音频",
  },
];

// 后端 clone/update 音色只接受 file_type === "audio"，视频文件要在前端就挡住
const isAudioFile = (record: FileRecord) => record.file_type === "audio";

interface RefAudioPickerModalProps {
  open: boolean;
  sourceType: RefSourceType;
  onCancel: () => void;
  onSelect: (record: FileRecord) => void;
}

/**
 * 参考音频选择弹窗：原始文件直接点行选中；子文件模式先选父文件，再列出该文件的子文件。
 * 只有音视频可以选，其它类型的行置灰。
 */
export default function RefAudioPickerModal({
  open,
  sourceType,
  onCancel,
  onSelect,
}: RefAudioPickerModalProps) {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [expandedKeys, setExpandedKeys] = useState<string[]>(["root"]);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pagination, setPagination] = useState({ current: 1, total: 0 });
  const [search, setSearch] = useState("");
  const [parent, setParent] = useState<FileRecord | null>(null);
  const [children, setChildren] = useState<FileRecord[]>([]);
  const [childrenLoading, setChildrenLoading] = useState(false);
  const [childSearch, setChildSearch] = useState("");

  const fetchFiles = async (page: number, keyword: string, targetFolderId: string | null) => {
    setLoading(true);
    try {
      const response = await fileApi.getList(page, PAGE_SIZE, targetFolderId, {
        search: keyword || undefined,
        media_type: "audio",
      });
      setFiles(response.items);
      setPagination({ current: page, total: response.total });
    } catch (e) {
      setFiles([]);
      setPagination({ current: page, total: 0 });
      setLoadError(e instanceof Error ? e.message : "文件列表加载失败，请检查后端服务");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setLoadError(null);
    setParent(null);
    setChildren([]);
    setChildSearch("");
    setSearch("");
    setFolderId(null);
    setExpandedKeys(["root"]);
    fileApi
      .getFolderTree()
      .then((res) => setFolders(res.folders))
      .catch(() => {
        setFolders([]);
        setLoadError("目录树加载失败，只能在根目录中查找");
      });
    void fetchFiles(1, "", null);
    // 只在弹窗打开时重置，避免输入过程中的多余请求
  }, [open]);

  const openChildren = async (record: FileRecord) => {
    setParent(record);
    setChildSearch("");
    setChildrenLoading(true);
    try {
      setChildren(await fileApi.getChildren(record.id));
    } catch {
      setChildren([]);
      setLoadError("子文件加载失败，请重试");
    } finally {
      setChildrenLoading(false);
    }
  };

  const handleMainRowClick = (record: FileRecord) => {
    if (!isAudioFile(record)) return;
    if (sourceType === "original") {
      onSelect(record);
      return;
    }
    void openChildren(record);
  };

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

  const filteredChildren = childSearch
    ? children.filter((f) => f.original_filename.toLowerCase().includes(childSearch.toLowerCase()))
    : children;

  const title = parent
    ? `选择子文件 - ${parent.original_filename}`
    : sourceType === "original"
      ? "选择原始文件"
      : "选择原始文件（第一步：选父文件）";

  return (
    <Modal
      title={title}
      open={open}
      onCancel={onCancel}
      width={900}
      zIndex={1100}
      destroyOnHidden
      footer={
        parent ? (
          <Button onClick={() => setParent(null)}>上一步</Button>
        ) : (
          <Button onClick={onCancel}>取消</Button>
        )
      }
    >
      {loadError && (
        <Alert type="warning" message={loadError} showIcon className="mb-3" />
      )}
      {parent ? (
        <div>
          <Input.Search
            placeholder="搜索子文件名..."
            value={childSearch}
            onChange={(e) => setChildSearch(e.target.value)}
            allowClear
            className="mb-3"
          />
          {childrenLoading ? (
            <div className="text-center py-12">
              <Spin />
            </div>
          ) : filteredChildren.length > 0 ? (
            <Table
              columns={[
                ...fileColumns,
                {
                  title: "操作",
                  key: "action",
                  width: 80,
                  render: (_, record: FileRecord) => (
                    <Button type="primary" size="small" onClick={() => onSelect(record)}>
                      选择
                    </Button>
                  ),
                },
              ]}
              dataSource={filteredChildren}
              rowKey="id"
              size="small"
              pagination={{ pageSize: 10, showTotal: (total) => `共 ${total} 个子文件` }}
              scroll={{ y: 320 }}
            />
          ) : (
            <Empty description="该文件没有子文件" />
          )}
        </div>
      ) : (
        <div className="flex gap-4" style={{ minHeight: 380 }}>
          <div
            className="flex-shrink-0 flex flex-col rounded border border-gray-200 bg-gray-50/50"
            style={{ width: 220 }}
          >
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
                  const nextFolderId = key === "root" ? null : (key as string);
                  setFolderId(nextFolderId);
                  void fetchFiles(1, search, nextFolderId);
                }}
                blockNode
              />
            </div>
          </div>
          <div className="flex-1 flex flex-col min-w-0">
            <Input.Search
              placeholder="搜索文件名..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onSearch={(v) => void fetchFiles(1, v, folderId)}
              allowClear
              className="mb-2"
            />
            <Table
              columns={fileColumns}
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
                onChange: (page) => void fetchFiles(page, search, folderId),
              }}
              onRow={(record) => ({
                onClick: () => handleMainRowClick(record),
                className: isAudioFile(record) ? "cursor-pointer" : "opacity-60 cursor-not-allowed",
              })}
              scroll={{ y: 320 }}
            />
          </div>
        </div>
      )}
    </Modal>
  );
}
