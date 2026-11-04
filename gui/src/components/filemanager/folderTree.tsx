import { Dropdown } from "antd";
import type { MenuProps } from "antd";
import { FolderOpenOutlined, FolderOutlined } from "@ant-design/icons";
import type { Folder } from "@/services/api";

/** 移动弹窗里表示「根目录」的固定 key，选中时映射成 null */
export const ROOT_FOLDER_KEY = "null";
/** 左侧目录树里根节点的固定 key */
export const TREE_ROOT_KEY = "root";

/** 左侧目录树：每个节点带右键菜单。 */
export function buildMenuTree(
  folders: Folder[],
  getMenuItems: (folder: Folder) => MenuProps["items"],
): any[] {
  return folders.map((folder) => ({
    key: folder.id,
    title: (
      <Dropdown
        menu={{ items: getMenuItems(folder) }}
        trigger={["contextMenu"]}
        placement="bottomRight"
      >
        <div className="flex items-center gap-1 min-w-0 w-full truncate">
          <FolderOutlined className="text-yellow-500 flex-shrink-0" />
          <span className="truncate">{folder.name}</span>
        </div>
      </Dropdown>
    ),
    children: folder.children ? buildMenuTree(folder.children, getMenuItems) : [],
  }));
}

/** 左侧目录树的根节点（右键可新建文件夹）。 */
export function buildRootMenuNode(
  children: any[],
  rootMenuItems: MenuProps["items"],
): any[] {
  return [
    {
      key: TREE_ROOT_KEY,
      title: (
        <Dropdown
          menu={{ items: rootMenuItems }}
          trigger={["contextMenu"]}
          placement="bottomRight"
        >
          <div className="flex items-center gap-1 min-w-0 w-full truncate">
            <FolderOpenOutlined className="text-yellow-500 flex-shrink-0" />
            根目录
          </div>
        </Dropdown>
      ),
      children,
    },
  ];
}

/** 纯选择的目录树（无右键菜单）；excludeIds 里的目录及其子树会被剔除。 */
export function buildPickerTree(
  folders: Folder[],
  excludeIds?: Set<string>,
): any[] {
  return folders
    .filter((folder) => !excludeIds?.has(folder.id))
    .map((folder) => ({
      key: folder.id,
      title: (
        <span className="flex items-center gap-1">
          <FolderOutlined className="text-yellow-500" />
          {folder.name}
        </span>
      ),
      children: folder.children ? buildPickerTree(folder.children, excludeIds) : [],
    }));
}

/** 选择树外层的「根目录」节点。 */
export function buildRootPickerNode(children: any[], key: string = ROOT_FOLDER_KEY): any[] {
  return [
    {
      key,
      title: (
        <span className="flex items-center gap-1">
          <FolderOutlined className="text-yellow-500" />
          根目录
        </span>
      ),
      children,
    },
  ];
}

/** 从树中查找文件夹节点。 */
export function findFolderInTree(folders: Folder[], id: string): Folder | null {
  for (const folder of folders) {
    if (folder.id === id) return folder;
    const found = folder.children ? findFolderInTree(folder.children, id) : null;
    if (found) return found;
  }
  return null;
}

/** 从根到目标文件夹的祖先 id 路径（用于恢复时展开树）。 */
export function getPathToFolderId(
  folders: Folder[],
  targetId: string,
  path: string[] = [],
): string[] | null {
  for (const folder of folders) {
    if (folder.id === targetId) return path;
    const found = folder.children
      ? getPathToFolderId(folder.children, targetId, [...path, folder.id])
      : null;
    if (found) return found;
  }
  return null;
}

/** 收集文件夹自身及所有后代 id（移动时排除，避免移入自身或子目录）。 */
export function getFolderAndDescendantIds(folder: Folder): Set<string> {
  const ids = new Set<string>([folder.id]);
  (folder.children || []).forEach((child) =>
    getFolderAndDescendantIds(child).forEach((id) => ids.add(id)),
  );
  return ids;
}
