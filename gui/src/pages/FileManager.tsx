import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import {
  Button,
  Typography,
  message,
  Modal,
  Spin,
} from "antd";
import type { MenuProps } from "antd";
import {
  UploadOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import { fileApi, type ASRTaskProgress, type Folder } from "@/services/api";
import type { FileRecord } from "@/types";
import { ConvertModal } from "@/components/filemanager/ConvertModal";
import { RecognizeModal } from "@/components/filemanager/RecognizeModal";
import { SplitModal } from "@/components/filemanager/SplitModal";
import { UploadModal } from "@/components/filemanager/UploadModal";
import { FolderNameModal } from "@/components/filemanager/FolderNameModal";
import { buildFileColumns } from "@/components/filemanager/fileColumns";

import { FolderPanel } from "@/components/filemanager/FolderPanel";
import {
  findFolderInTree,
  getFolderAndDescendantIds,
  getPathToFolderId,
} from "@/components/filemanager/folderTree";

import { FileListToolbar } from "@/components/filemanager/FileListToolbar";

import { FileTable } from "@/components/filemanager/FileTable";
import { buildFolderMenuItems } from "@/components/filemanager/folderMenu";

import {
  buildMenuTree,
  buildPickerTree,
  buildRootMenuNode,
  buildRootPickerNode,
} from "@/components/filemanager/folderTree";
import { FolderPickerModal } from "@/components/filemanager/FolderPickerModal";
import { ParentPickerModal } from "@/components/filemanager/ParentPickerModal";
import { TrimModal } from "@/components/filemanager/TrimModal";
import { useFileFolders } from "@/components/filemanager/useFileFolders";

const { Title } = Typography;

export default function FileManager() {
  const navigate = useNavigate();
  const { folders, selectedFolderId, setSelectedFolderId, fetchFolders } =
    useFileFolders();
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

  const [createFolderModalVisible, setCreateFolderModalVisible] = useState(false);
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

  // 切换目录时回到第一页重新拉列表
  useEffect(() => {
    fetchData(1, selectedFolderId);
  }, [selectedFolderId]);

  useEffect(() => {
    fetchData(pagination.current, selectedFolderId);
  }, [sortField, sortOrder]);

  useEffect(() => {
    void fetchFolders();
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

  const mainColumns = buildFileColumns({
    sortField,
    sortOrder,
    onOpen: (record) => handleMainFileClick(record),
    onDownload: (record) => handleDownload(record),
    onDelete: (fileId) => handleDelete(fileId),
    onRecognize: (record) => openRecognizeModal(record),
    onTrim: (record) => openTrimModal(record.id, record),
    onSplit: (fileId) => openSplitModal(fileId),
    onConvert: (fileId) => openConvertModal(fileId),
    onMove: (record) => {
      setMoveTargetFileId(record.id);
      setMoveFileModalVisible(true);
    },
    onSetParent: (fileId) => openParentPicker([fileId]),
    onNavigate: (path) => navigate(path),
  });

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
  // 目录树节点操作下拉菜单
  const getFolderMenuItems = (folder: Folder) =>
    buildFolderMenuItems(folder, {
      onCreateChild: (f) => {
        setCreateFolderParentId(f.id);
        setCreateFolderModalVisible(true);
      },
      onMove: (f) => {
        setMoveTargetFolderId(f.id);
        setMoveFolderModalVisible(true);
      },
      onRename: (f) => {
        setEditingFolder(f);
        setEditFolderModalVisible(true);
      },
      onDelete: (f) =>
        Modal.confirm({
          title: "确定删除此文件夹?",
          content: "文件夹及其子文件夹、所有文件将被永久删除，不可恢复！",
          okText: "确定删除",
          cancelText: "取消",
          okButtonProps: { danger: true },
          onOk: () => handleDeleteFolder(f.id),
        }),
    });

  // Build tree data for Ant Design Tree（右键触发下拉菜单）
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

  const treeData = buildRootMenuNode(
    buildMenuTree(folders, getFolderMenuItems),
    rootMenuItems,
  );

  // 移动弹窗用树：根节点 key 为 null，选中即移到根目录
  const moveFileTreeData = buildRootPickerNode(buildPickerTree(folders));

  const moveTargetFolderNode = moveTargetFolderId
    ? findFolderInTree(folders, moveTargetFolderId)
    : null;
  const moveFolderExcludeIds = moveTargetFolderNode
    ? getFolderAndDescendantIds(moveTargetFolderNode)
    : new Set<string>();
  // 移动文件夹时排除自身及其子目录，避免移进自己
  const moveFolderTreeData = buildRootPickerNode(
    buildPickerTree(folders, moveFolderExcludeIds),
  );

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
              height: "calc(100vh - 180px)",
              minHeight: 0,
              overflow: "hidden",
            }}
          >
            <FolderPanel
              treeData={treeData}
              selectedFolderId={selectedFolderId}
              onSelectFolder={(folderId) => setSelectedFolderId(folderId)}
              expandedKeys={expandedKeys}
              onExpand={(keys) => setExpandedKeys(keys)}
              onCreateFolder={() => {
                setCreateFolderParentId(null);
                setCreateFolderModalVisible(true);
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
              <FileListToolbar
                title={`原始文件列表${selectedFolderId ? " - 当前目录" : " - 根目录"}`}
                selectedCount={selectedRowKeys.length}
                onBatchSetParent={() => openParentPicker(selectedRowKeys as string[])}
                onBatchMove={() => setBatchMoveModalVisible(true)}
                onBatchDelete={() => void handleBatchDelete()}
                searchId={searchId}
                onSearchIdChange={setSearchId}
                searchName={searchName}
                onSearchNameChange={setSearchName}
                fileType={searchFileType}
                onFileTypeChange={setSearchFileType}
                fileCategory={searchFileCategory}
                onFileCategoryChange={setSearchFileCategory}
                onSearch={() => fetchData(1, selectedFolderId)}
                onReset={() => {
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
              />
              <div className="flex-1 overflow-auto p-3">
                <FileTable
                  columns={mainColumns}
                  data={data}
                  loading={loading}
                  pagination={{
                    current: pagination.current,
                    pageSize: pagination.pageSize,
                    total: pagination.total,
                  }}
                  onPageChange={(page) => fetchData(page, selectedFolderId)}
                  onChange={handleTableChange}
                  onRowClick={handleMainFileClick}
                  selectedRowKeys={selectedRowKeys}
                  onSelectionChange={setSelectedRowKeys}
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
