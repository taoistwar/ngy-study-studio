import { useEffect, useState } from "react";
import { message } from "antd";
import { fileApi, type Folder } from "@/services/api";

const LAST_FOLDER_KEY = "file-manager-last-folder-id";

/** 目录树数据与当前选中目录；选中项会持久化，下次打开页面自动恢复。 */
export function useFileFolders() {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(() => {
    try {
      const saved = localStorage.getItem(LAST_FOLDER_KEY);
      if (saved === "" || saved === "root") return null;
      return saved || null;
    } catch {
      return null;
    }
  });

  const fetchFolders = async () => {
    try {
      const response = await fileApi.getFolderTree();
      setFolders(response.folders);
    } catch {
      message.error("获取文件夹列表失败");
    }
  };

  // 目录变化时持久化，下次打开页面时恢复
  useEffect(() => {
    try {
      localStorage.setItem(LAST_FOLDER_KEY, selectedFolderId ?? "root");
    } catch {
      // localStorage 不可用时忽略，不影响浏览
    }
  }, [selectedFolderId]);

  return { folders, selectedFolderId, setSelectedFolderId, fetchFolders };
}
