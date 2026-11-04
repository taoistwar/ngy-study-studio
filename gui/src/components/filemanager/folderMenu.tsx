import type { MenuProps } from "antd";
import {
  DeleteFilled,
  DragOutlined,
  EditOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import type { Folder } from "@/services/api";

export interface FolderMenuActions {
  /** 在该目录下新建子文件夹 */
  onCreateChild: (folder: Folder) => void;
  onMove: (folder: Folder) => void;
  onRename: (folder: Folder) => void;
  /** 删除前的二次确认由调用方负责 */
  onDelete: (folder: Folder) => void;
}

/** 左侧目录树节点的右键菜单。 */
export function buildFolderMenuItems(
  folder: Folder,
  actions: FolderMenuActions,
): MenuProps["items"] {
  return [
    {
      key: "add",
      label: "新建子文件夹",
      icon: <PlusOutlined />,
      onClick: (e) => {
        e.domEvent.stopPropagation();
        actions.onCreateChild(folder);
      },
    },
    {
      key: "move",
      label: "移动到",
      icon: <DragOutlined />,
      onClick: (e) => {
        e.domEvent.stopPropagation();
        actions.onMove(folder);
      },
    },
    {
      key: "rename",
      label: "重命名",
      icon: <EditOutlined />,
      onClick: (e) => {
        e.domEvent.stopPropagation();
        actions.onRename(folder);
      },
    },
    { type: "divider" },
    {
      key: "delete",
      label: "删除",
      icon: <DeleteFilled />,
      danger: true,
      onClick: (e) => {
        e.domEvent.stopPropagation();
        actions.onDelete(folder);
      },
    },
  ];
}
