import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import {
  Table,
  Button,
  Typography,
  message,
  Modal,
  Space,
  Tag,
  Popconfirm,
  Select,
  Spin,
  Dropdown,
  Tree,
  Input,
} from "antd";
import type { MenuProps } from "antd";
import {
  UploadOutlined,
  DeleteOutlined,
  ScissorOutlined,
  SwapOutlined,
  AudioOutlined,
  DownloadOutlined,
  MoreOutlined,
  FolderOutlined,
  FolderOpenOutlined,
  PlusOutlined,
  EditOutlined,
  DeleteFilled,
  FolderAddOutlined,
  DragOutlined,
  EyeOutlined,
  TranslationOutlined,
  CustomerServiceOutlined,
  ApartmentOutlined,
} from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { fileApi, type ASRTaskProgress, type Folder } from "@/services/api";
import type { FileRecord } from "@/types";
import { ConvertModal } from "@/components/filemanager/ConvertModal";
import { RecognizeModal } from "@/components/filemanager/RecognizeModal";
import { SplitModal } from "@/components/filemanager/SplitModal";
import { UploadModal } from "@/components/filemanager/UploadModal";
import { FolderNameModal } from "@/components/filemanager/FolderNameModal";
import { FolderPickerModal } from "@/components/filemanager/FolderPickerModal";
import { ParentPickerModal } from "@/components/filemanager/ParentPickerModal";
import { TrimModal } from "@/components/filemanager/TrimModal";

const { Title } = Typography;

const FILE_MANAGER_LAST_FOLDER_KEY = "file-manager-last-folder-id";

export default function FileManager() {
  const navigate = useNavigate();
  const [data, setData] = useState<FileRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [pagination, setPagination] = useState({
    current: 1,
    pageSize: 20,
    total: 0,
  });
  const [uploadModalVisible, setUploadModalVisible] = useState(false);
  const [splitModalVisible, setSplitModalVisible] = useState(false);
  const [convertModalVisible, setConvertModalVisible] = useState(false);
  const [splitTargetId, setSplitTargetId] = useState<string | null>(null);
  const [convertTargetId, setConvertTargetId] = useState<string | null>(null);
  const [recognizing, setRecognizing] = useState(false);
  const [recognizeProgress, setRecognizeProgress] = useState<ASRTaskProgress | null>(null);
  const [trimModalVisible, setTrimModalVisible] = useState(false);
  const [trimTargetFile, setTrimTargetFile] = useState<FileRecord | null>(null);

  // Folder states（从 localStorage 恢复上次选中的目录）
  const [folders, setFolders] = useState<Folder[]>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(
    () => {
      try {
        const saved = localStorage.getItem(FILE_MANAGER_LAST_FOLDER_KEY);
        if (saved === "" || saved === "root") return null;
        return saved || null;
      } catch {
        return null;
      }
    },
  );
  const [createFolderModalVisible, setCreateFolderModalVisible] =
    useState(false);
  const [createFolderParentId, setCreateFolderParentId] = useState<
    string | null
  >(null);
  const [editingFolder, setEditingFolder] = useState<Folder | null>(null);
  const [editFolderModalVisible, setEditFolderModalVisible] = useState(false);
  const [moveFileModalVisible, setMoveFileModalVisible] = useState(false);
  const [moveTargetFileId, setMoveTargetFileId] = useState<string | null>(null);
  // 设为子文件：从文件列表里挑一个父文件
  const [parentPickerVisible, setParentPickerVisible] = useState(false);
  const [parentTargetIds, setParentTargetIds] = useState<string[]>([]);
  const [moveFolderModalVisible, setMoveFolderModalVisible] = useState(false);
  const [moveTargetFolderId, setMoveTargetFolderId] = useState<string | null>(
    null,
  );
  const [batchMoveModalVisible, setBatchMoveModalVisible] = useState(false);
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>([]);
  const [folderPanelWidth, setFolderPanelWidth] = useState(256); // 默认宽度 256px (w-64)
  const [isResizing, setIsResizing] = useState(false);
  const [expandedKeys, setExpandedKeys] = useState<string[]>(["root"]);

  const [recognizeModalVisible, setRecognizeModalVisible] = useState(false);
  const [recognizeTargetFile, setRecognizeTargetFile] =
    useState<FileRecord | null>(null);

  // Sorting states
  const [sortField, setSortField] = useState<string | undefined>(undefined);
  const [sortOrder, setSortOrder] = useState<"asc" | "desc" | undefined>(
    undefined,
  );

  // 原始文件列表搜索
  const [searchId, setSearchId] = useState("");
  const [searchName, setSearchName] = useState("");
  const [searchFileType, setSearchFileType] = useState<string>("");
  const [searchFileCategory, setSearchFileCategory] = useState<string>("");

  type SearchOverrides = {
    searchId?: string;
    searchName?: string;
    fileType?: string;
    fileCategory?: string;
  };

  const fetchData = async (
    page: number = 1,
    folderId?: string | null,
    searchOverrides?: SearchOverrides,
  ) => {
    setLoading(true);
    const sid = searchOverrides ? searchOverrides.searchId ?? "" : searchId.trim();
    const sname = searchOverrides ? searchOverrides.searchName ?? "" : searchName.trim();
    const stype = searchOverrides?.fileType !== undefined ? searchOverrides.fileType : searchFileType;
    const scat = searchOverrides?.fileCategory !== undefined ? searchOverrides.fileCategory : searchFileCategory;
    try {
      const response = await fileApi.getList(
        page,
        pagination.pageSize,
        folderId,
        {
          sortBy: sortField,
          sortOrder: sortOrder,
          searchId: sid || undefined,
          search: sname || undefined,
          fileType: stype || undefined,
          fileCategory: scat || undefined,
        },
      );
      setData(response.items);
      setPagination((prev) => ({
        ...prev,
        current: page,
        total: response.total,
      }));
    } catch (error) {
      message.error("获取文件列表失败");
    } finally {
      setLoading(false);
    }
  };

  const fetchFolders = async () => {
    try {
      const response = await fileApi.getFolderTree();
      setFolders(response.folders);
    } catch (error) {
      message.error("获取文件夹列表失败");
    }
  };

  // 目录变化时持久化，下次打开页面时恢复
  useEffect(() => {
    try {
      if (selectedFolderId === null) {
        localStorage.setItem(FILE_MANAGER_LAST_FOLDER_KEY, "root");
      } else {
        localStorage.setItem(FILE_MANAGER_LAST_FOLDER_KEY, selectedFolderId);
      }
    } catch {
      // ignore
    }
  }, [selectedFolderId]);

  useEffect(() => {
    fetchData(1, selectedFolderId);
  }, [selectedFolderId]);

  useEffect(() => {
    fetchData(pagination.current, selectedFolderId);
  }, [sortField, sortOrder]);

  useEffect(() => {
    fetchFolders();
  }, []);

  // 恢复上次目录或切换目录时，展开树以显示当前选中目录
  useEffect(() => {
    if (folders.length === 0 || !selectedFolderId) return;
    const path = getPathToFolderId(folders, selectedFolderId);
    if (path && path.length > 0) {
      setExpandedKeys((prev) => {
        const next = new Set([...prev, "root", ...path]);
        return Array.from(next);
      });
    }
  }, [folders, selectedFolderId]);

  const handleMainFileClick = (record: FileRecord) => {
    navigate(`/files/${record.id}`);
  };

  const handleDelete = async (fileId: string) => {
    try {
      await fileApi.delete(fileId);
      message.success("删除成功");
      fetchData(pagination.current, selectedFolderId);
    } catch (error) {
      message.error("删除失败");
    }
  };

  const handleBatchDelete = async () => {
    if (selectedRowKeys.length === 0) {
      message.warning("请先选择要删除的文件");
      return;
    }
    try {
      await fileApi.batchDelete(selectedRowKeys);
      message.success(`成功删除 ${selectedRowKeys.length} 个文件`);
      setSelectedRowKeys([]);
      fetchData(pagination.current, selectedFolderId);
    } catch (error) {
      message.error("批量删除失败");
    }
  };

  const handleBatchMove = async (targetFolderId: string | null) => {
    if (selectedRowKeys.length === 0) {
      message.warning("请先选择要移动的文件");
      return;
    }
    try {
      await fileApi.batchMove(selectedRowKeys, targetFolderId);
      message.success(`成功移动 ${selectedRowKeys.length} 个文件`);
      setSelectedRowKeys([]);
      fetchData(pagination.current, selectedFolderId);
    } catch (error) {
      message.error("批量移动失败");
    }
  };

  const handleDownload = (record: FileRecord) => {
    const url = `${fileApi.getStreamUrl(record.id)}?download=true`;
    const a = document.createElement("a");
    a.href = url;
    a.download = record.original_filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    message.success("开始下载");
  };

  const openTrimModal = (_fileId: string, record: FileRecord) => {
    setTrimTargetFile(record);
    setTrimModalVisible(true);
  };

  const openSplitModal = (fileId: string) => {
    setSplitTargetId(fileId);
    setSplitModalVisible(true);
  };

  const openConvertModal = (fileId: string) => {
    setConvertTargetId(fileId);
    setConvertModalVisible(true);
  };

  const openRecognizeModal = (file: FileRecord) => {
    setRecognizeTargetFile(file);
    setRecognizeModalVisible(true);
  };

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

  // Handle table sort change
  const handleTableChange = (_pagination: any, _filters: any, sorter: any) => {
    if (sorter && sorter.field) {
      // Map frontend field names to backend field names
      const fieldMapping: Record<string, string> = {
        id: "id",
        original_filename: "original_filename",
        file_type: "file_type",
        duration: "duration",
        file_size: "file_size",
        created_at: "created_at",
      };

      const backendField = fieldMapping[sorter.field];
      if (backendField) {
        const newOrder = sorter.order === "ascend" ? "asc" : "desc";
        if (sortField === backendField && sortOrder === newOrder) {
          // Toggle off if clicking the same column with same order
          setSortField(undefined);
          setSortOrder(undefined);
        } else {
          setSortField(backendField);
          setSortOrder(newOrder);
        }
      }
    }
  };

  const mainColumns: ColumnsType<FileRecord> = [
    {
      title: "文件ID",
      dataIndex: "id",
      key: "id",
      ellipsis: true,
      width: 120,
      sorter: true,
      sortOrder:
        sortField === "id"
          ? sortOrder === "asc"
            ? "ascend"
            : "descend"
          : undefined,
    },
    {
      title: "文件名",
      dataIndex: "original_filename",
      key: "original_filename",
      ellipsis: true,
      width: 200,
      sorter: true,
      sortOrder:
        sortField === "original_filename"
          ? sortOrder === "asc"
            ? "ascend"
            : "descend"
          : undefined,
    },
    {
      title: "类型",
      dataIndex: "file_type",
      key: "file_type",
      width: 80,
      sorter: true,
      sortOrder:
        sortField === "file_type"
          ? sortOrder === "asc"
            ? "ascend"
            : "descend"
          : undefined,
      render: (v: string) => {
        const colorMap: Record<string, string> = {
          audio: "blue",
          video: "purple",
          lyrics: "orange",
          subtitles: "cyan",
          text: "geekblue",
        };
        return <Tag color={colorMap[v] ?? "default"}>{v}</Tag>;
      },
    },
    {
      title: "时长",
      dataIndex: "duration",
      key: "duration",
      width: 80,
      sorter: true,
      sortOrder:
        sortField === "duration"
          ? sortOrder === "asc"
            ? "ascend"
            : "descend"
          : undefined,
      render: formatDuration,
    },
    {
      title: "大小",
      dataIndex: "file_size",
      key: "file_size",
      width: 100,
      sorter: true,
      sortOrder:
        sortField === "file_size"
          ? sortOrder === "asc"
            ? "ascend"
            : "descend"
          : undefined,
      render: formatSize,
    },
    {
      title: "采样率",
      dataIndex: "sample_rate",
      key: "sample_rate",
      width: 100,
      render: (v: number | null) => (v ? `${(v / 1000).toFixed(1)} kHz` : "-"),
    },
    {
      title: "声道",
      dataIndex: "channels",
      key: "channels",
      width: 70,
      render: (v: number | null) =>
        v ? (v === 1 ? "单声道" : v === 2 ? "立体声" : `${v}声道`) : "-",
    },
    {
      title: "比特率",
      dataIndex: "bitrate",
      key: "bitrate",
      width: 100,
      render: (v: string | null) => v || "-",
    },
    {
      title: "音质",
      dataIndex: "is_lossless",
      key: "is_lossless",
      width: 80,
      render: (v: boolean | null) =>
        v === true ? (
          <Tag color="green">无损</Tag>
        ) : v === false ? (
          <Tag color="blue">有损</Tag>
        ) : (
          <Tag>未知</Tag>
        ),
    },
    {
      title: "子文件",
      dataIndex: "children_count",
      key: "children_count",
      width: 80,
      render: (count: number) =>
        count > 0 ? <Tag color="purple">{count}</Tag> : "-",
    },
    {
      title: "分类",
      dataIndex: "file_category",
      key: "file_category",
      width: 80,
      render: (v: string | undefined) => {
        const categoryMap: Record<string, { color: string; label: string }> = {
          original: { color: "blue", label: "原始" },
          extract: { color: "purple", label: "提取" },
          convert: { color: "green", label: "转换" },
          split: { color: "orange", label: "拆分" },
        };
        const config = categoryMap[v || ""];
        return config ? <Tag color={config.color}>{config.label}</Tag> : "-";
      },
    },
    {
      title: "创建时间",
      dataIndex: "created_at",
      key: "created_at",
      width: 180,
      sorter: true,
      sortOrder:
        sortField === "created_at"
          ? sortOrder === "asc"
            ? "ascend"
            : "descend"
          : undefined,
      render: (text: string) => new Date(text).toLocaleString(),
    },
    {
      title: "操作",
      key: "action",
      width: 100,
      fixed: "right",
      render: (_, record) => {
        const isLyricsOrSubtitles =
          record.file_type === "lyrics" || record.file_type === "subtitles";
        const menuItems: MenuProps["items"] = [
          {
            key: "download",
            label: "下载",
            icon: <DownloadOutlined />,
            onClick: (e) => {
              e.domEvent.stopPropagation();
              handleDownload(record);
            },
          },
          ...(isLyricsOrSubtitles
            ? [
                {
                  key: "translate",
                  label: "翻译",
                  icon: <TranslationOutlined />,
                  onClick: (e: {
                    domEvent: { stopPropagation: () => void };
                  }) => {
                    e.domEvent.stopPropagation();
                    navigate(`/files/translate/${record.id}`);
                  },
                },
                {
                  key: "dub",
                  label: "配音",
                  icon: <CustomerServiceOutlined />,
                  onClick: (e: {
                    domEvent: { stopPropagation: () => void };
                  }) => {
                    e.domEvent.stopPropagation();
                    navigate(`/files/dub/${record.id}`);
                  },
                },
              ]
            : []),
          {
            key: "recognize",
            label: "识别",
            icon: <AudioOutlined />,
            onClick: (e) => {
              e.domEvent.stopPropagation();
              openRecognizeModal(record);
            },
          },
          {
            key: "trim",
            label: "剪切",
            icon: <ScissorOutlined />,
            onClick: (e) => {
              e.domEvent.stopPropagation();
              openTrimModal(record.id, record);
            },
          },
          {
            key: "split",
            label: "拆分",
            icon: <SwapOutlined />,
            onClick: async (e) => {
              e.domEvent.stopPropagation();
              await openSplitModal(record.id);
            },
          },
          {
            key: "convert",
            label: "转换",
            icon: <SwapOutlined />,
            onClick: (e) => {
              e.domEvent.stopPropagation();
              openConvertModal(record.id);
            },
          },
          {
            key: "move",
            label: "移动到",
            icon: <DragOutlined />,
            onClick: (e) => {
              e.domEvent.stopPropagation();
              setMoveTargetFileId(record.id);
              setMoveFileModalVisible(true);
            },
          },
          {
            key: "set-parent",
            label: "设为子文件",
            icon: <ApartmentOutlined />,
            onClick: (e) => {
              e.domEvent.stopPropagation();
              openParentPicker([record.id]);
            },
          },
          { type: "divider" },
          {
            key: "delete",
            label: (
              <Popconfirm
                title="确定删除此文件?"
                onConfirm={(e) => {
                  e?.stopPropagation();
                  handleDelete(record.id);
                }}
                okText="确定"
                cancelText="取消"
              >
                <span style={{ color: "inherit" }}>删除</span>
              </Popconfirm>
            ),
            icon: (
              <Popconfirm
                title="确定删除此文件?"
                onConfirm={(e) => {
                  e?.stopPropagation();
                  handleDelete(record.id);
                }}
                okText="确定"
                cancelText="取消"
              >
                <DeleteOutlined />
              </Popconfirm>
            ),
            danger: true,
            onClick: (e) => {
              e.domEvent.stopPropagation();
            },
          },
        ];

        return (
          <Space size="small">
            <Button
              type="link"
              size="small"
              icon={<EyeOutlined />}
              onClick={(e) => {
                e.stopPropagation();
                handleMainFileClick(record);
              }}
            >
              查看
            </Button>
            <Dropdown menu={{ items: menuItems }} trigger={["click"]}>
              <Button
                type="link"
                size="small"
                icon={<MoreOutlined />}
                onClick={(e) => e.stopPropagation()}
              />
            </Dropdown>
          </Space>
        );
      },
    },
  ];

  // Folder operations
  const handleCreateFolder = async (name: string) => {
    try {
      await fileApi.createFolder(name, createFolderParentId);
      message.success("创建成功");
      setCreateFolderModalVisible(false);
      fetchFolders();
    } catch {
      message.error("创建失败");
    }
  };

  const handleEditFolder = async (name: string) => {
    if (!editingFolder) return;
    try {
      await fileApi.updateFolder(editingFolder.id, name);
      message.success("更新成功");
      setEditFolderModalVisible(false);
      setEditingFolder(null);
      fetchFolders();
    } catch {
      message.error("更新失败");
    }
  };

  const handleDeleteFolder = async (folderId: string) => {
    try {
      const result = await fileApi.deleteFolder(folderId);
      message.success(result.message || "删除成功");
      fetchFolders();
      if (selectedFolderId === folderId) {
        setSelectedFolderId(null);
      }
    } catch (error) {
      message.error("删除失败");
    }
  };

  const handleMoveFile = async (targetFolderId: string | null) => {
    if (!moveTargetFileId) return;
    try {
      await fileApi.moveFile(moveTargetFileId, targetFolderId);
      message.success("移动成功");
      setMoveFileModalVisible(false);
      setMoveTargetFileId(null);
      fetchData(pagination.current, selectedFolderId);
    } catch (error) {
      message.error("移动失败");
    }
  };

  const openParentPicker = (targetIds: string[]) => {
    if (targetIds.length === 0) {
      message.warning("请先选择要设置的文件");
      return;
    }
    setParentTargetIds(targetIds);
    setParentPickerVisible(true);
  };

  const handleMoveFolder = async (targetParentId: string | null) => {
    if (!moveTargetFolderId) return;
    try {
      await fileApi.moveFolder(moveTargetFolderId, targetParentId);
      message.success("文件夹移动成功");
      setMoveFolderModalVisible(false);
      setMoveTargetFolderId(null);
      fetchFolders();
    } catch (error) {
      message.error((error as Error).message || "移动失败");
    }
  };

  // 从树中查找文件夹节点
  const findFolderInTree = (
    folderList: Folder[],
    id: string,
  ): Folder | null => {
    for (const f of folderList) {
      if (f.id === id) return f;
      const found = f.children ? findFolderInTree(f.children, id) : null;
      if (found) return found;
    }
    return null;
  };

  // 从根到目标文件夹的祖先 id 路径（用于恢复时展开树）
  const getPathToFolderId = (
    folderList: Folder[],
    targetId: string,
    path: string[] = [],
  ): string[] | null => {
    for (const f of folderList) {
      if (f.id === targetId) return path;
      const found = f.children
        ? getPathToFolderId(f.children, targetId, [...path, f.id])
        : null;
      if (found) return found;
    }
    return null;
  };

  // 收集文件夹自身及所有后代 id（用于移动时排除，避免移入自身或子目录）
  const getFolderAndDescendantIds = (folder: Folder): Set<string> => {
    const ids = new Set<string>([folder.id]);
    (folder.children || []).forEach((c) =>
      getFolderAndDescendantIds(c).forEach((i) => ids.add(i)),
    );
    return ids;
  };

  // 目录树节点操作下拉菜单
  const getFolderMenuItems = (folder: Folder): MenuProps["items"] => [
    {
      key: "add",
      label: "新建子文件夹",
      icon: <PlusOutlined />,
      onClick: (e) => {
        e.domEvent.stopPropagation();
        setCreateFolderParentId(folder.id);
        setCreateFolderModalVisible(true);
      },
    },
    {
      key: "move",
      label: "移动到",
      icon: <DragOutlined />,
      onClick: (e) => {
        e.domEvent.stopPropagation();
        setMoveTargetFolderId(folder.id);
        setMoveFolderModalVisible(true);
      },
    },
    {
      key: "rename",
      label: "重命名",
      icon: <EditOutlined />,
      onClick: (e) => {
        e.domEvent.stopPropagation();
        setEditingFolder(folder);
        setEditFolderModalVisible(true);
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
        Modal.confirm({
          title: "确定删除此文件夹?",
          content: "文件夹及其子文件夹、所有文件将被永久删除，不可恢复！",
          okText: "确定删除",
          cancelText: "取消",
          okButtonProps: { danger: true },
          onOk: () => handleDeleteFolder(folder.id),
        });
      },
    },
  ];

  // Build tree data for Ant Design Tree（右键触发下拉菜单）
  const buildTreeData = (folderList: Folder[]): any[] => {
    return folderList.map((folder) => ({
      key: folder.id,
      title: (
        <Dropdown
          menu={{ items: getFolderMenuItems(folder) }}
          trigger={["contextMenu"]}
          placement="bottomRight"
        >
          <div className="flex items-center gap-1 min-w-0 w-full truncate">
            <FolderOutlined className="text-yellow-500 flex-shrink-0" />
            <span className="truncate">{folder.name}</span>
          </div>
        </Dropdown>
      ),
      children: folder.children ? buildTreeData(folder.children) : [],
    }));
  };

  const rootMenuItems: MenuProps["items"] = [
    {
      key: "add",
      label: "新建文件夹",
      icon: <PlusOutlined />,
      onClick: (e) => {
        e.domEvent.stopPropagation();
        setCreateFolderParentId(null);
        setCreateFolderModalVisible(true);
      },
    },
  ];

  const treeData = [
    {
      key: "root",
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
      children: buildTreeData(folders),
    },
  ];

  // Move file modal tree data
  const moveFileTreeData = [
    {
      key: "null",
      title: (
        <span className="flex items-center gap-1">
          <FolderOutlined className="text-yellow-500" />
          根目录
        </span>
      ),
      children: folders.map((folder) => ({
        key: folder.id,
        title: (
          <span className="flex items-center gap-1">
            <FolderOutlined className="text-yellow-500" />
            {folder.name}
          </span>
        ),
        children:
          folder.children?.map((child) => ({
            key: child.id,
            title: (
              <span className="flex items-center gap-1">
                <FolderOutlined className="text-yellow-500" />
                {child.name}
              </span>
            ),
          })) || [],
      })),
    },
  ];

  // 设为子文件弹窗里的目录树（纯选择，无右键菜单）
  // 移动文件夹弹窗用树：排除当前要移动的文件夹及其所有子目录，避免移入自身或子目录
  const buildMoveFolderTreeData = (
    folderList: Folder[],
    excludeIds: Set<string>,
  ): any[] =>
    folderList
      .filter((f) => !excludeIds.has(f.id))
      .map((folder) => ({
        key: folder.id,
        title: (
          <span className="flex items-center gap-1">
            <FolderOutlined className="text-yellow-500" />
            {folder.name}
          </span>
        ),
        children: folder.children
          ? buildMoveFolderTreeData(folder.children, excludeIds)
          : [],
      }));

  const moveTargetFolderNode = moveTargetFolderId
    ? findFolderInTree(folders, moveTargetFolderId)
    : null;
  const moveFolderExcludeIds = moveTargetFolderNode
    ? getFolderAndDescendantIds(moveTargetFolderNode)
    : new Set<string>();

  const moveFolderTreeData = [
    {
      key: "null",
      title: (
        <span className="flex items-center gap-1">
          <FolderOutlined className="text-yellow-500" />
          根目录
        </span>
      ),
      children: buildMoveFolderTreeData(folders, moveFolderExcludeIds),
    },
  ];

  return (
    <div
      style={{
        height: "calc(100vh - 64px)",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <Spin
        spinning={recognizing}
        tip={
          recognizeProgress
            ? `${recognizeProgress.message}，已用 ${Math.round(recognizeProgress.elapsed)} 秒`
            : "正在识别中…（首次识别要加载模型，约 1 分钟）"
        }
        style={{ height: "100%" }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            height: "100%",
            padding: "16px",
          }}
        >
          <div
            className="flex justify-between items-center mb-4"
            style={{ flexShrink: 0 }}
          >
            <Title level={3} className="m-0">
              文件管理
            </Title>
            <Button
              type="primary"
              icon={<UploadOutlined />}
              onClick={() => setUploadModalVisible(true)}
            >
              上传文件
            </Button>
          </div>

          <div
            className="flex"
            style={{
              userSelect: isResizing ? "none" : "auto",
              height: "calc(100vh - 180px)",
              minHeight: 0,
              overflow: "hidden",
            }}
          >
            {/* Folder Tree */}
            <div
              className="flex-shrink-0 flex flex-col"
              style={{
                width: folderPanelWidth,
                height: "100%",
                border: "1px solid var(--border-1)",
                borderRadius: "12px",
                background: "var(--surface-1)",
              }}
            >
              <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
                <span className="font-medium">目录</span>
                <Button
                  type="text"
                  size="small"
                  icon={<FolderAddOutlined />}
                  onClick={() => {
                    setCreateFolderParentId(null);
                    setCreateFolderModalVisible(true);
                  }}
                >
                  新建
                </Button>
              </div>
              <div className="flex-1 overflow-auto p-3">
                <Tree
                  treeData={treeData}
                  selectedKeys={[selectedFolderId || "root"]}
                  expandedKeys={expandedKeys}
                  onExpand={(keys) => setExpandedKeys(keys as string[])}
                  onSelect={(keys) => {
                    const key = keys[0];
                    // 如果 keys 为空（重复点击已选中的节点），保持当前选择不变
                    if (!key) return;
                    if (key === "root") {
                      setSelectedFolderId(null);
                    } else {
                      setSelectedFolderId(key as string);
                    }
                  }}
                />
              </div>
            </div>

            {/* Resizer */}
            <div
              className="cursor-col-resize flex-shrink-0"
              style={{
                backgroundColor: isResizing ? "var(--brand)" : "var(--border-2)",
                cursor: "col-resize",
                minWidth: "6px",
                width: "6px",
                height: "100%",
                transition: "background-color 0.2s",
              }}
              onMouseEnter={(e) => {
                if (!isResizing) {
                  e.currentTarget.style.backgroundColor = "var(--brand-ring)";
                }
              }}
              onMouseLeave={(e) => {
                if (!isResizing) {
                  e.currentTarget.style.backgroundColor = "var(--border-2)";
                }
              }}
              onMouseDown={(e) => {
                setIsResizing(true);
                const startX = e.clientX;
                const startWidth = folderPanelWidth;

                const handleMouseMove = (moveEvent: MouseEvent) => {
                  const delta = moveEvent.clientX - startX;
                  const newWidth = Math.max(
                    150,
                    Math.min(500, startWidth + delta),
                  );
                  setFolderPanelWidth(newWidth);
                };

                const handleMouseUp = () => {
                  setIsResizing(false);
                  document.removeEventListener("mousemove", handleMouseMove);
                  document.removeEventListener("mouseup", handleMouseUp);
                };

                document.addEventListener("mousemove", handleMouseMove);
                document.addEventListener("mouseup", handleMouseUp);
              }}
            />

            {/* File List */}
            <div
              className="flex-1 flex flex-col"
              style={{
                height: "100%",
                minWidth: 0,
                border: "1px solid var(--border-1)",
                borderRadius: "12px",
                background: "var(--surface-1)",
              }}
            >
              <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
                <span className="font-medium">{`原始文件列表${selectedFolderId ? " - 当前目录" : " - 根目录"}`}</span>
                {selectedRowKeys.length > 0 && (
                  <Space size="small">
                    <Button
                      size="small"
                      icon={<ApartmentOutlined />}
                      onClick={() => openParentPicker(selectedRowKeys as string[])}
                    >
                      批量设为子文件 ({selectedRowKeys.length})
                    </Button>
                    <Button
                      type="primary"
                      size="small"
                      icon={<DragOutlined />}
                      onClick={() => setBatchMoveModalVisible(true)}
                    >
                      批量移动 ({selectedRowKeys.length})
                    </Button>
                    <Popconfirm
                      title={`确定删除选中的 ${selectedRowKeys.length} 个文件?`}
                      onConfirm={handleBatchDelete}
                      okText="确定"
                      cancelText="取消"
                    >
                      <Button
                        type="primary"
                        danger
                        size="small"
                        icon={<DeleteOutlined />}
                      >
                        批量删除 ({selectedRowKeys.length})
                      </Button>
                    </Popconfirm>
                  </Space>
                )}
              </div>
              <div className="px-4 py-2 border-b border-gray-100 flex flex-wrap items-center gap-2">
                <Input
                  placeholder="文件ID"
                  allowClear
                  value={searchId}
                  onChange={(e) => setSearchId(e.target.value)}
                  style={{ width: 140 }}
                  size="small"
                />
                <Input
                  placeholder="文件名"
                  allowClear
                  value={searchName}
                  onChange={(e) => setSearchName(e.target.value)}
                  style={{ width: 160 }}
                  size="small"
                />
                <Select
                  placeholder="类型"
                  allowClear
                  value={searchFileType || undefined}
                  onChange={(v) => setSearchFileType(v ?? "")}
                  style={{ width: 100 }}
                  size="small"
                  options={[
                    { value: "", label: "全部" },
                    { value: "audio", label: "音频" },
                    { value: "video", label: "视频" },
                    { value: "lyrics", label: "歌词" },
                    { value: "subtitles", label: "字幕" },
                    { value: "text", label: "文本" },
                  ]}
                />
                <Select
                  placeholder="分类"
                  allowClear
                  value={searchFileCategory || undefined}
                  onChange={(v) => setSearchFileCategory(v ?? "")}
                  style={{ width: 100 }}
                  size="small"
                  options={[
                    { value: "", label: "全部" },
                    { value: "raw", label: "原始" },
                    { value: "extract", label: "提取" },
                    { value: "convert", label: "转换" },
                  ]}
                />
                <Space size="small">
                  <Button
                    type="primary"
                    size="small"
                    onClick={() => fetchData(1, selectedFolderId)}
                  >
                    搜索
                  </Button>
                  <Button
                    size="small"
                    onClick={() => {
                      setSearchId("");
                      setSearchName("");
                      setSearchFileType("");
                      setSearchFileCategory("");
                      fetchData(1, selectedFolderId, {
                        searchId: "",
                        searchName: "",
                        fileType: "",
                        fileCategory: "",
                      });
                    }}
                  >
                    重置
                  </Button>
                </Space>
              </div>
              <div className="flex-1 overflow-auto p-3">
                <Table
                  columns={mainColumns}
                  dataSource={data}
                  rowKey="id"
                  loading={loading}
                  size="small"
                  scroll={{ x: "max-content" }}
                  pagination={{
                    ...pagination,
                    showSizeChanger: false,
                    showTotal: (total) => `共 ${total} 个文件`,
                    onChange: (page) => fetchData(page, selectedFolderId),
                  }}
                  onChange={handleTableChange}
                  onRow={(record) => ({
                    onClick: () => handleMainFileClick(record),
                    className: "cursor-pointer hover:bg-gray-50",
                  })}
                  rowSelection={{
                    selectedRowKeys,
                    onChange: (keys) => setSelectedRowKeys(keys as string[]),
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      </Spin>

      <UploadModal
        open={uploadModalVisible}
        folderId={selectedFolderId}
        folderName={
          selectedFolderId
            ? (findFolderInTree(folders, selectedFolderId)?.name ?? "当前目录")
            : "根目录"
        }
        onClose={() => setUploadModalVisible(false)}
        onUploaded={() => fetchData(1, selectedFolderId)}
      />

      <SplitModal
        open={splitModalVisible}
        fileId={splitTargetId}
        onClose={() => {
          setSplitModalVisible(false);
          setSplitTargetId(null);
        }}
        onDone={() => fetchData(pagination.current, selectedFolderId)}
      />

      <ConvertModal
        open={convertModalVisible}
        fileId={convertTargetId}
        onClose={() => {
          setConvertModalVisible(false);
          setConvertTargetId(null);
        }}
        onDone={() => fetchData(pagination.current, selectedFolderId)}
      />

      <RecognizeModal
        open={recognizeModalVisible}
        file={recognizeTargetFile}
        onClose={() => {
          setRecognizeModalVisible(false);
          setRecognizeTargetFile(null);
        }}
        onProgress={setRecognizeProgress}
        onBusyChange={setRecognizing}
        onDone={() => fetchData(pagination.current, selectedFolderId)}
      />
      <TrimModal
        open={trimModalVisible}
        file={trimTargetFile}
        onClose={() => {
          setTrimModalVisible(false);
          setTrimTargetFile(null);
        }}
        onDone={() => fetchData(pagination.current, selectedFolderId)}
      />


      <FolderNameModal
        open={createFolderModalVisible}
        title="新建文件夹"
        onCancel={() => setCreateFolderModalVisible(false)}
        onConfirm={(name) => handleCreateFolder(name)}
      />

      <FolderNameModal
        open={editFolderModalVisible}
        title="重命名文件夹"
        initialName={editingFolder?.name ?? ""}
        onCancel={() => {
          setEditFolderModalVisible(false);
          setEditingFolder(null);
        }}
        onConfirm={(name) => handleEditFolder(name)}
      />


      <ParentPickerModal
        open={parentPickerVisible}
        targetIds={parentTargetIds}
        folders={folders}
        defaultFolderId={selectedFolderId}
        onCancel={() => setParentPickerVisible(false)}
        onDone={() => {
          setSelectedRowKeys([]);
          fetchData(pagination.current, selectedFolderId);
        }}
      />


      <FolderPickerModal
        open={moveFileModalVisible}
        title="移动到文件夹"
        treeData={moveFileTreeData}
        onCancel={() => {
          setMoveFileModalVisible(false);
          setMoveTargetFileId(null);
        }}
        onPick={handleMoveFile}
      />

      <FolderPickerModal
        open={moveFolderModalVisible}
        title="移动文件夹到"
        treeData={moveFolderTreeData}
        onCancel={() => {
          setMoveFolderModalVisible(false);
          setMoveTargetFolderId(null);
        }}
        onPick={handleMoveFolder}
      />

      <FolderPickerModal
        open={batchMoveModalVisible}
        title={`批量移动 ${selectedRowKeys.length} 个文件到文件夹`}
        treeData={moveFileTreeData}
        onCancel={() => setBatchMoveModalVisible(false)}
        onPick={(folderId) => {
          void handleBatchMove(folderId);
          setBatchMoveModalVisible(false);
        }}
      />

    </div>
  );
}
