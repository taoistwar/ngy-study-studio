import type { ReactNode } from "react";
import { FolderOutlined } from "@ant-design/icons";
import type { Folder } from "@/services/api";

export type FileSelectTreeNode = {
  key: string;
  title: ReactNode;
  children?: FileSelectTreeNode[];
};

/** 「选择原始文件」弹窗左侧的目录树数据。 */
export const buildFileSelectTreeData = (folderList: Folder[]): FileSelectTreeNode[] =>
  folderList.map((folder) => ({
    key: folder.id,
    title: (
      <span className="flex items-center gap-1">
        <FolderOutlined className="text-yellow-500" />
        {folder.name}
      </span>
    ),
    children: folder.children?.length ? buildFileSelectTreeData(folder.children) : undefined,
  }));
