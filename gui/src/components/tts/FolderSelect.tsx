import { useEffect, useState, type ReactNode } from "react";
import { Button, Modal, Tree } from "antd";
import { FolderOpenOutlined, FolderOutlined } from "@ant-design/icons";
import { fileApi, type Folder } from "@/services/api";

interface FolderSelectProps {
  /** null 表示根目录 */
  value: string | null;
  onChange: (folderId: string | null) => void;
}

type FolderTreeNode = { key: string; title: ReactNode; children?: FolderTreeNode[] };

function buildTreeData(folderList: Folder[]): FolderTreeNode[] {
  return folderList.map((folder) => ({
    key: folder.id,
    title: (
      <span className="flex items-center gap-1">
        <FolderOutlined className="text-yellow-500" />
        {folder.name}
      </span>
    ),
    children: folder.children?.length ? buildTreeData(folder.children) : undefined,
  }));
}

/** 选择合成音频保存到哪个文件夹（可选，默认根目录） */
export default function FolderSelect({ value, onChange }: FolderSelectProps) {
  const [open, setOpen] = useState(false);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [expandedKeys, setExpandedKeys] = useState<string[]>(["root"]);
  const [selectedId, setSelectedId] = useState<string | null>(value);

  useEffect(() => {
    if (!open) return;
    setSelectedId(value);
    fileApi.getFolderTree().then((res) => setFolders(res.folders)).catch(() => {});
  }, [open, value]);

  // 已经有默认目录时提前拉一次目录树，按钮上才能显示目录名而不是 id
  useEffect(() => {
    if (!value || folders.length > 0) return;
    fileApi.getFolderTree().then((res) => setFolders(res.folders)).catch(() => {});
  }, [value, folders.length]);

  const treeData: FolderTreeNode[] = [
    {
      key: "root",
      title: (
        <span className="flex items-center gap-1">
          <FolderOpenOutlined className="text-yellow-500" />
          根目录
        </span>
      ),
      children: buildTreeData(folders),
    },
  ];

  const getFolderName = (id: string | null) => {
    if (!id || id === "root") return "根目录";
    const find = (list: Folder[]): string | null => {
      for (const folder of list) {
        if (folder.id === id) return folder.name;
        if (folder.children?.length) {
          const found = find(folder.children);
          if (found) return found;
        }
      }
      return null;
    };
    return find(folders) ?? id;
  };

  return (
    <>
      <Button type="default" icon={<FolderOutlined />} onClick={() => setOpen(true)}>
        {value ? `保存到: ${getFolderName(value)}` : "选择保存文件夹（可选）"}
      </Button>
      <Modal
        title="选择保存文件夹"
        open={open}
        onCancel={() => setOpen(false)}
        onOk={() => {
          onChange(selectedId === "root" ? null : selectedId);
          setOpen(false);
        }}
        okText="确定"
        cancelText="取消"
        width={400}
      >
        <div className="py-2">
          <Tree
            treeData={treeData}
            selectedKeys={[selectedId ?? "root"]}
            expandedKeys={expandedKeys}
            onExpand={(keys) => setExpandedKeys(keys as string[])}
            onSelect={(keys) => {
              const key = keys[0];
              if (key) setSelectedId(key === "root" ? null : (key as string));
            }}
            blockNode
          />
        </div>
      </Modal>
    </>
  );
}
