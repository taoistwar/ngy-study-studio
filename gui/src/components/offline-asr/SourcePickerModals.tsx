import { Button, Empty, Input, Modal, Spin, Table, Tree, Typography } from "antd";
import type { TreeProps } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { FileRecord } from "@/types";

const { Text } = Typography;

type ProcessType = "original" | "child";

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

const isAudioOrVideo = (record: FileRecord) =>
  record.file_type === "audio" || record.file_type === "video";

interface PaginationState {
  current: number;
  pageSize: number;
  total: number;
}

interface MainFilePickerModalProps {
  open: boolean;
  processType: ProcessType;
  onCancel: () => void;
  onOk: () => void;
  treeData: TreeProps["treeData"];
  folderId: string | null;
  onFolderChange: (folderId: string | null) => void;
  expandedKeys: string[];
  onExpandedChange: (keys: string[]) => void;
  search: string;
  onSearchChange: (value: string) => void;
  columns: ColumnsType<FileRecord>;
  files: FileRecord[];
  loading: boolean;
  pagination: PaginationState;
  onPageChange: (page: number) => void;
  selectedFile: FileRecord | null;
  onSelect: (record: FileRecord) => void;
}

/** 「选择原始文件」弹窗：左侧目录树 + 右侧文件表格，只允许选音视频。 */
export function MainFilePickerModal(props: MainFilePickerModalProps) {
  const {
    open,
    processType,
    onCancel,
    onOk,
    treeData,
    folderId,
    onFolderChange,
    expandedKeys,
    onExpandedChange,
    search,
    onSearchChange,
    columns,
    files,
    loading,
    pagination,
    onPageChange,
    selectedFile,
    onSelect,
  } = props;

  return (
    <Modal
      title={processType === "original" ? "选择原始文件" : "选择原始文件（第一步）"}
      open={open}
      onCancel={onCancel}
      onOk={onOk}
      okText={processType === "original" ? "确定" : "下一步"}
      cancelText="取消"
      width={960}
      okButtonProps={{ disabled: !selectedFile }}
    >
      <div className="flex gap-4" style={{ minHeight: 400 }}>
        <div
          className="flex-shrink-0 flex flex-col rounded border border-gray-200 bg-gray-50/50"
          style={{ width: 220 }}
        >
          <div className="px-3 py-2 border-b border-gray-200 font-medium text-sm">目录</div>
          <div className="flex-1 overflow-auto p-2">
            <Tree
              treeData={treeData}
              selectedKeys={[folderId ?? "root"]}
              expandedKeys={expandedKeys}
              onExpand={(keys) => onExpandedChange(keys as string[])}
              onSelect={(keys) => {
                const key = keys[0];
                if (!key) return;
                onFolderChange(key === "root" ? null : (key as string));
              }}
              blockNode
              className="text-sm"
            />
          </div>
        </div>

        <div className="flex-1 flex flex-col min-w-0">
          <div className="mb-3">
            <Input.Search
              placeholder="搜索文件名..."
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              allowClear
            />
            <div className="mt-1 text-xs text-gray-500">
              仅支持选择音频、视频文件，其它类型不可选
            </div>
          </div>
          <div className="flex-1 min-h-0">
            <Table
              columns={columns}
              dataSource={files}
              rowKey="id"
              size="small"
              loading={loading}
              pagination={{
                current: pagination.current,
                pageSize: pagination.pageSize,
                total: pagination.total,
                showSizeChanger: false,
                showTotal: (total) => `共 ${total} 个文件`,
                onChange: onPageChange,
              }}
              onRow={(record) => {
                const selectable = isAudioOrVideo(record);
                return {
                  onClick: () => selectable && onSelect(record),
                  className: [
                    selectedFile?.id === record.id ? "bg-blue-50" : "",
                    !selectable ? "opacity-60 cursor-not-allowed" : "cursor-pointer",
                  ]
                    .filter(Boolean)
                    .join(" "),
                };
              }}
              scroll={{ x: 1100, y: 320 }}
            />
          </div>
          {selectedFile && processType === "original" && (
            <div className="mt-3 p-3 bg-blue-50 rounded">
              <Text strong>已选择: </Text>
              <Text>{selectedFile.original_filename}</Text>
              <Text type="secondary" className="ml-4">
                时长: {formatDuration(selectedFile.duration)} | 大小:{" "}
                {formatSize(selectedFile.file_size)}
              </Text>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

interface ChildFilePickerModalProps {
  open: boolean;
  /** 已选主文件名，用于标题 */
  mainFilename?: string;
  onCancel: () => void;
  search: string;
  onSearchChange: (value: string) => void;
  loading: boolean;
  files: FileRecord[];
  columns: ColumnsType<FileRecord>;
  onSelect: (record: FileRecord) => void;
}

/** 「选择子文件」弹窗：搜索 + 子文件表格，点「选择」进入识别。 */
export function ChildFilePickerModal(props: ChildFilePickerModalProps) {
  const { open, mainFilename, onCancel, search, onSearchChange, loading, files, columns, onSelect } =
    props;

  return (
    <Modal
      title={`选择子文件 - ${mainFilename ?? ""}`}
      open={open}
      onCancel={onCancel}
      footer={null}
      width={900}
    >
      <div className="mb-4">
        <Input.Search
          placeholder="搜索子文件名..."
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          allowClear
        />
      </div>
      {loading ? (
        <div className="text-center py-8">
          <Spin />
        </div>
      ) : files.length > 0 ? (
        <Table
          columns={[
            ...columns,
            {
              title: "操作",
              key: "action",
              width: 100,
              fixed: "right",
              render: (_, record) => (
                <Button type="primary" size="small" onClick={() => onSelect(record)}>
                  选择
                </Button>
              ),
            },
          ]}
          dataSource={files}
          rowKey="id"
          size="small"
          pagination={{
            pageSize: 10,
            showSizeChanger: true,
            pageSizeOptions: ["10", "20", "50", "100"],
            showTotal: (total) => `共 ${total} 个子文件`,
          }}
          scroll={{ x: 1100 }}
        />
      ) : (
        <Empty description="该文件没有子文件" />
      )}
    </Modal>
  );
}
