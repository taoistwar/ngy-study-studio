import { useEffect, useState } from "react";
import { Input, Modal, Radio, Table, Tree, Typography, message } from "antd";
import { FolderOpenOutlined, FolderOutlined } from "@ant-design/icons";
import { fileApi, type Folder } from "@/services/api";
import type { FileRecord } from "@/types";

const { Text } = Typography;

/** 目录树里表示「根目录」的固定 key */
const ROOT_KEY = "root";

const buildFolderPickerTree = (folders: Folder[]): any[] =>
  folders.map((folder) => ({
    key: folder.id,
    title: (
      <span className="flex items-center gap-1">
        <FolderOutlined className="text-yellow-500" />
        {folder.name}
      </span>
    ),
    children: folder.children ? buildFolderPickerTree(folder.children) : [],
  }));

interface ParentPickerModalProps {
  open: boolean;
  /** 要设为子文件的那些文件，不能把它们自己当成父文件 */
  targetIds: string[];
  folders: Folder[];
  /** 打开时默认定位的目录，一般就是当前浏览的目录 */
  defaultFolderId: string | null;
  onCancel: () => void;
  /** 设置成功或部分成功后由页面刷新列表 */
  onDone: () => void;
}

/** 把一个或多个文件挂到另一个文件下（建立父子关系）。 */
export function ParentPickerModal({
  open,
  targetIds,
  folders,
  defaultFolderId,
  onCancel,
  onDone,
}: ParentPickerModalProps) {
  const [candidates, setCandidates] = useState<FileRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [mediaType, setMediaType] = useState<"audio" | "video" | "all">("audio");
  const [pagination, setPagination] = useState({ current: 1, pageSize: 10, total: 0 });
  const [folderId, setFolderId] = useState<string | null>(null);
  const [selected, setSelected] = useState<FileRecord | null>(null);
  const [saving, setSaving] = useState(false);

  const fetchCandidates = async (
    page: number,
    keyword: string,
    type: "audio" | "video" | "all",
    targetFolderId: string | null,
  ) => {
    setLoading(true);
    try {
      const response = await fileApi.getList(page, pagination.pageSize, targetFolderId, {
        search: keyword.trim() || undefined,
        media_type: type === "all" ? undefined : type,
      });
      // 不能把自己设成自己的父文件
      setCandidates((response.items as FileRecord[]).filter((f) => !targetIds.includes(f.id)));
      setPagination((prev) => ({ ...prev, current: page, total: response.total }));
    } catch {
      message.error("加载文件列表失败");
    } finally {
      setLoading(false);
    }
  };

  // 每次打开都回到「当前目录 + 空搜索」的初始状态
  useEffect(() => {
    if (!open) return;
    setSelected(null);
    setSearch("");
    setFolderId(defaultFolderId);
    void fetchCandidates(1, "", mediaType, defaultFolderId);
    // 只在打开时初始化；mediaType/targetIds 由用户操作或页面传入
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleConfirm = async () => {
    if (!selected || targetIds.length === 0) return;
    setSaving(true);
    try {
      let done = 0;
      const failures: string[] = [];
      for (const fileId of targetIds) {
        try {
          await fileApi.setParent(fileId, selected.id);
          done += 1;
        } catch (err) {
          failures.push((err as Error).message || fileId);
        }
      }
      if (done > 0) {
        message.success(`已将 ${done} 个文件设为「${selected.original_filename}」的子文件`);
      }
      if (failures.length > 0) {
        message.error(`${failures.length} 个文件设置失败：${failures[0]}`);
      }
      setSelected(null);
      onCancel();
      onDone();
    } finally {
      setSaving(false);
    }
  };

  const treeData = [
    {
      key: ROOT_KEY,
      title: (
        <span className="flex items-center gap-1">
          <FolderOpenOutlined className="text-yellow-500" />
          根目录
        </span>
      ),
      children: buildFolderPickerTree(folders),
    },
  ];

  return (
    <Modal
      title={targetIds.length > 1 ? `把 ${targetIds.length} 个文件设为子文件` : "设为子文件"}
      open={open}
      onCancel={onCancel}
      onOk={handleConfirm}
      okText="确定"
      cancelText="取消"
      confirmLoading={saving}
      okButtonProps={{ disabled: !selected }}
      width={1000}
    >
      <div className="flex gap-3" style={{ minHeight: 380 }}>
        <div
          className="border border-gray-200 rounded flex-shrink-0"
          style={{ width: 200, maxHeight: 420, overflow: "auto" }}
        >
          <Tree
            treeData={treeData}
            selectedKeys={[folderId || ROOT_KEY]}
            defaultExpandAll
            onSelect={(keys) => {
              const key = keys[0];
              // 重复点击已选中的节点时 keys 为空，保持当前目录不变
              if (!key) return;
              const nextFolderId = key === ROOT_KEY ? null : String(key);
              setFolderId(nextFolderId);
              void fetchCandidates(1, search, mediaType, nextFolderId);
            }}
          />
        </div>
        <div className="flex-1" style={{ minWidth: 0 }}>
          <div className="mb-3 flex items-center gap-2 flex-wrap">
            <Input.Search
              placeholder="搜索当前目录的文件名"
              allowClear
              size="small"
              style={{ width: 200 }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onSearch={(value) => void fetchCandidates(1, value, mediaType, folderId)}
            />
            <Radio.Group
              size="small"
              value={mediaType}
              onChange={(e) => {
                setMediaType(e.target.value);
                void fetchCandidates(1, search, e.target.value, folderId);
              }}
              options={[
                { label: "音频", value: "audio" },
                { label: "视频", value: "video" },
                { label: "全部", value: "all" },
              ]}
            />
          </div>
          <Table
            size="small"
            rowKey="id"
            loading={loading}
            dataSource={candidates}
            rowSelection={{
              type: "radio",
              selectedRowKeys: selected ? [selected.id] : [],
              onChange: (_, rows) => setSelected((rows[0] as FileRecord) || null),
            }}
            pagination={{
              current: pagination.current,
              pageSize: pagination.pageSize,
              total: pagination.total,
              showSizeChanger: false,
              size: "small",
              onChange: (page) => void fetchCandidates(page, search, mediaType, folderId),
            }}
            columns={[
              { title: "文件名", dataIndex: "original_filename", ellipsis: true },
              { title: "类型", dataIndex: "file_type", width: 70 },
              {
                title: "时长",
                dataIndex: "duration",
                width: 80,
                render: (v: number | null) => (v ? `${v.toFixed(1)}s` : "-"),
              },
              {
                title: "创建时间",
                dataIndex: "created_at",
                width: 160,
                render: (v: string) => (v ? new Date(v).toLocaleString() : "-"),
              },
            ]}
            scroll={{ y: 300 }}
          />
        </div>
      </div>
      <Text type="secondary" className="text-xs">
        选中的文件会成为它的子文件，只在它的「子文件列表」里，并随它一起删除
      </Text>
    </Modal>
  );
}
