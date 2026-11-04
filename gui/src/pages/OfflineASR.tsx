import { useState, useEffect } from "react";
import {
  Card,
  Upload,
  Button,
  Select,
  Typography,
  Radio,
  Descriptions,
  Tag,
  Slider,
} from "antd";
import {
  InboxOutlined,
  AudioOutlined,
  FileOutlined,
  FolderOutlined,
  FolderOpenOutlined,
} from "@ant-design/icons";
import type { UploadFile } from "antd/es/upload/interface";
import type { ColumnsType } from "antd/es/table";
import { asrApi, fileApi, type ASRTaskProgress, type Folder } from "@/services/api";
import type { FileRecord, LongAudioASRResult } from "@/types";
import { RecognitionResultCard } from "@/components/offline-asr/RecognitionResultCard";
import { ChildFilePickerModal, MainFilePickerModal } from "@/components/offline-asr/SourcePickerModals";
import { buildFileSelectTreeData } from "@/components/offline-asr/fileSelectTree";
import { formatDuration, formatSize } from "@/utils/format";

const { Title, Paragraph, Text } = Typography;
const { Dragger } = Upload;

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


      <RecognitionResultCard
        status={status}
        result={result}
        error={error}
        progress={progress}
      />

      <MainFilePickerModal
        open={fileSelectModalVisible}
        processType={processType}
        onCancel={() => {
          setFileSelectModalVisible(false);
          setTempSelectedMainFile(null);
        }}
        onOk={handleConfirmFileSelect}
        treeData={fileSelectTreeData}
        folderId={mainFilesFolderId}
        onFolderChange={setMainFilesFolderId}
        expandedKeys={fileSelectExpandedKeys}
        onExpandedChange={setFileSelectExpandedKeys}
        search={mainFilesSearch}
        onSearchChange={setMainFilesSearch}
        columns={mainFileColumns}
        files={mainFiles}
        loading={mainFilesLoading}
        pagination={mainFilesPagination}
        onPageChange={(page) => fetchMainFiles(page, mainFilesSearch, mainFilesFolderId)}
        selectedFile={tempSelectedMainFile}
        onSelect={handleMainFileSelect}
      />

      <ChildFilePickerModal
        open={childSelectModalVisible}
        mainFilename={tempSelectedMainFile?.original_filename}
        onCancel={() => {
          setChildSelectModalVisible(false);
          setChildFilesSearch("");
        }}
        search={childFilesSearch}
        onSearchChange={setChildFilesSearch}
        loading={childFilesLoading}
        files={filteredChildFiles}
        columns={childFileColumns}
        onSelect={handleChildFileSelect}
      />
    </div>
  );
}
