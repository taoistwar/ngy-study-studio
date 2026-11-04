import { useState, useEffect } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  Card,
  Button,
  Typography,
  message,
  Space,
  Popconfirm,
  Divider,
  Descriptions,
  Empty,
  Table,
  Spin,
} from "antd";
import {
  DeleteOutlined,
  HistoryOutlined,
  DownloadOutlined,
  ArrowLeftOutlined,
  AudioOutlined,
  ScissorOutlined,
  SwapOutlined,
  DragOutlined,
  TranslationOutlined,
  CustomerServiceOutlined,
} from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { fileApi, historyApi, asrApi, type ASRTaskProgress, type Folder } from "@/services/api";
import type { FileRecord, ASRHistory } from "@/types";
import { ConvertModal } from "@/components/filemanager/ConvertModal";
import { FolderPickerModal } from "@/components/filemanager/FolderPickerModal";
import { SplitModal } from "@/components/filemanager/SplitModal";
import { TrimModal } from "@/components/filemanager/TrimModal";
import { buildPickerTree, buildRootPickerNode } from "@/components/filemanager/folderTree";

const { Text } = Typography;


export default function ChildFileDetail() {
  const { fileId } = useParams<{ fileId: string }>();
  const navigate = useNavigate();

  const [file, setFile] = useState<FileRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [history, setHistory] = useState<ASRHistory[]>([]);
  const [selectedHistory, setSelectedHistory] = useState<ASRHistory | null>(null);
  const [parentFile, setParentFile] = useState<FileRecord | null>(null);
  const [recognizing, setRecognizing] = useState(false);
  const [recognizeProgress, setRecognizeProgress] = useState<ASRTaskProgress | null>(null);
  const [splitModalVisible, setSplitModalVisible] = useState(false);
  const [convertModalVisible, setConvertModalVisible] = useState(false);
  const [trimModalVisible, setTrimModalVisible] = useState(false);
  const [moveFileModalVisible, setMoveFileModalVisible] = useState(false);
  const [folders, setFolders] = useState<Folder[]>([]);

  useEffect(() => {
    if (fileId) {
      loadFileDetail();
    }
  }, [fileId]);

  const loadFileDetail = async () => {
    if (!fileId) return;

    setLoading(true);
    try {
      const fileData = await fileApi.get(fileId);
      setFile(fileData);

      if (fileData.parent_id) {
        try {
          const parent = await fileApi.get(fileData.parent_id);
          setParentFile(parent);
        } catch {
          setParentFile(null);
        }
      }

      // 只有当前文件是音频或视频时才有识别记录
      const isMedia = fileData.file_type === "audio" || fileData.file_type === "video"
        || fileData.mime_type?.startsWith("audio/") || fileData.mime_type?.startsWith("video/");
      if (isMedia) {
        const historyData = await historyApi.getByFile(fileId);
        setHistory(historyData);
      } else {
        setHistory([]);
      }
    } catch (error) {
      message.error("加载文件详情失败");
      navigate("/files");
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!fileId) return;

    try {
      await fileApi.delete(fileId);
      message.success("删除成功");
      if (parentFile) {
        navigate(`/files/${parentFile.id}`);
      } else {
        navigate("/files");
      }
    } catch (error) {
      message.error("删除失败");
    }
  };

  const handleDownload = () => {
    if (!file) return;
    const url = `${fileApi.getStreamUrl(file.id)}?download=true`;
    const a = document.createElement("a");
    a.href = url;
    a.download = file.original_filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    message.success("开始下载");
  };

  const handleRecognize = async () => {
    if (!fileId) return;
    setRecognizing(true);
    setRecognizeProgress(null);

    try {
      const result = await asrApi.recognizeFile(
        fileId,
        undefined,
        undefined,
        undefined,
        file?.file_type as "audio" | "video",
        (progress) => setRecognizeProgress(progress)
      );

      message.success(result.summary || "识别完成");
      if (result.warnings?.length) {
        message.warning(`部分分段失败：${result.warnings[0]}`);
      }

      loadFileDetail();
    } catch (error) {
      message.error("识别失败: " + (error as Error).message);
    } finally {
      setRecognizing(false);
      setRecognizeProgress(null);
    }
  };

  const openTrimModal = () => {
    setTrimModalVisible(true);
  };

  const openSplitModal = () => {
    setSplitModalVisible(true);
  };

  const openConvertModal = () => {
    setConvertModalVisible(true);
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

  const isVideoFile = (mimeType: string | undefined): boolean => {
    if (!mimeType) return false;
    return mimeType.startsWith("video/");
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
      dataIndex: "text",
      key: "text",
      ellipsis: true,
      render: (text: string) => {
        if (text == null || typeof text !== "string") return "-";
        return text.substring(0, 50) + (text.length > 50 ? "..." : "");
      },
    },
  ];

  if (loading) {
    return (
      <div className="flex justify-center items-center h-64">
        <Spin size="large" />
      </div>
    );
  }

  if (!file) {
    return <Empty description="文件不存在" />;
  }

  const recognizeTip = recognizeProgress
    ? `${recognizeProgress.message}，已用 ${Math.round(recognizeProgress.elapsed)} 秒`
    : "正在识别中…（首次识别要加载模型，约 1 分钟）";

  return (
    <Spin spinning={recognizing} tip={recognizeTip}>
      <div>
        <div className="mb-4 flex justify-between items-center">
          <Space>
            <Button icon={<ArrowLeftOutlined />} onClick={() => navigate("/files")}>
              返回文件列表
            </Button>
            {parentFile && (
              <Button onClick={() => navigate(`/files/${parentFile.id}`)}>
                返回原始文件: {parentFile.original_filename}
              </Button>
            )}
          </Space>
          <Space>
            {isPlayableMediaFile(file) && (
              <Button icon={<AudioOutlined />} onClick={handleRecognize}>
                识别
              </Button>
            )}
            <Button icon={<ScissorOutlined />} onClick={openTrimModal}>
              剪切
            </Button>
            <Button icon={<SwapOutlined />} onClick={openSplitModal}>
              拆分
            </Button>
            <Button icon={<SwapOutlined />} onClick={openConvertModal}>
              转换
            </Button>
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
            <Button icon={<DownloadOutlined />} onClick={handleDownload}>
              下载
            </Button>
            <Popconfirm
              title="确定删除此文件?"
              onConfirm={handleDelete}
              okText="确定"
              cancelText="取消"
            >
              <Button danger icon={<DeleteOutlined />}>
                删除
              </Button>
            </Popconfirm>
          </Space>
        </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2">
          <Card title="子文件信息">
            <Descriptions column={2} size="small">
              <Descriptions.Item label="文件名">{file.original_filename}</Descriptions.Item>
              <Descriptions.Item label="时长">{formatDuration(file.duration)}</Descriptions.Item>
              <Descriptions.Item label="大小">{formatSize(file.file_size)}</Descriptions.Item>
              <Descriptions.Item label="采样率">
                {file.sample_rate ? `${file.sample_rate} Hz` : "N/A"}
              </Descriptions.Item>
              <Descriptions.Item label="音质">
                {file.is_lossless === true
                  ? "无损"
                  : file.is_lossless === false
                    ? "有损"
                    : "未知"}
              </Descriptions.Item>
              <Descriptions.Item label="比特率">{file.bitrate || "N/A"}</Descriptions.Item>
              <Descriptions.Item label="创建时间">
                {new Date(file.created_at).toLocaleString()}
              </Descriptions.Item>
              {parentFile && (
                <Descriptions.Item label="原始文件">
                  <a onClick={() => navigate(`/files/${parentFile.id}`)}>
                    {parentFile.original_filename}
                  </a>
                </Descriptions.Item>
              )}
            </Descriptions>

            {isPlayableMediaFile(file) && (
              <>
                <Divider>{isVideoFile(file.mime_type) ? "视频预览" : "音频播放"}</Divider>
                {isVideoFile(file.mime_type) ? (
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
          </Card>
        </div>

        {isPlayableMediaFile(file) && (
        <Card title="识别记录" className="lg:col-span-1">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <HistoryOutlined />
              <Text strong>子文件识别记录</Text>
              {history.length > 0 && <span>({history.length})</span>}
            </div>

            {history.length > 0 ? (
              <Table
                columns={historyColumns}
                dataSource={history}
                rowKey="id"
                size="small"
                pagination={false}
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
                            const url = historyApi.getLyricsDownloadUrl(selectedHistory.id);
                            const a = document.createElement("a");
                            a.href = url;
                            a.download = selectedHistory.metadata?.lyrics_file as string;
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
                            const url = historyApi.getSubtitleDownloadUrl(selectedHistory.id);
                            const a = document.createElement("a");
                            a.href = url;
                            a.download = selectedHistory.metadata?.subtitle_file as string;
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

      <SplitModal
        open={splitModalVisible}
        fileId={fileId ?? null}
        onClose={() => setSplitModalVisible(false)}
        onDone={() => loadFileDetail()}
      />

      <ConvertModal
        open={convertModalVisible}
        fileId={fileId ?? null}
        onClose={() => setConvertModalVisible(false)}
        onDone={() => loadFileDetail()}
      />

      <TrimModal
        open={trimModalVisible}
        file={file}
        onClose={() => setTrimModalVisible(false)}
        onDone={() => loadFileDetail()}
      />

      <FolderPickerModal
        open={moveFileModalVisible}
        title="移动到文件夹"
        treeData={buildRootPickerNode(buildPickerTree(folders))}
        onCancel={() => setMoveFileModalVisible(false)}
        onPick={handleMoveFile}
      />
    </div>
    </Spin>
  );
}
