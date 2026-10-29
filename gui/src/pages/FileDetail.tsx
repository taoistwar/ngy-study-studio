import { useState, useEffect, useRef, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  Card,
  Button,
  Typography,
  message,
  Space,
  Tag,
  Popconfirm,
  Divider,
  Descriptions,
  Empty,
  Table,
  Spin,
  Modal,
  Dropdown,
  Slider,
  Select,
  InputNumber,
  Row,
  Col,
  Tabs,
  Radio,
  Tree,
  Input,
} from "antd";
import type { MenuProps } from "antd";
import {
  DeleteOutlined,
  HistoryOutlined,
  DownloadOutlined,
  ArrowLeftOutlined,
  AudioOutlined,
  ScissorOutlined,
  SwapOutlined,
  MoreOutlined,
  EyeOutlined,
  DragOutlined,
  TranslationOutlined,
  CustomerServiceOutlined,
  SoundOutlined,
  FolderOutlined,
  EditOutlined,
} from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { fileApi, historyApi, asrApi, type ASRTaskProgress, type Folder } from "@/services/api";
import type { FileRecord, ASRHistory } from "@/types";
import Waveform from "@/components/Waveform";
import ReplaceAudioModal from "@/components/files/ReplaceAudioModal";
import { formatTime } from "@/utils/audio";

const { Text } = Typography;

const MODEL_OPTIONS = [{ value: "Qwen3-ASR-1.7B", label: "Qwen3-ASR-1.7B (推荐)" }];

const DEFAULT_LEFT_PANEL_PERCENT = 66.67;
const MIN_LEFT_PANEL_PERCENT = 30;
const MAX_LEFT_PANEL_PERCENT = 78;

const AUDIO_FORMATS = {
  MP3: { description: "MP3 - 通用格式，体积小" },
  WAV: { description: "WAV - 无损，体积大" },
  FLAC: { description: "FLAC - 无损压缩" },
  OGG: { description: "OGG - 开源格式" },
};

export default function FileDetail() {
  const { fileId } = useParams<{ fileId: string }>();
  const navigate = useNavigate();

  const [file, setFile] = useState<FileRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [children, setChildren] = useState<FileRecord[]>([]);
  const [relatedFiles, setRelatedFiles] = useState<FileRecord[]>([]);
  const [activeTab, setActiveTab] = useState<"child" | "related">("child");
  const [mainHistory, setMainHistory] = useState<ASRHistory[]>([]);
  const [selectedHistory, setSelectedHistory] = useState<ASRHistory | null>(null);
  const [childPagination, setChildPagination] = useState({ current: 1, pageSize: 20, total: 0 });
  const [recognizing, setRecognizing] = useState(false);
  const [recognizeProgress, setRecognizeProgress] = useState<ASRTaskProgress | null>(null);
  const [splitModalVisible, setSplitModalVisible] = useState(false);
  const [convertModalVisible, setConvertModalVisible] = useState(false);
  const [trimModalVisible, setTrimModalVisible] = useState(false);
  const [replaceAudioModalVisible, setReplaceAudioModalVisible] = useState(false);
  const [splitDuration, setSplitDuration] = useState(300);
  const [splitSnapSearchSec, setSplitSnapSearchSec] = useState(2.5);
  const [targetFormat, setTargetFormat] = useState("MP3");
  const [splitting, setSplitting] = useState(false);
  const [converting, setConverting] = useState(false);
  const [trimming, setTrimming] = useState(false);
  const [trimStartTime, setTrimStartTime] = useState(0);
  const [trimEndTime, setTrimEndTime] = useState(0);
  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const [splitExistingChildren, setSplitExistingChildren] = useState<number>(0);
  const mediaElementRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);

  const [recognizeModalVisible, setRecognizeModalVisible] = useState(false);
  const [recognizeTargetFileId, setRecognizeTargetFileId] = useState<string | null>(null);
  const [recognizeTargetFileType, setRecognizeTargetFileType] = useState<"audio" | "video" | undefined>(undefined);
  const [recognizeIsMainLongFile, setRecognizeIsMainLongFile] = useState(false);
  const [recognizeModel, setRecognizeModel] = useState("Qwen3-ASR-1.7B");
  const [recognizeGenerateLyrics, setRecognizeGenerateLyrics] = useState(true);
  const [recognizeGenerateSubtitle, setRecognizeGenerateSubtitle] = useState(true);
  const [recognizeGenerateText, setRecognizeGenerateText] = useState(true);
  const [recognizeMaxSplitDuration, setRecognizeMaxSplitDuration] = useState(300);
  const [subtitleLyricsLines, setSubtitleLyricsLines] = useState<{ time: number; text: string }[] | null>(null);
  const [moveFileModalVisible, setMoveFileModalVisible] = useState(false);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [descriptionModalVisible, setDescriptionModalVisible] = useState(false);
  const [descriptionDraft, setDescriptionDraft] = useState("");
  const [descriptionSaving, setDescriptionSaving] = useState(false);
  const [leftPanelPercent, setLeftPanelPercent] = useState(DEFAULT_LEFT_PANEL_PERCENT);
  const [resizingPanels, setResizingPanels] = useState(false);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const leftPanelRef = useRef<HTMLDivElement | null>(null);
  const resizeStartRef = useRef({ pointerX: 0, leftWidth: 0 });

  useEffect(() => {
    if (fileId) {
      loadFileDetail();
    }
  }, [fileId]);

  useEffect(() => {
    audioContextRef.current = new AudioContext();
    return () => {
      if (audioContextRef.current) {
        audioContextRef.current.close();
      }
    };
  }, []);

  const handleSplitterPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const leftPanel = leftPanelRef.current;
    if (!leftPanel) return;
    e.preventDefault();
    resizeStartRef.current = {
      pointerX: e.clientX,
      leftWidth: leftPanel.getBoundingClientRect().width,
    };
    setResizingPanels(true);
  };

  useEffect(() => {
    if (!resizingPanels) return;

    const handlePointerMove = (e: PointerEvent) => {
      const container = splitContainerRef.current;
      if (!container) return;
      const containerWidth = container.getBoundingClientRect().width;
      if (!containerWidth) return;

      const { pointerX, leftWidth } = resizeStartRef.current;
      const nextWidth = leftWidth + (e.clientX - pointerX);
      const nextPercent = (nextWidth / containerWidth) * 100;
      setLeftPanelPercent(
        Math.min(MAX_LEFT_PANEL_PERCENT, Math.max(MIN_LEFT_PANEL_PERCENT, nextPercent))
      );
    };

    const stopResizing = () => setResizingPanels(false);

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", stopResizing);
    window.addEventListener("pointercancel", stopResizing);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", stopResizing);
      window.removeEventListener("pointercancel", stopResizing);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [resizingPanels]);

  const loadFileDetail = async () => {
    if (!fileId) return;

    setLoading(true);
    try {
      const fileData = await fileApi.get(fileId);
      setFile(fileData);

      const childFiles = await fileApi.getChildren(fileId, "child");
      setChildren(childFiles);

      const related = await fileApi.getChildren(fileId, "related");
      setRelatedFiles(related);

      // 歌词/字幕这类文件没有子文件，默认直接展示相关文件（原音频 + 另一份文本）
      if (childFiles.length === 0 && related.length > 0) {
        setActiveTab("related");
      }

      setChildPagination({ current: 1, pageSize: 20, total: childFiles.length });

      if (fileData.file_type === "lyrics" || fileData.file_type === "subtitles") {
        try {
          const contentRes = await fileApi.getContent(fileId);
          setSubtitleLyricsLines(contentRes.lines ?? []);
        } catch {
          setSubtitleLyricsLines([]);
        }
      } else {
        setSubtitleLyricsLines(null);
      }

      // 只有当前文件是音频或视频时才有识别记录
      const isMedia = fileData.file_type === "audio" || fileData.file_type === "video"
        || fileData.mime_type?.startsWith("audio/") || fileData.mime_type?.startsWith("video/");
      if (isMedia) {
        const history = await historyApi.getByFile(fileId);
        setMainHistory(history);
      } else {
        setMainHistory([]);
      }
    } catch (error) {
      message.error("加载文件详情失败");
      navigate("/files");
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (targetFileId: string) => {
    try {
      await fileApi.delete(targetFileId);
      message.success("删除成功");

      if (targetFileId === fileId) {
        navigate("/files");
      } else {
        loadFileDetail();
      }
    } catch (error) {
      message.error("删除失败");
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

  const openRecognizeModal = (record: FileRecord, isMainFile: boolean) => {
    setRecognizeTargetFileId(record.id);
    setRecognizeTargetFileType(record.file_type as "audio" | "video" | undefined);
    // 只看音频类子文件：识别生成的 srt/lrc 不算「已经拆过」
    const hasAudioChildren = children.some(isPlayableMediaFile);
    setRecognizeIsMainLongFile(
      isMainFile && !hasAudioChildren && (record.duration ?? 0) > 180
    );
    setRecognizeModalVisible(true);
  };

  const handleRecognizeConfirm = async () => {
    if (!recognizeTargetFileId) return;

    setRecognizing(true);
    setRecognizeProgress(null);
    setRecognizeModalVisible(false);

    try {
      const maxSplit = recognizeIsMainLongFile ? recognizeMaxSplitDuration : undefined;
      const options = {
        generateLyrics: recognizeGenerateLyrics,
        generateSubtitle: recognizeGenerateSubtitle,
        generateText: recognizeGenerateText,
      };

      const result = await asrApi.recognizeFile(
        recognizeTargetFileId,
        recognizeModel,
        maxSplit,
        options,
        recognizeTargetFileType,
        (progress) => setRecognizeProgress(progress)
      );

      const parts = [result.summary || "识别完成"];
      if (result.is_split && result.child_count) {
        parts.push(`已自动拆分为 ${result.child_count} 段`);
      }
      if (result.skipped_count) {
        parts.push(`跳过 ${result.skipped_count} 段已有结果`);
      }
      message.success(parts.join("；"));
      if (result.warnings?.length) {
        message.warning(`部分分段失败：${result.warnings[0]}`);
      }

      setRecognizeTargetFileId(null);
      setRecognizeTargetFileType(undefined);
      loadFileDetail();
    } catch (error) {
      message.error("识别失败: " + (error as Error).message);
    } finally {
      setRecognizing(false);
      setRecognizeProgress(null);
    }
  };

  const openTrimModal = async (targetFileId: string, record: FileRecord) => {
    setTrimStartTime(0);
    setTrimEndTime(record.duration || 0);
    setTrimModalVisible(true);
    setAudioBuffer(null);

    // Only load audio buffer for audio files (not video)
    if (!isVideoFile(record.mime_type, record.file_type)) {
      try {
        const url = fileApi.getStreamUrl(targetFileId);
        const response = await fetch(url);
        const arrayBuffer = await response.arrayBuffer();

        if (audioContextRef.current) {
          const buffer = await audioContextRef.current.decodeAudioData(arrayBuffer);
          setAudioBuffer(buffer);
        }
      } catch (error) {
        console.error("Failed to load audio for waveform:", error);
      }
    }
  };

  const handleTrim = async () => {
    if (!file || !fileId) return;

    if (trimStartTime >= trimEndTime) {
      message.error("开始时间必须小于结束时间");
      return;
    }

    setTrimming(true);
    try {
      const result = await fileApi.trim(fileId, trimStartTime, trimEndTime);
      message.success(result.message || "剪切成功");
      setTrimModalVisible(false);
      if (mediaElementRef.current) {
        mediaElementRef.current.pause();
        mediaElementRef.current.currentTime = 0;
      }
      loadFileDetail();
    } catch (error) {
      message.error("剪切失败");
    } finally {
      setTrimming(false);
    }
  };

  const handleSelectionChange = (start: number, end: number) => {
    setTrimStartTime(start);
    setTrimEndTime(end);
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

  const handleStartTimeChange = (value: number | null) => {
    if (value === null || !file) return;
    const newStart = Math.max(0, Math.min(value, trimEndTime - 0.1));
    setTrimStartTime(newStart);
  };

  const handleEndTimeChange = (value: number | null) => {
    if (value === null || !file) return;
    const newEnd = Math.min(file.duration || 0, Math.max(value, trimStartTime + 0.1));
    setTrimEndTime(newEnd);
  };

  const openSplitModal = async () => {
    if (!fileId) return;
    try {
      const childFiles = await fileApi.getChildren(fileId);
      setSplitExistingChildren(childFiles.length);
    } catch {
      setSplitExistingChildren(0);
    }
    setSplitModalVisible(true);
  };

  const handleSplit = async () => {
    if (!fileId) return;

    setSplitting(true);
    try {
      const result = await fileApi.split(fileId, splitDuration, splitSnapSearchSec);
      message.success(result.message || "拆分成功");
      setSplitModalVisible(false);
      setSplitExistingChildren(0);
      loadFileDetail();
    } catch (error) {
      message.error("拆分失败");
    } finally {
      setSplitting(false);
    }
  };

  const openConvertModal = () => {
    setConvertModalVisible(true);
  };

  const openMoveModal = async () => {
    setMoveFileModalVisible(true);
    try {
      const res = await fileApi.getFolderTree();
      setFolders(res.folders ?? []);
    } catch {
      message.error("获取文件夹列表失败");
    }
  };

  const handleMoveFile = async (targetFolderId: string | null) => {
    if (!fileId) return;
    try {
      await fileApi.moveFile(fileId, targetFolderId);
      message.success("移动成功");
      setMoveFileModalVisible(false);
      loadFileDetail();
    } catch {
      message.error("移动失败");
    }
  };

  const handleSaveDescription = async () => {
    if (!fileId) return;
    setDescriptionSaving(true);
    try {
      const updated = await fileApi.update(fileId, { description: descriptionDraft.trim() || null });
      setFile(updated);
      message.success("描述已保存");
      setDescriptionModalVisible(false);
    } catch {
      message.error("保存描述失败");
    } finally {
      setDescriptionSaving(false);
    }
  };

  const handleConvert = async () => {
    if (!fileId) return;

    setConverting(true);
    try {
      const result = await fileApi.convert(fileId, targetFormat);
      message.success(result.message || "转换成功");
      setConvertModalVisible(false);
      loadFileDetail();
    } catch (error) {
      message.error("转换失败");
    } finally {
      setConverting(false);
    }
  };

  const handleChildFileClick = (record: FileRecord) => {
    // 只有拆分片段（category=child）用子文件详情页；原文件、歌词、字幕都用文件详情页，
    // 这样在相关文件里点回原音频时能看到它的子文件/相关文件两个列表
    if (record.file_category === "child") {
      navigate(`/files/child/${record.id}`);
      return;
    }
    navigate(`/files/${record.id}`);
  };

  const isVideoFile = (mimeType: string | undefined, fileType: string | undefined): boolean => {
    if (mimeType && mimeType.startsWith("video/")) return true;
    if (fileType === "video") return true;
    return false;
  };

  /** 是否为可播放的音频/视频文件（排除歌词、字幕等文本类文件） */
  const isPlayableMediaFile = (record: FileRecord): boolean => {
    if (record.file_type === "audio" || record.file_type === "video") return true;
    if (record.mime_type?.startsWith("audio/") || record.mime_type?.startsWith("video/")) return true;
    return false;
  };

  /** 是否为字幕或歌词文件 */
  const isSubtitleOrLyricsFile = (record: FileRecord): boolean =>
    record.file_type === "lyrics" || record.file_type === "subtitles";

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

  const childColumns: ColumnsType<FileRecord> = [
    {
      title: "文件名",
      dataIndex: "original_filename",
      key: "original_filename",
      ellipsis: true,
    },
    {
      title: "时长",
      dataIndex: "duration",
      key: "duration",
      width: 80,
      render: formatDuration,
    },
    {
      title: "大小",
      dataIndex: "file_size",
      key: "file_size",
      width: 100,
      render: formatSize,
    },
    {
      title: "音质",
      dataIndex: "is_lossless",
      key: "is_lossless",
      width: 80,
      render: (v: boolean | null) =>
        v === true ? <Tag color="green">无损</Tag> : v === false ? <Tag color="blue">有损</Tag> : <Tag>未知</Tag>,
    },
    {
      // 同名文件（比如重复识别生成的 .lrc/.srt）靠创建时间区分
      title: "创建时间",
      dataIndex: "created_at",
      key: "created_at",
      width: 180,
      render: (text: string) => (text ? new Date(text).toLocaleString() : "-"),
    },
    {
      title: "操作",
      key: "action",
      width: 150,
      render: (_, record) => {
        const mediaRowItems: NonNullable<MenuProps["items"]> = [];
        if (isPlayableMediaFile(record)) {
          mediaRowItems.push(
            {
              key: "recognize",
              label: "识别",
              icon: <AudioOutlined />,
              onClick: (e) => {
                e.domEvent.stopPropagation();
                openRecognizeModal(record, false);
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
          );
        }

        // 拆分/转换作用在当前打开的文件上，当前文件不是音视频时不给入口
        const pageMediaItems: NonNullable<MenuProps["items"]> =
          file && isPlayableMediaFile(file)
            ? [
                {
                  key: "split",
                  label: "拆分",
                  icon: <SwapOutlined />,
                  onClick: async (e) => {
                    e.domEvent.stopPropagation();
                    openSplitModal();
                  },
                },
                {
                  key: "convert",
                  label: "转换",
                  icon: <SwapOutlined />,
                  onClick: (e) => {
                    e.domEvent.stopPropagation();
                    openConvertModal();
                  },
                },
              ]
            : [];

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
          ...mediaRowItems,
          ...pageMediaItems,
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
            icon: <DeleteOutlined />,
            danger: true,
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
                handleChildFileClick(record);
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

  const historyColumns: ColumnsType<ASRHistory> = [
    {
      title: "时间",
      dataIndex: "created_at",
      key: "created_at",
      width: 180,
      render: (text: string) => new Date(text).toLocaleString(),
    },
    {
      title: "模型",
      dataIndex: "model_name",
      key: "model_name",
      width: 150,
    },
    {
      title: "语言",
      dataIndex: "language",
      key: "language",
      width: 100,
      render: (text: string) => text || "自动检测",
    },
    {
      title: "预览",
      key: "preview",
      width: 90,
      render: (_, record) => (
        <Button
          type="link"
          size="small"
          icon={<EyeOutlined />}
          className="px-0"
          onClick={(e) => {
            e.stopPropagation();
            setSelectedHistory(record);
          }}
        >
          预览
        </Button>
      ),
    },
  ];

  if (loading) {
    return (
      <div className="flex justify-center items-center h-64">
        <Spin size="large" />
      </div>
    );
  }

  if (!file || !fileId) {
    return <Empty description="文件不存在" />;
  }

  const recognizeTip = recognizeProgress
    ? `${recognizeProgress.message}${
        recognizeProgress.total > 1 ? `（${recognizeProgress.done}/${recognizeProgress.total} 段）` : ""
      }，已用 ${Math.round(recognizeProgress.elapsed)} 秒`
    : "正在识别中…（首次识别要加载模型，约 1 分钟；长音频会更久）";

  return (
    <Spin spinning={recognizing} tip={recognizeTip}>
      <div>
        <div className="mb-4 flex justify-between items-center">
          <Button icon={<ArrowLeftOutlined />} onClick={() => navigate("/files")}>
            返回文件列表
          </Button>
          <Space>
            {isPlayableMediaFile(file) && (
              <Button icon={<AudioOutlined />} onClick={() => file && openRecognizeModal(file, true)}>
                识别
              </Button>
            )}
            <Button icon={<ScissorOutlined />} onClick={() => file && openTrimModal(fileId, file)}>
              剪切
            </Button>
            <Button icon={<SwapOutlined />} onClick={openSplitModal}>
              拆分
            </Button>
            <Button icon={<SwapOutlined />} onClick={openConvertModal}>
              转换
            </Button>
            {isVideoFile(file.mime_type, file.file_type) && (
              <Button icon={<SoundOutlined />} onClick={() => setReplaceAudioModalVisible(true)}>
                替换音频
              </Button>
            )}
            <Button icon={<DragOutlined />} onClick={openMoveModal}>
              移动到
            </Button>
            {isSubtitleOrLyricsFile(file) && (
              <>
                <Button
                  icon={<TranslationOutlined />}
                  onClick={() => navigate(`/files/translate/${fileId}`)}
                >
                  翻译
                </Button>
                <Button
                  icon={<CustomerServiceOutlined />}
                  onClick={() => navigate(`/files/dub/${fileId}`)}
                >
                  配音
                </Button>
              </>
            )}
            <Button icon={<DownloadOutlined />} onClick={() => handleDownload(file)}>
              下载
            </Button>
            <Popconfirm
              title="确定删除此文件?"
              onConfirm={() => handleDelete(fileId)}
              okText="确定"
              cancelText="取消"
            >
              <Button danger icon={<DeleteOutlined />}>
                删除
              </Button>
            </Popconfirm>
          </Space>
        </div>

      <div ref={splitContainerRef} className="flex flex-col lg:flex-row gap-4">
        <div
          ref={leftPanelRef}
          className="w-full min-w-0 space-y-4 lg:flex-none lg:w-[var(--left-panel-width)]"
          style={{ "--left-panel-width": `${leftPanelPercent}%` } as CSSProperties}
        >
          <Card title="原始文件信息">
            <Descriptions column={2} size="small">
              <Descriptions.Item label="文件名">{file.original_filename}</Descriptions.Item>
              <Descriptions.Item label="文件类型">{file.file_type || "N/A"}</Descriptions.Item>
              <Descriptions.Item label="MIME类型">{file.mime_type || "N/A"}</Descriptions.Item>
              <Descriptions.Item label="时长">{formatDuration(file.duration)}</Descriptions.Item>
              <Descriptions.Item label="大小">{formatSize(file.file_size)}</Descriptions.Item>
              <Descriptions.Item label="文件分类">{file.file_category || "N/A"}</Descriptions.Item>
              <Descriptions.Item label="内容哈希">{file.content_hash || "N/A"}</Descriptions.Item>
              <Descriptions.Item label="创建时间">
                {new Date(file.created_at).toLocaleString()}
              </Descriptions.Item>
              <Descriptions.Item label="描述" span={2}>
                <Space align="start">
                  <span className="text-gray-700 whitespace-pre-wrap">
                    {file.description?.trim() || "—"}
                  </span>
                  <Button
                    type="link"
                    size="small"
                    icon={<EditOutlined />}
                    onClick={() => {
                      setDescriptionDraft(file.description ?? "");
                      setDescriptionModalVisible(true);
                    }}
                  >
                    编辑
                  </Button>
                </Space>
              </Descriptions.Item>
            </Descriptions>

            {isVideoFile(file.mime_type, file.file_type) && (
              <>
                <Divider>视频信息</Divider>
                <Descriptions column={2} size="small">
                  <Descriptions.Item label="分辨率">
                    {file.video_width && file.video_height
                      ? `${file.video_width} × ${file.video_height}`
                      : "N/A"}
                  </Descriptions.Item>
                  <Descriptions.Item label="编码格式">{file.video_codec || "N/A"}</Descriptions.Item>
                  <Descriptions.Item label="帧速率">
                    {file.frame_rate ? `${file.frame_rate} fps` : "N/A"}
                  </Descriptions.Item>
                  <Descriptions.Item label="比特率">{file.video_bitrate || "N/A"}</Descriptions.Item>
                </Descriptions>

                <Divider>音频信息</Divider>
                <Descriptions column={2} size="small">
                  <Descriptions.Item label="编码格式">{file.audio_codec || "N/A"}</Descriptions.Item>
                  <Descriptions.Item label="码率">{file.audio_bitrate || "N/A"}</Descriptions.Item>
                  <Descriptions.Item label="声道数">{file.channels || "N/A"}</Descriptions.Item>
                  <Descriptions.Item label="采样率">
                    {file.sample_rate ? `${file.sample_rate} Hz` : "N/A"}
                  </Descriptions.Item>
                </Descriptions>
              </>
            )}

            {!isVideoFile(file.mime_type, file.file_type) &&
              (file.file_type === "audio" || file.mime_type?.startsWith("audio/")) && (
              <>
                <Divider>音频信息</Divider>
                <Descriptions column={2} size="small">
                  <Descriptions.Item label="采样率">
                    {file.sample_rate ? `${file.sample_rate} Hz` : "N/A"}
                  </Descriptions.Item>
                  <Descriptions.Item label="声道数">{file.channels || "N/A"}</Descriptions.Item>
                  <Descriptions.Item label="音质">
                    {file.is_lossless === true
                      ? "无损"
                      : file.is_lossless === false
                        ? "有损"
                        : "未知"}
                  </Descriptions.Item>
                  <Descriptions.Item label="比特率">{file.bitrate || "N/A"}</Descriptions.Item>
                </Descriptions>
              </>
            )}

            {isPlayableMediaFile(file) && (
              <>
                <Divider>{isVideoFile(file.mime_type, file.file_type) ? "视频预览" : "音频播放"}</Divider>
                {isVideoFile(file.mime_type, file.file_type) ? (
                  <video
                    controls
                    crossOrigin="anonymous"
                    src={fileApi.getStreamUrl(file.id)}
                    className="w-full max-h-96"
                    onError={(e) => {
                      console.error("Video playback error:", e);
                      message.error("视频播放失败，可能是编码格式不受浏览器支持");
                    }}
                  />
                ) : (
                  <audio controls src={fileApi.getStreamUrl(file.id)} className="w-full" />
                )}
              </>
            )}

            {isSubtitleOrLyricsFile(file) && (
              <>
                <Divider>{file.file_type === "lyrics" ? "歌词内容" : "字幕内容"}</Divider>
                <div className="rounded bg-gray-50 border border-gray-100 max-h-96 overflow-y-auto p-2">
                  {subtitleLyricsLines === null ? (
                    <div className="flex justify-center py-4">
                      <Spin size="small" />
                    </div>
                  ) : subtitleLyricsLines.length === 0 ? (
                    <Empty description="暂无内容或加载失败" />
                  ) : (
                    subtitleLyricsLines.map((line, i) => (
                      <div key={i} className="py-1 px-2 rounded hover:bg-gray-100 text-sm">
                        <Text type="secondary" className="text-xs">
                          {Math.floor(line.time / 60)}:{(line.time % 60).toFixed(1).padStart(4, "0")}
                        </Text>{" "}
                        {line.text}
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </Card>

          <Card>
            <Tabs
              activeKey={activeTab}
              onChange={(key) => setActiveTab(key as "child" | "related")}
              items={[
                {
                  key: "child",
                  label: `子文件列表 (${children.length})`,
                  children: (
                    <>
                      {children.length > 0 ? (
                        <Table
                          columns={childColumns}
                          dataSource={children}
                          rowKey="id"
                          size="small"
                          pagination={{
                            current: childPagination.current,
                            pageSize: childPagination.pageSize,
                            total: children.length,
                            showSizeChanger: true,
                            pageSizeOptions: ["10", "20", "50", "100"],
                            showTotal: (total) => `共 ${total} 个子文件`,
                            onChange: (page, pageSize) => {
                              setChildPagination((prev) => ({ ...prev, current: page, pageSize: pageSize || 20 }));
                            },
                          }}
                          onRow={(record) => ({
                            onClick: () => handleChildFileClick(record),
                            className: "cursor-pointer hover:bg-gray-50",
                          })}
                        />
                      ) : (
                        <Empty description="该文件没有子文件" />
                      )}
                    </>
                  ),
                },
                {
                  key: "related",
                  label: `相关文件列表 (${relatedFiles.length})`,
                  children: (
                    <>
                      {relatedFiles.length > 0 ? (
                        <Table
                          columns={childColumns}
                          dataSource={relatedFiles}
                          rowKey="id"
                          size="small"
                          pagination={{
                            current: 1,
                            pageSize: 20,
                            total: relatedFiles.length,
                            showSizeChanger: true,
                            pageSizeOptions: ["10", "20", "50", "100"],
                            showTotal: (total) => `共 ${total} 个相关文件`,
                          }}
                          onRow={(record) => ({
                            onClick: () => handleChildFileClick(record),
                            className: "cursor-pointer hover:bg-gray-50",
                          })}
                        />
                      ) : (
                        <Empty description="该文件没有相关文件" />
                      )}
                    </>
                  ),
                },
              ]}
            />
            {activeTab === "child" && children.length > 0 && (
              <div className="flex justify-end mt-4">
                <Popconfirm
                  title="确定清空所有子文件？"
                  description="将删除所有子文件及其识别记录，此操作不可恢复"
                  onConfirm={async () => {
                    try {
                      const result = await fileApi.deleteChildren(fileId);
                      message.success(result.message || "清空成功");
                      loadFileDetail();
                    } catch (error) {
                      message.error("清空子文件失败");
                    }
                  }}
                  okText="确定"
                  cancelText="取消"
                  okButtonProps={{ danger: true }}
                >
                  <Button size="small" danger icon={<DeleteOutlined />}>
                    清空子文件
                  </Button>
                </Popconfirm>
              </div>
            )}
          </Card>
        </div>

        {isPlayableMediaFile(file) && (
          <div
            role="separator"
            aria-orientation="vertical"
            title="拖动调整左右宽度，双击恢复默认"
            className="hidden lg:flex self-stretch w-2 shrink-0 items-center justify-center cursor-col-resize touch-none group"
            onPointerDown={handleSplitterPointerDown}
            onDoubleClick={() => setLeftPanelPercent(DEFAULT_LEFT_PANEL_PERCENT)}
          >
            <div
              className={`h-full w-0.5 rounded transition-colors ${
                resizingPanels ? "bg-blue-500" : "bg-gray-200 group-hover:bg-blue-400"
              }`}
            />
          </div>
        )}

        {isPlayableMediaFile(file) && (
        <Card title="识别记录" className="min-w-0 lg:flex-1">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <HistoryOutlined />
              <Text strong>原始文件识别记录</Text>
              {mainHistory.length > 0 && <Tag color="blue">{mainHistory.length} 条</Tag>}
            </div>

            {mainHistory.length > 0 ? (
              <Table
                columns={historyColumns}
                dataSource={mainHistory}
                rowKey="id"
                size="small"
                pagination={false}
                scroll={{ x: 560 }}
                onRow={(record) => ({
                  onClick: () => setSelectedHistory(record),
                  className: selectedHistory?.id === record.id ? "bg-blue-50" : "",
                })}
              />
            ) : (
              <Empty description="无识别记录" />
            )}

            {selectedHistory && (
              <div className="mt-4">
                <Divider>识别结果详情</Divider>
                <div className="mb-2">
                  <Text type="secondary" className="text-xs font-medium">文本结果</Text>
                </div>
                <div className="rounded bg-gray-50 p-3 border border-gray-100 max-h-48 overflow-y-auto">
                  <Text copyable className="whitespace-pre-wrap block text-sm">
                    {selectedHistory.text?.trim() ? selectedHistory.text : "暂无识别文本"}
                  </Text>
                </div>
                <div className="mt-2 text-gray-500 text-sm">
                  <p>模型: {selectedHistory.model_name}</p>
                  <p>语言: {selectedHistory.language || "自动检测"}</p>
                  <p>时间: {new Date(selectedHistory.created_at).toLocaleString()}</p>
                </div>
                {(selectedHistory.metadata?.lyrics_file || selectedHistory.metadata?.subtitle_file) && (
                  <div className="mt-4 pt-4 border-t border-gray-200">
                    <div className="text-sm text-gray-500 mb-2">附加文件下载</div>
                    <Space size="small">
                      {selectedHistory.metadata?.lyrics_file && (
                        <Button
                          size="small"
                          type="primary"
                          icon={<DownloadOutlined />}
                          onClick={() => {
                            const url = historyApi.getLyricsDownloadUrl(selectedHistory!.id);
                            const a = document.createElement("a");
                            a.href = url;
                            a.download = selectedHistory!.metadata?.lyrics_file as string;
                            document.body.appendChild(a);
                            a.click();
                            document.body.removeChild(a);
                            message.success("开始下载歌词文件");
                          }}
                        >
                          下载歌词 (LRC)
                        </Button>
                      )}
                      {selectedHistory.metadata?.subtitle_file && (
                        <Button
                          size="small"
                          type="primary"
                          icon={<DownloadOutlined />}
                          onClick={() => {
                            const url = historyApi.getSubtitleDownloadUrl(selectedHistory!.id);
                            const a = document.createElement("a");
                            a.href = url;
                            a.download = selectedHistory!.metadata?.subtitle_file as string;
                            document.body.appendChild(a);
                            a.click();
                            document.body.removeChild(a);
                            message.success("开始下载字幕文件");
                          }}
                        >
                          下载字幕 (SRT)
                        </Button>
                      )}
                    </Space>
                  </div>
                )}
              </div>
            )}
          </div>
        </Card>
        )}
      </div>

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
            <Text type="secondary">重新拆分将删除现有的子文件及其识别记录，是否继续？</Text>
          </div>
        )}
        <p className="mb-4">将音频按静音拆分为多个片段</p>
        <p className="mb-2">最大分段时长: {splitDuration} 秒</p>
        <Slider min={30} max={180} step={30} value={splitDuration} onChange={setSplitDuration} />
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
        title={isVideoFile(file?.mime_type, file?.file_type) ? "剪切视频" : "剪切音频"}
        open={trimModalVisible}
        onOk={handleTrim}
        onCancel={() => {
          if (mediaElementRef.current) {
            mediaElementRef.current.pause();
            mediaElementRef.current.currentTime = 0;
          }
          setTrimModalVisible(false);
        }}
        confirmLoading={trimming}
        okText="确定剪切"
        cancelText="取消"
        width={800}
      >
        {file && (
          <div className="space-y-4">
            <div className="text-gray-600">
              <Text strong>文件: </Text>
              <Text>{file.original_filename}</Text>
              <Text className="ml-4" type="secondary">
                总时长: {formatDuration(file.duration)}
              </Text>
            </div>

            <Divider>{isVideoFile(file.mime_type, file.file_type) ? "视频预览" : "音频预览"}</Divider>
            {isVideoFile(file.mime_type, file.file_type) ? (
              <video
                ref={(el) => { mediaElementRef.current = el; }}
                controls
                src={fileApi.getStreamUrl(file.id)}
                className="w-full max-h-96"
              />
            ) : (
              <audio
                ref={(el) => { mediaElementRef.current = el; }}
                controls
                src={fileApi.getStreamUrl(file.id)}
                className="w-full"
              />
            )}

            <Divider>选择片段</Divider>
            <div className="space-y-4">
              {isVideoFile(file.mime_type, file.file_type) ? (
                <div className="h-20 flex items-center justify-center border border-gray-300 rounded bg-gray-50">
                  <Text type="secondary">视频文件请使用上方预览器选择时间点</Text>
                </div>
              ) : audioBuffer ? (
                <Waveform
                  audioBuffer={audioBuffer}
                  currentTime={0}
                  duration={file.duration || 0}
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
                <div className="text-xs text-gray-500 mb-2 font-medium">选择片段时间调整</div>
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
                      max={file.duration || 0}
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

      <Modal
        title="语音识别"
        open={recognizeModalVisible}
        onCancel={() => {
          setRecognizeModalVisible(false);
          setRecognizeTargetFileId(null);
          setRecognizeTargetFileType(undefined);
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

          {recognizeIsMainLongFile && (
            <div>
              <label className="block mb-2 font-medium">最大分段时长（秒）</label>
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
        title="移动到文件夹"
        open={moveFileModalVisible}
        onCancel={() => setMoveFileModalVisible(false)}
        footer={null}
      >
        <Tree
          treeData={[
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
                  })) ?? [],
              })),
            },
          ]}
          onSelect={(keys) => {
            const key = keys[0];
            if (key) {
              handleMoveFile(key === "null" ? null : (key as string));
            }
          }}
          defaultExpandAll
        />
      </Modal>

      <ReplaceAudioModal
        open={replaceAudioModalVisible}
        video={file}
        onCancel={() => setReplaceAudioModalVisible(false)}
        onReplaced={(newFileId) => {
          setReplaceAudioModalVisible(false);
          navigate(`/files/${newFileId}`);
        }}
      />

      <Modal
        title="编辑描述"
        open={descriptionModalVisible}
        onOk={handleSaveDescription}
        onCancel={() => setDescriptionModalVisible(false)}
        confirmLoading={descriptionSaving}
        okText="保存"
      >
        <Input.TextArea
          value={descriptionDraft}
          onChange={(e) => setDescriptionDraft(e.target.value)}
          placeholder="输入对该文件的描述（选填）"
          rows={4}
          className="mt-2"
        />
      </Modal>
    </div>
    </Spin>
  );
}
