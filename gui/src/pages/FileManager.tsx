import React, { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import {
  Table,
  Button,
  Typography,
  message,
  Modal,
  Upload,
  Space,
  Tag,
  Popconfirm,
  Slider,
  Select,
  Divider,
  Spin,
  InputNumber,
  Row,
  Col,
  Dropdown,
  Alert,
  Tree,
  Input,
  Form,
  Radio,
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
import type { RcFile, UploadFile } from "antd/es/upload/interface";
import { fileApi, asrApi, type ASRTaskProgress, type Folder } from "@/services/api";
import type { FileRecord } from "@/types";
import Waveform from "@/components/Waveform";
import { formatTime } from "@/utils/audio";

const { Title, Text } = Typography;
const { Dragger } = Upload;

const FILE_MANAGER_LAST_FOLDER_KEY = "file-manager-last-folder-id";

const MODEL_OPTIONS = [
  { value: "Qwen3-ASR-1.7B", label: "Qwen3-ASR-1.7B (推荐)" },
];

const AUDIO_FORMATS = {
  MP3: { description: "MP3 - 通用格式，体积小" },
  WAV: { description: "WAV - 无损，体积大" },
  FLAC: { description: "FLAC - 无损压缩" },
  OGG: { description: "OGG - 开源格式" },
};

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
  const [uploadDescriptions, setUploadDescriptions] = useState<Record<string, string>>({});
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [splitModalVisible, setSplitModalVisible] = useState(false);
  const [convertModalVisible, setConvertModalVisible] = useState(false);
  const [splitDuration, setSplitDuration] = useState(300);
  const [splitSnapSearchSec, setSplitSnapSearchSec] = useState(2.5);
  const [targetFormat, setTargetFormat] = useState("MP3");
  const [splitTargetId, setSplitTargetId] = useState<string | null>(null);
  const [convertTargetId, setConvertTargetId] = useState<string | null>(null);
  const [splitExistingChildren, setSplitExistingChildren] = useState<number>(0);
  const [splitting, setSplitting] = useState(false);
  const [converting, setConverting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<React.ReactNode>(null);
  const [recognizing, setRecognizing] = useState(false);
  const [recognizeProgress, setRecognizeProgress] = useState<ASRTaskProgress | null>(null);
  const [trimModalVisible, setTrimModalVisible] = useState(false);
  const [trimTargetId, setTrimTargetId] = useState<string | null>(null);
  const [trimTargetFile, setTrimTargetFile] = useState<FileRecord | null>(null);
  const [trimStartTime, setTrimStartTime] = useState(0);
  const [trimEndTime, setTrimEndTime] = useState(0);
  const [trimming, setTrimming] = useState(false);
  const audioRef = useRef<HTMLAudioElement>(null);
  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);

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
  const [folderForm] = Form.useForm();
  const [editingFolder, setEditingFolder] = useState<Folder | null>(null);
  const [editFolderModalVisible, setEditFolderModalVisible] = useState(false);
  const [editFolderForm] = Form.useForm();
  const [moveFileModalVisible, setMoveFileModalVisible] = useState(false);
  const [moveTargetFileId, setMoveTargetFileId] = useState<string | null>(null);
  // 设为子文件：从文件列表里挑一个父文件
  const [parentPickerVisible, setParentPickerVisible] = useState(false);
  const [parentTargetIds, setParentTargetIds] = useState<string[]>([]);
  const [parentCandidates, setParentCandidates] = useState<FileRecord[]>([]);
  const [parentCandidatesLoading, setParentCandidatesLoading] = useState(false);
  const [parentCandidateSearch, setParentCandidateSearch] = useState("");
  const [parentCandidateType, setParentCandidateType] = useState<"audio" | "video" | "all">("audio");
  const [parentCandidatePagination, setParentCandidatePagination] = useState({
    current: 1,
    pageSize: 10,
    total: 0,
  });
  const [selectedParentFile, setSelectedParentFile] = useState<FileRecord | null>(null);
  const [settingParent, setSettingParent] = useState(false);
  const [parentCandidateFolderId, setParentCandidateFolderId] = useState<string | null>(null);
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
  const [recognizeModel, setRecognizeModel] = useState("Qwen3-ASR-1.7B");
  const [recognizeGenerateLyrics, setRecognizeGenerateLyrics] = useState(true);
  const [recognizeGenerateSubtitle, setRecognizeGenerateSubtitle] =
    useState(true);
  const [recognizeGenerateText, setRecognizeGenerateText] = useState(true);
  const [recognizeMaxSplitDuration, setRecognizeMaxSplitDuration] =
    useState(300);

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

  useEffect(() => {
    audioContextRef.current = new AudioContext();
    return () => {
      if (audioContextRef.current) {
        audioContextRef.current.close();
      }
    };
  }, []);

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

  const openTrimModal = async (fileId: string, record: FileRecord) => {
    setTrimTargetId(fileId);
    setTrimTargetFile(record);
    setTrimStartTime(0);
    setTrimEndTime(record.duration || 0);
    setTrimModalVisible(true);
    setAudioBuffer(null);

    try {
      const url = fileApi.getStreamUrl(fileId);
      const response = await fetch(url);
      const arrayBuffer = await response.arrayBuffer();

      if (audioContextRef.current) {
        const buffer =
          await audioContextRef.current.decodeAudioData(arrayBuffer);
        setAudioBuffer(buffer);
      }
    } catch (error) {
      console.error("Failed to load audio for waveform:", error);
    }
  };

  const handleTrim = async () => {
    if (!trimTargetId || !trimTargetFile) return;

    if (trimStartTime >= trimEndTime) {
      message.error("开始时间必须小于结束时间");
      return;
    }

    setTrimming(true);
    try {
      const result = await fileApi.trim(
        trimTargetId,
        trimStartTime,
        trimEndTime,
      );
      message.success(result.message || "剪切成功");
      setTrimModalVisible(false);
      fetchData(pagination.current, selectedFolderId);
    } catch (error) {
      message.error("剪切失败");
    } finally {
      setTrimming(false);
    }
  };

  const formatToMMSS = (value: number | undefined): string => {
    if (value === undefined) return "00:00";
    const mins = Math.floor(value / 60);
    const secs = Math.floor(value % 60);
    return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  };

  const parseMMSS = (displayValue: string | undefined): number => {
    if (!displayValue) return 0;
    const parts = displayValue.split(":");
    if (parts.length === 2) {
      const mins = parseInt(parts[0], 10);
      const secs = parseInt(parts[1], 10);
      if (!isNaN(mins) && !isNaN(secs)) {
        return mins * 60 + secs;
      }
    }
    const num = parseFloat(displayValue);
    return isNaN(num) ? 0 : num;
  };

  const handleSelectionChange = (start: number, end: number) => {
    setTrimStartTime(start);
    setTrimEndTime(end);
  };

  const handleStartTimeChange = (value: number | null) => {
    if (value === null || !trimTargetFile) return;
    const newStart = Math.max(0, Math.min(value, trimEndTime - 0.1));
    setTrimStartTime(newStart);
  };

  const handleEndTimeChange = (value: number | null) => {
    if (value === null || !trimTargetFile) return;
    const newEnd = Math.min(
      trimTargetFile.duration || 0,
      Math.max(value, trimStartTime + 0.1),
    );
    setTrimEndTime(newEnd);
  };

  const handleUpload = async () => {
    if (fileList.length === 0) {
      setUploadError("请选择文件");
      return;
    }

    const files = fileList
      .map((f) => f.originFileObj)
      .filter((f): f is RcFile => f != null);
    if (files.length === 0) {
      setUploadError("请选择有效文件");
      return;
    }

    const descriptions = fileList.map((f) => uploadDescriptions[f.uid ?? f.name] ?? "");

    setUploading(true);
    setUploadError(null);

    try {
      const { results } = await fileApi.uploadBatch(
        files,
        selectedFolderId,
        descriptions,
      );

      const failed = results.filter((r) => "error" in r && r.error);
      const alreadyExists = results.filter((r) => r.already_exists);
      const succeeded = results.filter((r) => r.id && !("error" in r && r.error));

      if (failed.length > 0) {
        setUploadError(
          <span>
            部分上传失败：
            {failed.map((r, i) => (
              <span key={i}>
                {r.original_filename}: {r.error ?? r.message}
              </span>
            ))}
          </span>,
        );
      } else if (alreadyExists.length > 0 && succeeded.length === 0) {
        setUploadError(
          <span>
            {alreadyExists.length} 个文件已存在，已跳过。
            {alreadyExists[0].id && (
              <>
                {" "}
                <a
                  onClick={() => navigate(`/files/${alreadyExists[0].id}`)}
                  style={{ color: "var(--brand)", cursor: "pointer" }}
                >
                  查看第一个
                </a>
              </>
            )}
          </span>,
        );
        setUploading(false);
        return;
      }

      setUploadModalVisible(false);
      setFileList([]);
      setUploadDescriptions({});
      fetchData(1, selectedFolderId);
      if (failed.length > 0) {
        message.error(`上传完成，其中 ${failed.length} 个失败：${failed.map((r) => r.original_filename).join("、")}`);
      } else {
        message.success(
          succeeded.length > 0
            ? `成功上传 ${succeeded.length} 个文件${alreadyExists.length > 0 ? `，${alreadyExists.length} 个已存在已跳过` : ""}`
            : "上传完成",
        );
      }
    } catch (error) {
      const errorMessage = (error as Error).message;
      setUploadError(`上传失败: ${errorMessage}`);
    } finally {
      setUploading(false);
    }
  };

  const openSplitModal = async (fileId: string) => {
    setSplitTargetId(fileId);
    try {
      const childFiles = await fileApi.getChildren(fileId);
      setSplitExistingChildren(childFiles.length);
    } catch {
      setSplitExistingChildren(0);
    }
    setSplitModalVisible(true);
  };

  const handleSplit = async () => {
    if (!splitTargetId) return;

    setSplitting(true);
    try {
      const result = await fileApi.split(splitTargetId, splitDuration, splitSnapSearchSec);
      message.success(result.message || "拆分成功");
      setSplitModalVisible(false);
      setSplitExistingChildren(0);
      fetchData(pagination.current, selectedFolderId);
    } catch (error) {
      message.error("拆分失败");
    } finally {
      setSplitting(false);
    }
  };

  const openConvertModal = (fileId: string) => {
    setConvertTargetId(fileId);
    setConvertModalVisible(true);
  };

  const handleConvert = async () => {
    if (!convertTargetId) return;

    setConverting(true);
    try {
      const result = await fileApi.convert(convertTargetId, targetFormat);
      message.success(result.message || "转换成功");
      setConvertModalVisible(false);
      fetchData(pagination.current, selectedFolderId);
    } catch (error) {
      message.error("转换失败");
    } finally {
      setConverting(false);
    }
  };

  const openRecognizeModal = (file: FileRecord) => {
    setRecognizeTargetFile(file);
    setRecognizeModalVisible(true);
  };

  const handleRecognizeConfirm = async () => {
    if (!recognizeTargetFile) return;

    setRecognizing(true);
    setRecognizeProgress(null);
    setRecognizeModalVisible(false);

    try {
      const isLongFile =
        (recognizeTargetFile.children_count ?? 0) === 0 &&
        (recognizeTargetFile.duration ?? 0) > 600;
      const maxSplit = isLongFile ? recognizeMaxSplitDuration : undefined;
      const options = {
        generateLyrics: recognizeGenerateLyrics,
        generateSubtitle: recognizeGenerateSubtitle,
        generateText: recognizeGenerateText,
      };

      const result = await asrApi.recognizeFile(
        recognizeTargetFile.id,
        recognizeModel,
        maxSplit,
        options,
        recognizeTargetFile.file_type as "audio" | "video",
        (progress) => setRecognizeProgress(progress),
      );

      message.success(result.summary || "识别完成");
      if (result.warnings?.length) {
        message.warning(`部分分段失败：${result.warnings[0]}`);
      }

      setRecognizeTargetFile(null);
      fetchData(pagination.current, selectedFolderId);
    } catch (error) {
      message.error("识别失败: " + (error as Error).message);
    } finally {
      setRecognizing(false);
      setRecognizeProgress(null);
    }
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
  const handleCreateFolder = async (values: { name: string }) => {
    try {
      await fileApi.createFolder(values.name, createFolderParentId);
      message.success("创建成功");
      setCreateFolderModalVisible(false);
      folderForm.resetFields();
      fetchFolders();
    } catch (error) {
      message.error("创建失败");
    }
  };

  const handleEditFolder = async (values: { name: string }) => {
    if (!editingFolder) return;
    try {
      await fileApi.updateFolder(editingFolder.id, values.name);
      message.success("更新成功");
      setEditFolderModalVisible(false);
      setEditingFolder(null);
      editFolderForm.resetFields();
      fetchFolders();
    } catch (error) {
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

  const fetchParentCandidates = async (
    page: number = 1,
    search: string = parentCandidateSearch,
    mediaType: "audio" | "video" | "all" = parentCandidateType,
    folderId: string | null = parentCandidateFolderId,
    excludeIds: string[] = parentTargetIds,
  ) => {
    setParentCandidatesLoading(true);
    try {
      const response = await fileApi.getList(page, parentCandidatePagination.pageSize, folderId, {
        search: search.trim() || undefined,
        media_type: mediaType === "all" ? undefined : mediaType,
      });
      // 不能把自己设成自己的父文件
      setParentCandidates((response.items as FileRecord[]).filter((f) => !excludeIds.includes(f.id)));
      setParentCandidatePagination((prev) => ({ ...prev, current: page, total: response.total }));
    } catch (error) {
      message.error("加载文件列表失败");
    } finally {
      setParentCandidatesLoading(false);
    }
  };

  const openParentPicker = (targetIds: string[]) => {
    if (targetIds.length === 0) {
      message.warning("请先选择要设置的文件");
      return;
    }
    setParentTargetIds(targetIds);
    setSelectedParentFile(null);
    setParentCandidateSearch("");
    // 默认定位到文件管理当前所在的目录，父文件一般就在同一目录
    setParentCandidateFolderId(selectedFolderId);
    setParentPickerVisible(true);
    fetchParentCandidates(1, "", parentCandidateType, selectedFolderId, targetIds);
  };

  const handleConfirmParent = async () => {
    if (!selectedParentFile || parentTargetIds.length === 0) return;
    setSettingParent(true);
    try {
      let done = 0;
      const failures: string[] = [];
      for (const fileId of parentTargetIds) {
        try {
          await fileApi.setParent(fileId, selectedParentFile.id);
          done += 1;
        } catch (error) {
          failures.push((error as Error).message || fileId);
        }
      }
      if (done > 0) {
        message.success(`已将 ${done} 个文件设为「${selectedParentFile.original_filename}」的子文件`);
      }
      if (failures.length > 0) {
        message.error(`${failures.length} 个文件设置失败：${failures[0]}`);
      }
      setParentPickerVisible(false);
      setSelectedParentFile(null);
      setSelectedRowKeys([]);
      fetchData(pagination.current, selectedFolderId);
    } finally {
      setSettingParent(false);
    }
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
        editFolderForm.setFieldsValue({ name: folder.name });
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
  const buildPickerFolderTree = (folderList: Folder[]): any[] =>
    folderList.map((folder) => ({
      key: folder.id,
      title: (
        <span className="flex items-center gap-1">
          <FolderOutlined className="text-yellow-500" />
          {folder.name}
        </span>
      ),
      children: folder.children ? buildPickerFolderTree(folder.children) : [],
    }));

  const parentPickerTreeData = [
    {
      key: "root",
      title: (
        <span className="flex items-center gap-1">
          <FolderOpenOutlined className="text-yellow-500" />
          根目录
        </span>
      ),
      children: buildPickerFolderTree(folders),
    },
  ];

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

      <Modal
        title="上传文件"
        open={uploadModalVisible}
        onOk={handleUpload}
        onCancel={() => {
          setUploadModalVisible(false);
          setFileList([]);
          setUploadDescriptions({});
          setUploadError(null);
        }}
        confirmLoading={uploading}
        width={640}
      >
        <p className="text-gray-500 mb-2">
          将上传到：
          {selectedFolderId
            ? (findFolderInTree(folders, selectedFolderId)?.name ?? "当前目录")
            : "根目录"}
        </p>
        {uploadError && (
          <Alert
            message={uploadError}
            type="error"
            showIcon
            closable
            onClose={() => setUploadError(null)}
            className="mb-4"
          />
        )}

        <Dragger
          fileList={fileList}
          beforeUpload={() => false}
          onChange={(info) => {
            const nextList = info.fileList;
            setFileList(nextList);
            setUploadDescriptions((prev) => {
              const next = { ...prev };
              const keys = new Set(nextList.map((f) => f.uid ?? f.name));
              Object.keys(next).forEach((k) => {
                if (!keys.has(k)) delete next[k];
              });
              nextList.forEach((f) => {
                const key = f.uid ?? f.name;
                if (!(key in next)) next[key] = "";
              });
              return next;
            });
            setUploadError(null);
          }}
          maxCount={50}
          multiple
        >
          <p className="ant-upload-drag-icon">
            <UploadOutlined />
          </p>
          <p className="ant-upload-text">点击或拖拽文件到此区域，可多选</p>
          <p className="ant-upload-hint">支持音频、视频、字幕等多种文件上传，每个文件可单独填写描述</p>
        </Dragger>

        {fileList.length > 0 && (
          <div className="mt-4 mb-2">
            <Text type="secondary" className="block mb-2">
              为每个文件填写描述（选填）
            </Text>
            <div className="space-y-3 max-h-64 overflow-y-auto pr-2">
              {fileList.map((file) => (
                <div key={file.uid ?? file.name} className="flex flex-col gap-1">
                  <Text className="text-xs text-gray-600 truncate" title={file.name}>
                    {file.name}
                  </Text>
                  <Input.TextArea
                    value={uploadDescriptions[file.uid ?? file.name] ?? ""}
                    onChange={(e) =>
                      setUploadDescriptions((prev) => ({
                        ...prev,
                        [file.uid ?? file.name]: e.target.value,
                      }))
                    }
                    placeholder="选填，便于日后查找"
                    rows={2}
                    maxLength={2000}
                    showCount
                    className="text-sm"
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>

      <Modal
        title="拆分音频"
        open={splitModalVisible}
        onOk={handleSplit}
        onCancel={() => setSplitModalVisible(false)}
        confirmLoading={splitting}
        okText="确定拆分"
        cancelText="取消"
      >
        {splitExistingChildren > 0 && (
          <div className="mb-4 p-3 bg-orange-50 border border-orange-200 rounded">
            <Text type="warning" strong>
              该文件已有 {splitExistingChildren} 个拆分子文件
            </Text>
            <br />
            <Text type="secondary">
              重新拆分将删除现有的子文件及其识别记录，是否继续？
            </Text>
          </div>
        )}
        <p className="mb-4">将音频按静音拆分为多个片段</p>
        <p className="mb-2">最大分段时长: {splitDuration} 秒</p>
        <Slider
          min={30}
          max={180}
          step={30}
          value={splitDuration}
          onChange={setSplitDuration}
        />
        <p className="mb-2 mt-4">停顿对齐回搜: {splitSnapSearchSec} 秒</p>
        <Slider
          min={0}
          max={15}
          step={0.5}
          value={splitSnapSearchSec}
          onChange={setSplitSnapSearchSec}
        />
        <Text type="secondary" className="text-xs block mt-1">
          单段达到上限时，在截止点前回搜该时长内的最低音量点，减轻切在句中；0 为不避让
        </Text>
      </Modal>

      <Modal
        title="格式转换"
        open={convertModalVisible}
        onOk={handleConvert}
        onCancel={() => setConvertModalVisible(false)}
        confirmLoading={converting}
        okText="确定转换"
        cancelText="取消"
      >
        <p className="mb-4">转换音频格式</p>
        <Select
          value={targetFormat}
          onChange={setTargetFormat}
          className="w-full"
          options={Object.entries(AUDIO_FORMATS).map(([key, value]) => ({
            value: key,
            label: value.description,
          }))}
        />
      </Modal>

      <Modal
        title="语音识别"
        open={recognizeModalVisible}
        onCancel={() => {
          setRecognizeModalVisible(false);
          setRecognizeTargetFile(null);
        }}
        onOk={handleRecognizeConfirm}
        confirmLoading={recognizing}
        okText="开始识别"
        cancelText="取消"
        destroyOnClose
      >
        <div className="space-y-4">
          <div>
            <label className="block mb-2 font-medium">选择模型</label>
            <Select
              value={recognizeModel}
              onChange={setRecognizeModel}
              options={MODEL_OPTIONS}
              className="w-full max-w-xs"
            />
          </div>

          <div>
            <label className="block mb-2 font-medium">生成选项</label>
            <div className="flex flex-wrap gap-4">
              <Radio.Group
                value={recognizeGenerateLyrics}
                onChange={(e) => setRecognizeGenerateLyrics(e.target.value)}
              >
                <Radio.Button value={true}>生成歌词文件 (.lrc)</Radio.Button>
                <Radio.Button value={false}>不生成歌词</Radio.Button>
              </Radio.Group>
              <Radio.Group
                value={recognizeGenerateSubtitle}
                onChange={(e) => setRecognizeGenerateSubtitle(e.target.value)}
              >
                <Radio.Button value={true}>生成字幕文件 (.srt)</Radio.Button>
                <Radio.Button value={false}>不生成字幕</Radio.Button>
              </Radio.Group>
              <Radio.Group
                value={recognizeGenerateText}
                onChange={(e) => setRecognizeGenerateText(e.target.value)}
              >
                <Radio.Button value={true}>生成纯文本文件 (.txt)</Radio.Button>
                <Radio.Button value={false}>不生成文本</Radio.Button>
              </Radio.Group>
            </div>
          </div>

          {recognizeTargetFile &&
            (recognizeTargetFile.children_count ?? 0) === 0 &&
            (recognizeTargetFile.duration ?? 0) > 600 && (
              <div>
                <label className="block mb-2 font-medium">
                  最大分段时长（秒）
                </label>
                <div className="flex items-center gap-4">
                  <Slider
                    min={30}
                    max={180}
                    step={30}
                    value={recognizeMaxSplitDuration}
                    onChange={setRecognizeMaxSplitDuration}
                    className="flex-1"
                  />
                  <Text>{recognizeMaxSplitDuration} 秒</Text>
                </div>
                <Text type="secondary" className="text-xs">
                  长音频将按静音自动拆分，此值为单段最大时长
                </Text>
              </div>
            )}
        </div>
      </Modal>

      <Modal
        title="剪切音频"
        open={trimModalVisible}
        onOk={handleTrim}
        onCancel={() => setTrimModalVisible(false)}
        confirmLoading={trimming}
        okText="确定剪切"
        cancelText="取消"
        width={800}
      >
        {trimTargetFile && (
          <div className="space-y-4">
            <div className="text-gray-600">
              <Text strong>文件: </Text>
              <Text>{trimTargetFile.original_filename}</Text>
              <Text className="ml-4" type="secondary">
                总时长: {formatDuration(trimTargetFile.duration)}
              </Text>
            </div>

            <Divider>音频预览</Divider>
            <audio
              ref={audioRef}
              controls
              src={fileApi.getStreamUrl(trimTargetFile.id)}
              className="w-full"
            />

            <Divider>选择片段</Divider>
            <div className="space-y-4">
              {audioBuffer ? (
                <Waveform
                  audioBuffer={audioBuffer}
                  currentTime={0}
                  duration={trimTargetFile.duration || 0}
                  selectionStart={trimStartTime}
                  selectionEnd={trimEndTime}
                  onSelectionChange={handleSelectionChange}
                  mode="select"
                />
              ) : (
                <div className="h-40 flex items-center justify-center border border-gray-300 rounded">
                  <Spin tip="加载波形中..." />
                </div>
              )}

              <div className="border-t pt-4">
                <div className="text-xs text-gray-500 mb-2 font-medium">
                  选择片段时间调整
                </div>
                <Row gutter={16} align="middle">
                  <Col span={8}>
                    <div className="text-xs text-gray-500 mb-1">开始时间</div>
                    <InputNumber
                      value={trimStartTime}
                      onChange={handleStartTimeChange}
                      min={0}
                      max={trimEndTime}
                      step={0.1}
                      precision={1}
                      className="w-full"
                      formatter={formatToMMSS}
                      parser={parseMMSS}
                    />
                  </Col>
                  <Col span={8} className="text-center">
                    <div className="text-xs text-gray-500 mb-1">选择时长</div>
                    <div className="text-sm font-medium text-blue-600">
                      {formatTime(trimEndTime - trimStartTime)}
                    </div>
                  </Col>
                  <Col span={8}>
                    <div className="text-xs text-gray-500 mb-1">结束时间</div>
                    <InputNumber
                      value={trimEndTime}
                      onChange={handleEndTimeChange}
                      min={trimStartTime}
                      max={trimTargetFile.duration || 0}
                      step={0.1}
                      precision={1}
                      className="w-full"
                      formatter={formatToMMSS}
                      parser={parseMMSS}
                    />
                  </Col>
                </Row>
              </div>
            </div>

            <div className="p-3 bg-blue-50 rounded">
              <Text type="secondary">
                剪切将生成新的原始文件，原文件保持不变
              </Text>
            </div>
          </div>
        )}
      </Modal>

      {/* Create Folder Modal */}
      <Modal
        title="新建文件夹"
        open={createFolderModalVisible}
        onOk={() => folderForm.submit()}
        onCancel={() => {
          setCreateFolderModalVisible(false);
          folderForm.resetFields();
        }}
      >
        <Form form={folderForm} onFinish={handleCreateFolder} layout="vertical">
          <Form.Item
            name="name"
            label="文件夹名称"
            rules={[{ required: true, message: "请输入文件夹名称" }]}
          >
            <Input placeholder="请输入文件夹名称" />
          </Form.Item>
        </Form>
      </Modal>

      {/* Edit Folder Modal */}
      <Modal
        title="重命名文件夹"
        open={editFolderModalVisible}
        onOk={() => editFolderForm.submit()}
        onCancel={() => {
          setEditFolderModalVisible(false);
          setEditingFolder(null);
          editFolderForm.resetFields();
        }}
      >
        <Form
          form={editFolderForm}
          onFinish={handleEditFolder}
          layout="vertical"
        >
          <Form.Item
            name="name"
            label="文件夹名称"
            rules={[{ required: true, message: "请输入文件夹名称" }]}
          >
            <Input placeholder="请输入文件夹名称" />
          </Form.Item>
        </Form>
      </Modal>

      {/* Set Parent (设为子文件) Modal */}
      <Modal
        title={
          parentTargetIds.length > 1
            ? `把 ${parentTargetIds.length} 个文件设为子文件`
            : "设为子文件"
        }
        open={parentPickerVisible}
        onCancel={() => {
          setParentPickerVisible(false);
          setSelectedParentFile(null);
        }}
        onOk={handleConfirmParent}
        okText="确定"
        cancelText="取消"
        confirmLoading={settingParent}
        okButtonProps={{ disabled: !selectedParentFile }}
        width={1000}
      >
        <div className="flex gap-3" style={{ minHeight: 380 }}>
          <div
            className="border border-gray-200 rounded flex-shrink-0"
            style={{ width: 200, maxHeight: 420, overflow: "auto" }}
          >
            <Tree
              treeData={parentPickerTreeData}
              selectedKeys={[parentCandidateFolderId || "root"]}
              defaultExpandAll
              onSelect={(keys) => {
                const key = keys[0];
                // 重复点击已选中的节点时 keys 为空，保持当前目录不变
                if (!key) return;
                const folderId = key === "root" ? null : (key as string);
                setParentCandidateFolderId(folderId);
                fetchParentCandidates(1, parentCandidateSearch, parentCandidateType, folderId);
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
                value={parentCandidateSearch}
                onChange={(e) => setParentCandidateSearch(e.target.value)}
                onSearch={(value) => fetchParentCandidates(1, value)}
              />
              <Radio.Group
                size="small"
                value={parentCandidateType}
                onChange={(e) => {
                  setParentCandidateType(e.target.value);
                  fetchParentCandidates(1, parentCandidateSearch, e.target.value);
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
              loading={parentCandidatesLoading}
              dataSource={parentCandidates}
              rowSelection={{
                type: "radio",
                selectedRowKeys: selectedParentFile ? [selectedParentFile.id] : [],
                onChange: (_, rows) => setSelectedParentFile((rows[0] as FileRecord) || null),
              }}
              pagination={{
                current: parentCandidatePagination.current,
                pageSize: parentCandidatePagination.pageSize,
                total: parentCandidatePagination.total,
                showSizeChanger: false,
                size: "small",
                onChange: (page) => fetchParentCandidates(page),
              }}
              columns={[
                { title: "文件名", dataIndex: "original_filename", ellipsis: true },
                {
                  title: "类型",
                  dataIndex: "file_type",
                  width: 70,
                },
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

      {/* Move File Modal */}
      <Modal
        title="移动到文件夹"
        open={moveFileModalVisible}
        onCancel={() => {
          setMoveFileModalVisible(false);
          setMoveTargetFileId(null);
        }}
        footer={null}
      >
        <Tree
          treeData={moveFileTreeData}
          onSelect={(keys) => {
            const key = keys[0];
            if (key) {
              handleMoveFile(key === "null" ? null : (key as string));
            }
          }}
          defaultExpandAll
        />
      </Modal>

      {/* Move Folder Modal */}
      <Modal
        title="移动文件夹到"
        open={moveFolderModalVisible}
        onCancel={() => {
          setMoveFolderModalVisible(false);
          setMoveTargetFolderId(null);
        }}
        footer={null}
      >
        <Tree
          treeData={moveFolderTreeData}
          onSelect={(keys) => {
            const key = keys[0];
            if (key) {
              handleMoveFolder(key === "null" ? null : (key as string));
            }
          }}
          defaultExpandAll
        />
      </Modal>

      {/* Batch Move Modal */}
      <Modal
        title={`批量移动 ${selectedRowKeys.length} 个文件到文件夹`}
        open={batchMoveModalVisible}
        onCancel={() => setBatchMoveModalVisible(false)}
        footer={null}
      >
        <Tree
          treeData={moveFileTreeData}
          onSelect={(keys) => {
            const key = keys[0];
            if (key) {
              handleBatchMove(key === "null" ? null : (key as string));
              setBatchMoveModalVisible(false);
            }
          }}
          defaultExpandAll
        />
      </Modal>
    </div>
  );
}
