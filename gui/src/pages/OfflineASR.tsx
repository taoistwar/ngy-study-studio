import { useState, useEffect, type ReactNode } from "react";
import {
  Card,
  Upload,
  Button,
  Select,
  Typography,
  Spin,
  Input,
  Alert,
  Radio,
  Table,
  Descriptions,
  Tag,
  Collapse,
  Modal,
  Slider,
  Empty,
  Tree,
  Progress,
} from "antd";
import {
  InboxOutlined,
  AudioOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  FileOutlined,
  FolderOutlined,
  FolderOpenOutlined,
} from "@ant-design/icons";
import type { UploadFile } from "antd/es/upload/interface";
import type { ColumnsType } from "antd/es/table";
import { asrApi, fileApi, type ASRTaskProgress, type Folder } from "@/services/api";
import type { FileRecord, LongAudioASRResult, SegmentResult } from "@/types";

const { Title, Paragraph, Text } = Typography;
const { Dragger } = Upload;
const { TextArea } = Input;
const { Panel } = Collapse;

const MODEL_OPTIONS = [{ value: "Qwen3-ASR-1.7B", label: "Qwen3-ASR-1.7B (推荐)" }];

type Status = "idle" | "loading" | "success" | "error";
type AudioSource = "upload" | "file_manager";
type ProcessType = "original" | "child";

export default function OfflineASR() {
  const [audioSource, setAudioSource] = useState<AudioSource>("upload");
  const [fileList, setFileList] = useState<UploadFile[]>([]);

  const [processType, setProcessType] = useState<ProcessType>("original");

  const [selectedFile, setSelectedFile] = useState<FileRecord | null>(null);
  const [selectedChildFile, setSelectedChildFile] = useState<FileRecord | null>(null);

  const [fileSelectModalVisible, setFileSelectModalVisible] = useState(false);
  const [childSelectModalVisible, setChildSelectModalVisible] = useState(false);

  const [mainFiles, setMainFiles] = useState<FileRecord[]>([]);
  const [mainFilesLoading, setMainFilesLoading] = useState(false);
  const [mainFilesPagination, setMainFilesPagination] = useState({ current: 1, pageSize: 20, total: 0 });
  const [mainFilesSearch, setMainFilesSearch] = useState("");
  const [folders, setFolders] = useState<Folder[]>([]);
  const [mainFilesFolderId, setMainFilesFolderId] = useState<string | null>(null);
  const [fileSelectExpandedKeys, setFileSelectExpandedKeys] = useState<string[]>(["root"]);

  const [childFiles, setChildFiles] = useState<FileRecord[]>([]);
  const [childFilesLoading, setChildFilesLoading] = useState(false);
  const [childFilesSearch, setChildFilesSearch] = useState("");
  const [tempSelectedMainFile, setTempSelectedMainFile] = useState<FileRecord | null>(null);

  const [maxSplitDuration, setMaxSplitDuration] = useState(300);

  const [model, setModel] = useState("Qwen3-ASR-1.7B");
  const [generateLyrics, setGenerateLyrics] = useState(true);
  const [generateSubtitle, setGenerateSubtitle] = useState(true);
  const [generateText, setGenerateText] = useState(true);
  const [status, setStatus] = useState<Status>("idle");
  const [result, setResult] = useState<LongAudioASRResult | null>(null);
  const [error, setError] = useState<string>("");
  const [progress, setProgress] = useState<ASRTaskProgress | null>(null);

  const fetchMainFiles = async (page: number = 1, search: string = "", folderId?: string | null) => {
    setMainFilesLoading(true);
    try {
      const response = await fileApi.getList(
        page,
        mainFilesPagination.pageSize,
        folderId ?? mainFilesFolderId,
        { search: search || undefined }
      );
      setMainFiles(response.items);
      setMainFilesPagination((prev) => ({ ...prev, current: page, total: response.total }));
    } catch (err) {
      console.error("Failed to fetch files:", err);
    } finally {
      setMainFilesLoading(false);
    }
  };

  const fetchFolders = async () => {
    try {
      const response = await fileApi.getFolderTree();
      setFolders(response.folders);
    } catch (err) {
      console.error("Failed to fetch folders:", err);
    }
  };

  const fetchChildFiles = async (parentId: string) => {
    setChildFilesLoading(true);
    try {
      const children = await fileApi.getChildren(parentId);
      setChildFiles(children);
    } catch (err) {
      console.error("Failed to fetch child files:", err);
      setChildFiles([]);
    } finally {
      setChildFilesLoading(false);
    }
  };

  useEffect(() => {
    if (fileSelectModalVisible) fetchFolders();
  }, [fileSelectModalVisible]);

  useEffect(() => {
    if (fileSelectModalVisible && audioSource === "file_manager") {
      fetchMainFiles(1, mainFilesSearch, mainFilesFolderId);
    }
  }, [fileSelectModalVisible, mainFilesFolderId, mainFilesSearch]);

  const handleOpenFileSelect = () => {
    setFileSelectModalVisible(true);
    setMainFilesSearch("");
    setTempSelectedMainFile(null);
    setMainFilesFolderId(null);
  };

  const isAudioOrVideo = (record: FileRecord) =>
    record.file_type === "audio" || record.file_type === "video";

  const handleMainFileSelect = (record: FileRecord) => {
    if (!isAudioOrVideo(record)) return;
    setTempSelectedMainFile(record);
    if (processType === "child") {
      fetchChildFiles(record.id);
      setChildFilesSearch("");
    }
  };

  const handleConfirmFileSelect = () => {
    if (!tempSelectedMainFile) return;

    if (processType === "original") {
      setSelectedFile(tempSelectedMainFile);
      setSelectedChildFile(null);
      setFileSelectModalVisible(false);
      setStatus("idle");
      setResult(null);
      setError("");
    } else {
      setChildSelectModalVisible(true);
    }
  };

  const handleChildFileSelect = (record: FileRecord) => {
    setSelectedFile(tempSelectedMainFile);
    setSelectedChildFile(record);
    setFileSelectModalVisible(false);
    setChildSelectModalVisible(false);
    setStatus("idle");
    setResult(null);
    setError("");
  };

  const handleSourceChange = (value: AudioSource) => {
    setAudioSource(value);
    setStatus("idle");
    setResult(null);
    setError("");
    setFileList([]);
    setSelectedFile(null);
    setSelectedChildFile(null);
    setProcessType("original");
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

  const fileTypeColorMap: Record<string, string> = {
    audio: "blue",
    video: "purple",
    lyrics: "orange",
    subtitles: "cyan",
    text: "geekblue",
  };
  const fileCategoryMap: Record<string, { color: string; label: string }> = {
    original: { color: "blue", label: "原始" },
    extract: { color: "purple", label: "提取" },
    convert: { color: "green", label: "转换" },
    split: { color: "orange", label: "拆分" },
  };

  const mainFileColumns: ColumnsType<FileRecord> = [
    { title: "文件ID", dataIndex: "id", key: "id", ellipsis: true, width: 120 },
    { title: "文件名", dataIndex: "original_filename", key: "original_filename", ellipsis: true, width: 200 },
    {
      title: "类型",
      dataIndex: "file_type",
      key: "file_type",
      width: 80,
      render: (v: string) => <Tag color={fileTypeColorMap[v] ?? "default"}>{v}</Tag>,
    },
    { title: "时长", dataIndex: "duration", key: "duration", width: 80, render: formatDuration },
    { title: "大小", dataIndex: "file_size", key: "file_size", width: 100, render: formatSize },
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
    { title: "比特率", dataIndex: "bitrate", key: "bitrate", width: 100, render: (v: string | null) => v || "-" },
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
        count != null && count > 0 ? <Tag color="purple">{count}</Tag> : "-",
    },
    {
      title: "分类",
      dataIndex: "file_category",
      key: "file_category",
      width: 80,
      render: (v: string | undefined) => {
        const config = fileCategoryMap[v || ""];
        return config ? <Tag color={config.color}>{config.label}</Tag> : "-";
      },
    },
    {
      title: "创建时间",
      dataIndex: "created_at",
      key: "created_at",
      width: 180,
      render: (text: string) => new Date(text).toLocaleString(),
    },
  ];

  const childFileColumns: ColumnsType<FileRecord> = [
    { title: "文件ID", dataIndex: "id", key: "id", ellipsis: true, width: 120 },
    { title: "文件名", dataIndex: "original_filename", key: "original_filename", ellipsis: true, width: 200 },
    {
      title: "类型",
      dataIndex: "file_type",
      key: "file_type",
      width: 80,
      render: (v: string) => <Tag color={fileTypeColorMap[v] ?? "default"}>{v}</Tag>,
    },
    { title: "时长", dataIndex: "duration", key: "duration", width: 80, render: formatDuration },
    { title: "大小", dataIndex: "file_size", key: "file_size", width: 100, render: formatSize },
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
    { title: "比特率", dataIndex: "bitrate", key: "bitrate", width: 100, render: (v: string | null) => v || "-" },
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
      title: "分类",
      dataIndex: "file_category",
      key: "file_category",
      width: 80,
      render: (v: string | undefined) => {
        const config = fileCategoryMap[v || ""];
        return config ? <Tag color={config.color}>{config.label}</Tag> : "-";
      },
    },
    {
      title: "创建时间",
      dataIndex: "created_at",
      key: "created_at",
      width: 180,
      render: (text: string) => new Date(text).toLocaleString(),
    },
  ];

  const filteredChildFiles = childFilesSearch
    ? childFiles.filter((f) => f.original_filename.toLowerCase().includes(childFilesSearch.toLowerCase()))
    : childFiles;

  const handleRecognize = async () => {
    setStatus("loading");
    setResult(null);
    setError("");
    setProgress(null);

    const onProgress = (p: ASRTaskProgress) => setProgress(p);

    try {
      const options = {
        generateLyrics: generateLyrics,
        generateSubtitle: generateSubtitle,
        generateText: generateText,
      };

      if (audioSource === "upload") {
        if (fileList.length === 0) {
          setError("请先选择音频文件");
          setStatus("error");
          return;
        }

        const file = fileList[0].originFileObj;
        if (!file) {
          setError("文件读取失败");
          setStatus("error");
          return;
        }

        // 先上传文件
        const uploadedFile = await fileApi.upload(file);
        // 使用上传后的文件ID进行识别，传递文件类型以触发正确的后端路由
        const history = await asrApi.recognizeFile(
          uploadedFile.id,
          model,
          undefined,
          options,
          uploadedFile.file_type as "audio" | "video",
          onProgress
        );
        setResult(history);
        setStatus("success");
      } else {
        if (processType === "child") {
          if (!selectedChildFile) {
            setError("请先选择子文件");
            setStatus("error");
            return;
          }
          const history = await asrApi.recognizeFile(
            selectedChildFile.id,
            model,
            undefined,
            options,
            selectedChildFile.file_type as "audio" | "video",
            onProgress
          );
          setResult({
            ...history,
            is_split: false,
          });
          setStatus("success");
        } else {
          if (!selectedFile) {
            setError("请先选择文件");
            setStatus("error");
            return;
          }

          const hasChildren = selectedFile.children_count && selectedFile.children_count > 0;
          const isLongFile = selectedFile.duration && selectedFile.duration > 600;

          if (!hasChildren && isLongFile) {
            const history = await asrApi.recognizeFile(
              selectedFile.id,
              model,
              maxSplitDuration,
              options,
              selectedFile.file_type as "audio" | "video",
              onProgress
            );
            setResult(history);
          } else {
            const history = await asrApi.recognizeFile(
              selectedFile.id,
              model,
              undefined,
              options,
              selectedFile.file_type as "audio" | "video",
              onProgress
            );
            setResult(history);
          }
          setStatus("success");
        }
      }
    } catch (err) {
      const errObj = err as { response?: { data?: { detail?: string } }; message?: string };
      const errorMsg = errObj.response?.data?.detail || errObj.message || "未知错误";
      setError(`识别失败: ${errorMsg}`);
      setStatus("error");
    }
  };

  const handleReset = () => {
    setStatus("idle");
    setResult(null);
    setError("");
    setProgress(null);
    if (audioSource === "upload") {
      setFileList([]);
    }
  };

  const uploadProps = {
    name: "file",
    multiple: false,
    accept: "audio/*,video/*",
    fileList,
    beforeUpload: () => false,
    onChange: (info: { fileList: UploadFile[] }) => {
      setFileList(info.fileList.slice(-1));
      if (info.fileList.length > 0) {
        setStatus("idle");
        setResult(null);
        setError("");
      }
    },
    onDrop: () => {
      setFileList([]);
    },
  };

  const getSelectedFileInfo = () => {
    if (processType === "child") {
      if (!selectedFile && !selectedChildFile) return null;
      return (
        <Descriptions column={2} size="small" className="mt-2">
          <Descriptions.Item label="原始文件">{selectedFile?.original_filename}</Descriptions.Item>
          <Descriptions.Item label="子文件">{selectedChildFile?.original_filename}</Descriptions.Item>
          <Descriptions.Item label="子文件时长">{formatDuration(selectedChildFile?.duration || null)}</Descriptions.Item>
          <Descriptions.Item label="子文件大小">{formatSize(selectedChildFile?.file_size || 0)}</Descriptions.Item>
        </Descriptions>
      );
    }

    if (!selectedFile) return null;

    const hasChildren = selectedFile.children_count && selectedFile.children_count > 0;
    const isLongFile = selectedFile.duration && selectedFile.duration > 600;

    return (
      <Descriptions column={2} size="small" className="mt-2">
        <Descriptions.Item label="文件名">{selectedFile.original_filename}</Descriptions.Item>
        <Descriptions.Item label="时长">{formatDuration(selectedFile.duration)}</Descriptions.Item>
        <Descriptions.Item label="大小">{formatSize(selectedFile.file_size)}</Descriptions.Item>
        <Descriptions.Item label="状态">
          {hasChildren ? (
            <Tag color="blue">已拆分({selectedFile.children_count}个子文件)</Tag>
          ) : isLongFile ? (
            <Tag color="purple">长文件，将拆分识别</Tag>
          ) : (
            <Tag color="green">可直接识别</Tag>
          )}
        </Descriptions.Item>
        {!hasChildren && isLongFile && (
          <Descriptions.Item label="最大分段时长" span={2}>
            <div className="flex items-center gap-4">
              <Slider
                min={30}
                max={180}
                step={30}
                value={maxSplitDuration}
                onChange={setMaxSplitDuration}
                className="w-48"
              />
              <Text>{maxSplitDuration} 秒</Text>
            </div>
          </Descriptions.Item>
        )}
      </Descriptions>
    );
  };

  // 选择原始文件弹窗：左侧目录树数据
  type FileSelectTreeNode = { key: string; title: ReactNode; children?: FileSelectTreeNode[] };
  const buildFileSelectTreeData = (folderList: Folder[]): FileSelectTreeNode[] =>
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

  const fileSelectTreeData = [
    {
      key: "root",
      title: (
        <span className="flex items-center gap-1">
          <FolderOpenOutlined className="text-yellow-500" />
          根目录
        </span>
      ),
      children: buildFileSelectTreeData(folders),
    },
  ];

  const renderSegmentResult = (segment: SegmentResult, index: number) => (
    <div key={segment.file_id} className="p-3 bg-gray-50 rounded mb-2">
      <div className="flex justify-between items-center mb-2">
        <Text strong>
          片段 {index + 1}: {segment.original_filename}
        </Text>
        <Tag color={segment.skipped ? "green" : segment.error ? "red" : "blue"}>
          {segment.skipped ? "已跳过" : segment.error ? "失败" : "新识别"}
        </Tag>
      </div>
      {segment.error ? (
        <Text type="danger">{segment.error}</Text>
      ) : (
        <Text className="whitespace-pre-wrap">{segment.text || "(无文本)"}</Text>
      )}
    </div>
  );

  return (
    <div className="max-w-5xl mx-auto">
      <Title level={3}>离线语音识别</Title>
      <Paragraph className="text-gray-500">
        上传音频/视频文件进行语音识别，或从文件管理器选择已上传的文件。支持自动处理超过10分钟的长音频/视频。
      </Paragraph>

      <Card className="mb-6">
        <div className="mb-4">
          <label className="block mb-2 font-medium">选择模型</label>
          <Select value={model} onChange={setModel} options={MODEL_OPTIONS} className="w-full max-w-xs" />
        </div>

        <div className="mb-4">
          <label className="block mb-2 font-medium">生成选项</label>
          <div className="flex gap-4">
            <Radio.Group
              value={generateLyrics}
              onChange={(e) => setGenerateLyrics(e.target.value)}
            >
              <Radio.Button value={true}>生成歌词文件 (.lrc)</Radio.Button>
              <Radio.Button value={false}>不生成歌词</Radio.Button>
            </Radio.Group>
            <Radio.Group
              value={generateSubtitle}
              onChange={(e) => setGenerateSubtitle(e.target.value)}
            >
              <Radio.Button value={true}>生成字幕文件 (.srt)</Radio.Button>
              <Radio.Button value={false}>不生成字幕</Radio.Button>
            </Radio.Group>
            <Radio.Group
              value={generateText}
              onChange={(e) => setGenerateText(e.target.value)}
            >
              <Radio.Button value={true}>生成纯文本文件 (.txt)</Radio.Button>
              <Radio.Button value={false}>不生成文本</Radio.Button>
            </Radio.Group>
          </div>
        </div>

        <div className="mb-4">
          <label className="block mb-2 font-medium">音频/视频来源</label>
          <Radio.Group value={audioSource} onChange={(e) => handleSourceChange(e.target.value)}>
            <Radio.Button value="upload">上传文件</Radio.Button>
            <Radio.Button value="file_manager">从文件管理器选择</Radio.Button>
          </Radio.Group>
        </div>

        {audioSource === "upload" && (
          <Dragger {...uploadProps} className="mb-4">
            <p className="ant-upload-drag-icon">
              <InboxOutlined />
            </p>
            <p className="ant-upload-text">点击或拖拽音频/视频文件到此区域</p>
            <p className="ant-upload-hint">支持 MP3、WAV、FLAC、M4A 等音频格式，以及 MP4、MOV、AVI 等视频格式，长音频/视频将自动拆分处理</p>
          </Dragger>
        )}

        {audioSource === "file_manager" && (
          <div className="space-y-4">
            <div className="mb-4">
              <label className="block mb-2 font-medium">处理类型</label>
              <Radio.Group value={processType} onChange={(e) => {
                setProcessType(e.target.value);
                setSelectedFile(null);
                setSelectedChildFile(null);
              }}>
                <Radio.Button value="original">
                  <FileOutlined className="mr-1" />
                  处理原始文件
                </Radio.Button>
                <Radio.Button value="child">
                  <FolderOutlined className="mr-1" />
                  处理子文件
                </Radio.Button>
              </Radio.Group>
            </div>

            <Button type="primary" onClick={handleOpenFileSelect} icon={processType === "child" ? <FolderOutlined /> : <FileOutlined />}>
              {processType === "original" ? "选择原始文件" : "选择子文件"}
            </Button>

            {getSelectedFileInfo()}
          </div>
        )}

        <div className="flex gap-2 mt-4">
          <Button
            type="primary"
            size="large"
            icon={<AudioOutlined />}
            loading={status === "loading"}
            onClick={handleRecognize}
            disabled={
              status === "loading" ||
              (audioSource === "upload" && fileList.length === 0) ||
              (audioSource === "file_manager" && processType === "original" && !selectedFile) ||
              (audioSource === "file_manager" && processType === "child" && !selectedChildFile)
            }
          >
            开始识别
          </Button>
          {(status === "success" || status === "error") && (
            <Button size="large" onClick={handleReset}>
              重新识别
            </Button>
          )}
        </div>
      </Card>

      <Card title="识别结果">
        <Spin spinning={status === "loading"} tip={progress?.message || "正在识别中，请稍候..."}>
          <div className="min-h-[200px]">
            {status === "idle" && !result && !error && (
              <div className="text-center text-gray-400 py-12">识别结果将在此显示</div>
            )}

            {status === "loading" && (
              <div className="py-8 px-4">
                <Progress percent={progress?.progress ?? 0} status="active" />
                <div className="text-center text-gray-500 mt-4">
                  {progress?.message || "正在准备识别（首次识别要先加载模型，约 1 分钟）…"}
                </div>
                {progress && progress.total > 1 && (
                  <div className="text-center text-gray-400 mt-1 text-xs">
                    第 {progress.done}/{progress.total} 段 · 已用 {Math.round(progress.elapsed)} 秒
                  </div>
                )}
              </div>
            )}

            {status === "success" && result && (
              <div>
                <Alert
                  message={
                    result.summary ||
                    (result.is_split
                      ? `识别完成！已自动拆分为 ${result.child_count} 个片段，跳过 ${result.skipped_count} 个已有结果`
                      : "识别完成")
                  }
                  type="success"
                  icon={<CheckCircleOutlined />}
                  showIcon
                  className="mb-4"
                />

                <div className="flex gap-2 flex-wrap">
                  <Button
                    type="primary"
                    onClick={() => {
                      window.location.href = `/history`;
                    }}
                  >
                    查看识别记录
                  </Button>
                  <Button
                    onClick={() => {
                      navigator.clipboard.writeText(result.text);
                    }}
                  >
                    复制结果
                  </Button>
                  <Button
                    onClick={() => {
                      const blob = new Blob([result.text], { type: "text/plain" });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = "result.txt";
                      a.click();
                      URL.revokeObjectURL(url);
                    }}
                  >
                    下载结果
                  </Button>
                  {(result.lyrics_file_id ?? result.metadata?.lyrics_file_id) && (
                    <Button
                      onClick={() => {
                        const id = result.lyrics_file_id ?? (result.metadata?.lyrics_file_id as string);
                        window.open(fileApi.getStreamUrl(id) + "?download=true", "_blank");
                      }}
                    >
                      下载歌词文件
                    </Button>
                  )}
                  {(result.subtitle_file_id ?? result.metadata?.subtitle_file_id) && (
                    <Button
                      onClick={() => {
                        const id = result.subtitle_file_id ?? (result.metadata?.subtitle_file_id as string);
                        window.open(fileApi.getStreamUrl(id) + "?download=true", "_blank");
                      }}
                    >
                      下载字幕文件
                    </Button>
                  )}
                  {(result.text_file_id ?? result.metadata?.text_file_id) && (
                    <Button
                      onClick={() => {
                        const id = result.text_file_id ?? (result.metadata?.text_file_id as string);
                        window.open(fileApi.getStreamUrl(id) + "?download=true", "_blank");
                      }}
                    >
                      下载文本文件
                    </Button>
                  )}
                </div>
                <div className="mb-4">
                  <Text strong className="block mb-2">
                    识别文本:
                  </Text>
                  <TextArea value={result.text} rows={10} readOnly className="font-mono" />
                </div>

                {result.is_split && result.segments && result.segments.length > 0 && (
                  <Collapse className="mb-4">
                    <Panel header={`分段详情 (${result.segments.length} 个片段)`} key="1">
                      {result.segments.map((seg, idx) => renderSegmentResult(seg, idx))}
                    </Panel>
                  </Collapse>
                )}

                {/* 歌词文件、字幕文件、文本文件展示 */}
                {(result.lyrics_file_id || result.subtitle_file_id || result.text_file_id || result.metadata?.lyrics_file_id || result.metadata?.subtitle_file_id || result.metadata?.text_file_id) && (
                  <div className="mb-4 p-4 bg-gray-50 rounded">
                    <Text strong className="block mb-2">
                      生成的文件
                    </Text>
                    <div className="flex flex-wrap gap-4">
                      {(result.lyrics_file_id ?? result.metadata?.lyrics_file_id) && (
                        <div className="flex items-center gap-2">
                          <FileOutlined />
                          <Text>歌词文件: {result.lyrics_file ?? (result.metadata?.lyrics_file as string) ?? ".lrc"}</Text>
                          <Button
                            type="link"
                            size="small"
                            onClick={() => {
                              const id = result.lyrics_file_id ?? (result.metadata?.lyrics_file_id as string);
                              window.open(fileApi.getStreamUrl(id) + "?download=true", "_blank");
                            }}
                          >
                            下载
                          </Button>
                          <Button
                            type="link"
                            size="small"
                            onClick={() => {
                              const id = result.lyrics_file_id ?? (result.metadata?.lyrics_file_id as string);
                              window.location.href = `/files/${id}`;
                            }}
                          >
                            查看
                          </Button>
                        </div>
                      )}
                      {(result.subtitle_file_id ?? result.metadata?.subtitle_file_id) && (
                        <div className="flex items-center gap-2">
                          <FileOutlined />
                          <Text>字幕文件: {result.subtitle_file ?? (result.metadata?.subtitle_file as string) ?? ".srt"}</Text>
                          <Button
                            type="link"
                            size="small"
                            onClick={() => {
                              const id = result.subtitle_file_id ?? (result.metadata?.subtitle_file_id as string);
                              window.open(fileApi.getStreamUrl(id) + "?download=true", "_blank");
                            }}
                          >
                            下载
                          </Button>
                          <Button
                            type="link"
                            size="small"
                            onClick={() => {
                              const id = result.subtitle_file_id ?? (result.metadata?.subtitle_file_id as string);
                              window.location.href = `/files/${id}`;
                            }}
                          >
                            查看
                          </Button>
                        </div>
                      )}
                      {(result.text_file_id ?? result.metadata?.text_file_id) && (
                        <div className="flex items-center gap-2">
                          <FileOutlined />
                          <Text>文本文件: {result.text_file ?? (result.metadata?.text_file as string) ?? ".txt"}</Text>
                          <Button
                            type="link"
                            size="small"
                            onClick={() => {
                              const id = result.text_file_id ?? (result.metadata?.text_file_id as string);
                              window.open(fileApi.getStreamUrl(id) + "?download=true", "_blank");
                            }}
                          >
                            下载
                          </Button>
                          <Button
                            type="link"
                            size="small"
                            onClick={() => {
                              const id = result.text_file_id ?? (result.metadata?.text_file_id as string);
                              window.location.href = `/files/${id}`;
                            }}
                          >
                            查看
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                )}



                <div className="mt-4 text-gray-500 text-sm">
                  <p>模型: {result.model_name}</p>
                  <p>语言: {result.language || "自动检测"}</p>
                  <p>时间: {new Date(result.created_at).toLocaleString()}</p>
                  {result.is_split && (
                    <>
                      <p>拆分片段: {result.child_count}</p>
                      <p>跳过已有结果: {result.skipped_count}</p>
                    </>
                  )}
                  {result.is_video && (
                    <>
                      <p>视频文件: {result.video_filename}</p>
                      <p>提取的音频文件ID: {result.extracted_audio_file_id}</p>
                    </>
                  )}
                </div>
              </div>
            )}

            {status === "error" && error && (
              <div>
                <Alert
                  message="识别失败"
                  description={error}
                  type="error"
                  icon={<CloseCircleOutlined />}
                  showIcon
                  className="mb-4"
                />
                <div className="mt-4 p-4 bg-gray-50 rounded text-gray-500">
                  <p>请检查以下内容：</p>
                  <ul className="list-disc list-inside mt-2">
                    <li>音频文件格式是否正确</li>
                    <li>后端服务是否正常运行</li>
                    <li>模型是否已正确加载</li>
                  </ul>
                </div>
              </div>
            )}
          </div>
        </Spin>
      </Card>

      <Modal
        title={processType === "original" ? "选择原始文件" : "选择原始文件（第一步）"}
        open={fileSelectModalVisible}
        onCancel={() => {
          setFileSelectModalVisible(false);
          setTempSelectedMainFile(null);
        }}
        onOk={handleConfirmFileSelect}
        okText={processType === "original" ? "确定" : "下一步"}
        cancelText="取消"
        width={960}
        okButtonProps={{ disabled: !tempSelectedMainFile }}
      >
        <div className="flex gap-4" style={{ minHeight: 400 }}>
          {/* 左侧目录树 */}
          <div
            className="flex-shrink-0 flex flex-col rounded border border-gray-200 bg-gray-50/50"
            style={{ width: 220 }}
          >
            <div className="px-3 py-2 border-b border-gray-200 font-medium text-sm">目录</div>
            <div className="flex-1 overflow-auto p-2">
              <Tree
                treeData={fileSelectTreeData}
                selectedKeys={[mainFilesFolderId ?? "root"]}
                expandedKeys={fileSelectExpandedKeys}
                onExpand={(keys) => setFileSelectExpandedKeys(keys as string[])}
                onSelect={(keys) => {
                  const key = keys[0];
                  if (!key) return;
                  setMainFilesFolderId(key === "root" ? null : (key as string));
                }}
                blockNode
                className="text-sm"
              />
            </div>
          </div>
          {/* 右侧文件列表 */}
          <div className="flex-1 flex flex-col min-w-0">
            <div className="mb-3">
              <Input.Search
                placeholder="搜索文件名..."
                value={mainFilesSearch}
                onChange={(e) => setMainFilesSearch(e.target.value)}
                allowClear
              />
              <div className="mt-1 text-xs text-gray-500">仅支持选择音频、视频文件，其它类型不可选</div>
            </div>
            <div className="flex-1 min-h-0">
              <Table
                columns={mainFileColumns}
                dataSource={mainFiles}
                rowKey="id"
                size="small"
                loading={mainFilesLoading}
                pagination={{
                  current: mainFilesPagination.current,
                  pageSize: mainFilesPagination.pageSize,
                  total: mainFilesPagination.total,
                  showSizeChanger: false,
                  showTotal: (total) => `共 ${total} 个文件`,
                  onChange: (page) => fetchMainFiles(page, mainFilesSearch, mainFilesFolderId),
                }}
                onRow={(record) => {
                  const selectable = isAudioOrVideo(record);
                  return {
                    onClick: () => selectable && handleMainFileSelect(record),
                    className: [
                      tempSelectedMainFile?.id === record.id ? "bg-blue-50" : "",
                      !selectable ? "opacity-60 cursor-not-allowed" : "cursor-pointer",
                    ].filter(Boolean).join(" "),
                  };
                }}
                scroll={{ x: 1100, y: 320 }}
              />
            </div>
            {tempSelectedMainFile && processType === "original" && (
              <div className="mt-3 p-3 bg-blue-50 rounded">
                <Text strong>已选择: </Text>
                <Text>{tempSelectedMainFile.original_filename}</Text>
                <Text type="secondary" className="ml-4">
                  时长: {formatDuration(tempSelectedMainFile.duration)} | 大小: {formatSize(tempSelectedMainFile.file_size)}
                </Text>
              </div>
            )}
          </div>
        </div>
      </Modal>

      <Modal
        title={`选择子文件 - ${tempSelectedMainFile?.original_filename}`}
        open={childSelectModalVisible}
        onCancel={() => {
          setChildSelectModalVisible(false);
          setChildFilesSearch("");
        }}
        footer={null}
        width={900}
      >
        <div className="mb-4">
          <Input.Search
            placeholder="搜索子文件名..."
            value={childFilesSearch}
            onChange={(e) => setChildFilesSearch(e.target.value)}
            allowClear
          />
        </div>
        {childFilesLoading ? (
          <div className="text-center py-8">
            <Spin />
          </div>
        ) : filteredChildFiles.length > 0 ? (
          <Table
            columns={[
              ...childFileColumns,
              {
                title: "操作",
                key: "action",
                width: 100,
                fixed: "right",
                render: (_, record) => (
                  <Button type="primary" size="small" onClick={() => handleChildFileSelect(record)}>
                    选择
                  </Button>
                ),
              },
            ]}
            dataSource={filteredChildFiles}
            rowKey="id"
            size="small"
            pagination={{
              pageSize: 10,
              showSizeChanger: true,
              pageSizeOptions: ["10", "20", "50", "100"],
              showTotal: (total) => `共 ${total} 个子文件`,
            }}
            scroll={{ x: 1100 }}
          />
        ) : (
          <Empty description="该文件没有子文件" />
        )}
      </Modal>
    </div>
  );
}
