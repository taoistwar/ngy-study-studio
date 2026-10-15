import { useState, useEffect, useRef } from "react";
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
  Modal,
  Slider,
  Select,
  InputNumber,
  Row,
  Col,
  Tree,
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
  FolderOutlined,
} from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { fileApi, historyApi, asrApi, type ASRTaskProgress, type Folder } from "@/services/api";
import type { FileRecord, ASRHistory } from "@/types";
import Waveform from "@/components/Waveform";
import { formatTime } from "@/utils/audio";

const { Text } = Typography;

const AUDIO_FORMATS = {
  MP3: { description: "MP3 - 通用格式，体积小" },
  WAV: { description: "WAV - 无损，体积大" },
  FLAC: { description: "FLAC - 无损压缩" },
  OGG: { description: "OGG - 开源格式" },
};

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
  const [moveFileModalVisible, setMoveFileModalVisible] = useState(false);
  const [folders, setFolders] = useState<Folder[]>([]);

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

  const openTrimModal = async () => {
    if (!file || !fileId) return;
    setTrimStartTime(0);
    setTrimEndTime(file.duration || 0);
    setTrimModalVisible(true);
    setAudioBuffer(null);

    try {
      const url = fileApi.getStreamUrl(fileId);
      const response = await fetch(url);
      const arrayBuffer = await response.arrayBuffer();

      if (audioContextRef.current) {
        const buffer = await audioContextRef.current.decodeAudioData(arrayBuffer);
        setAudioBuffer(buffer);
      }
    } catch (error) {
      console.error("Failed to load audio for waveform:", error);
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
        title="剪切音频"
        open={trimModalVisible}
        onOk={handleTrim}
        onCancel={() => setTrimModalVisible(false)}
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

            <Divider>音频预览</Divider>
            <audio controls src={fileApi.getStreamUrl(file.id)} className="w-full" />

            <Divider>选择片段</Divider>
            <div className="space-y-4">
              {audioBuffer ? (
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
    </div>
    </Spin>
  );
}
