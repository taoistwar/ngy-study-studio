import { Modal, Tree } from "antd";
import type { DataNode } from "antd/es/tree";

/** 树里表示「根目录」的固定 key，选中时回调传 null */
export const ROOT_FOLDER_KEY = "null";

interface FolderPickerModalProps {
  open: boolean;
  title: string;
  treeData: DataNode[];
  onCancel: () => void;
  /** 选中目录后立即生效；选根目录时传 null */
  onPick: (folderId: string | null) => void;
}

/** 移动文件/文件夹、批量移动共用的目标目录选择弹窗。 */
export function FolderPickerModal({
  open,
  title,
  treeData,
  onCancel,
  onPick,
}: FolderPickerModalProps) {
  return (
    <Modal title={title} open={open} onCancel={onCancel} footer={null}>
      <Tree
        treeData={treeData}
        defaultExpandAll
        onSelect={(keys) => {
          const key = keys[0];
          if (!key) return;
          onPick(key === ROOT_FOLDER_KEY ? null : String(key));
        }}
      />
    </Modal>
  );
}
