import type { Ref } from "react";
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Progress,
  Slider,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import {
  DownloadOutlined,
  EditOutlined,
  LoadingOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  SoundOutlined,
  StepBackwardOutlined,
  StepForwardOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import type { FileRecord } from "@/types";
import {
  formatDuration,
  formatFileSize,
  formatLrcTime,
  getFileCategory,
  getFileTypeIcon,
  type AudioState,
  type LyricLine,
} from "./historyUtils";

const { Text } = Typography;

interface HistoryMediaPanelProps {
  file: FileRecord;
  fileLoadError: string | null;
  onRetry: () => void;
  audioState: AudioState;
  onPlayPause: () => void;
  onSeek: (value: number) => void;
  onVolumeChange: (value: number) => void;
  onSkip: (seconds: number) => void;
  onDownload: () => void;
  videoSrc: string | null;
  videoRef: Ref<HTMLVideoElement>;
  onVideoLoadedMetadata: () => void;
  onVideoTimeUpdate: () => void;
  onVideoEnded: () => void;
  onVideoError: () => void;
  lyrics: LyricLine[];
  currentLyricIndex: number;
  subtitles: LyricLine[];
  currentSubtitleIndex: number;
  /** 点歌词/字幕行跳转播放位置 */
  onSeekToTime: (time: number) => void;
  onEditLyric: (line: LyricLine, index: number) => void;
  onEditSubtitle: (line: LyricLine, index: number) => void;
}

/** 历史详情顶部：原始文件信息 + 音频/视频播放器 + 歌词/字幕同步。 */
export function HistoryMediaPanel(props: HistoryMediaPanelProps) {
  const {
    file,
    fileLoadError,
    onRetry,
    audioState,
    onPlayPause,
    onSeek,
    onVolumeChange,
    onSkip,
    onDownload,
    videoSrc,
    videoRef,
    onVideoLoadedMetadata,
    onVideoTimeUpdate,
    onVideoEnded,
    onVideoError,
    lyrics,
    currentLyricIndex,
    subtitles,
    currentSubtitleIndex,
    onSeekToTime,
    onEditLyric,
    onEditSubtitle,
  } = props;

  const category = getFileCategory(file.mime_type);

  const transportControls = (
    <div className="space-y-4">
      <div className="flex items-center gap-4">
        <Button
          type="primary"
          size="large"
          icon={audioState.isPlaying ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
          onClick={onPlayPause}
          disabled={audioState.duration === 0}
        >
          {audioState.isPlaying ? "暂停" : "播放"}
        </Button>

        <Tooltip title="后退5秒">
          <Button
            icon={<StepBackwardOutlined />}
            onClick={() => onSkip(-5)}
            disabled={audioState.duration === 0}
          />
        </Tooltip>

        <Tooltip title="前进5秒">
          <Button
            icon={<StepForwardOutlined />}
            onClick={() => onSkip(5)}
            disabled={audioState.duration === 0}
          />
        </Tooltip>

        <div className="flex-1">
          <Slider
            value={audioState.currentTime}
            max={audioState.duration || 100}
            onChange={onSeek}
            tooltip={{ formatter: (value) => formatDuration(value || 0) }}
            disabled={audioState.duration === 0}
          />
        </div>

        <Text className="text-gray-500 whitespace-nowrap">
          {formatDuration(audioState.currentTime)} / {formatDuration(audioState.duration)}
        </Text>
      </div>

      <div className="flex items-center gap-4">
        <SoundOutlined />
        <Slider
          style={{ width: 120 }}
          value={audioState.volume * 100}
          onChange={onVolumeChange}
          tooltip={{ formatter: (value) => `${value}%` }}
        />
        <Button icon={<DownloadOutlined />} onClick={onDownload} disabled={!file}>
          下载
        </Button>
      </div>

      <Progress
        percent={audioState.duration > 0 ? (audioState.currentTime / audioState.duration) * 100 : 0}
        showInfo={false}
        strokeColor="#1890ff"
      />
    </div>
  );

  const syncList = (
    lines: LyricLine[],
    activeIndex: number,
    title: string,
    onEdit: (line: LyricLine, index: number) => void
  ) => (
    <div className="mt-4 p-4 bg-gray-50 rounded-lg max-h-48 overflow-y-auto">
      <div className="text-sm font-medium text-gray-500 mb-2">{title}</div>
      {lines.map((line, index) => (
        <div
          key={index}
          className={`group py-1 px-2 rounded cursor-pointer flex items-center gap-2 ${
            activeIndex === index
              ? "bg-blue-100 text-blue-700 font-medium"
              : "text-gray-600 hover:bg-gray-100"
          }`}
          onClick={() => onSeekToTime(line.time)}
        >
          <span className="text-xs text-gray-400 w-16 flex-shrink-0">
            {formatLrcTime(line.time)}
          </span>
          <span className="flex-1">{line.text}</span>
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            className="opacity-0 group-hover:opacity-100 transition-opacity"
            onClick={(e) => {
              e.stopPropagation();
              onEdit(line, index);
            }}
          />
        </div>
      ))}
    </div>
  );

  return (
    <Card
      size="small"
      title={
        <Space>
          {getFileTypeIcon(file.mime_type)}
          <span>原始文件信息</span>
        </Space>
      }
      className="mb-4"
    >
      <Descriptions column={2} size="small" bordered>
        <Descriptions.Item label="文件名" span={2}>
          {file.original_filename || "-"}
        </Descriptions.Item>
        <Descriptions.Item label="文件类型">
          <Tag color="blue">{file.mime_type || "未知"}</Tag>
        </Descriptions.Item>
        <Descriptions.Item label="文件大小">{formatFileSize(file.file_size || 0)}</Descriptions.Item>
        <Descriptions.Item label="时长">{formatDuration(file.duration)}</Descriptions.Item>
        <Descriptions.Item label="采样率">
          {file.sample_rate ? `${file.sample_rate} Hz` : "-"}
        </Descriptions.Item>
        <Descriptions.Item label="声道数">{file.channels || "-"}</Descriptions.Item>
        <Descriptions.Item label="音质类型">
          {file.is_lossless !== null ? (
            <Tag color={file.is_lossless ? "green" : "orange"}>
              {file.is_lossless ? "无损" : "有损"}
            </Tag>
          ) : (
            "-"
          )}
        </Descriptions.Item>
        <Descriptions.Item label="比特率" span={2}>
          {file.bitrate || "-"}
        </Descriptions.Item>
        <Descriptions.Item label="上传时间" span={2}>
          {file.created_at ? new Date(file.created_at).toLocaleString() : "-"}
        </Descriptions.Item>
      </Descriptions>

      {fileLoadError ? (
        <Alert
          type="error"
          message="文件加载失败"
          description={fileLoadError}
          showIcon
          icon={<WarningOutlined />}
          className="mt-4"
          action={
            <Button size="small" onClick={onRetry}>
              重试
            </Button>
          }
        />
      ) : (
        category !== "other" && (
          <div className="mt-4">
            {category === "audio" && audioState.isLoading && (
              <div className="flex flex-col items-center justify-center py-8">
                <Spin indicator={<LoadingOutlined style={{ fontSize: 48 }} spin />} />
                <Text className="mt-4">正在加载媒体文件...</Text>
              </div>
            )}

            {category === "audio" && !audioState.isLoading && transportControls}

            {category === "video" && (
              <div className="space-y-4">
                <div className="bg-black rounded-lg overflow-hidden">
                  <video
                    key={videoSrc || "empty"}
                    ref={videoRef}
                    src={videoSrc || undefined}
                    className="w-full max-h-64"
                    controls={false}
                    preload="metadata"
                    onLoadedMetadata={onVideoLoadedMetadata}
                    onTimeUpdate={onVideoTimeUpdate}
                    onEnded={onVideoEnded}
                    onError={onVideoError}
                  />
                </div>
                {transportControls}
              </div>
            )}

            {category === "audio" &&
              lyrics.length > 0 &&
              syncList(lyrics, currentLyricIndex, "歌词同步", onEditLyric)}

            {category === "video" &&
              subtitles.length > 0 &&
              syncList(subtitles, currentSubtitleIndex, "字幕同步", onEditSubtitle)}
          </div>
        )
      )}

      {category === "other" && (
        <div className="text-center py-4 mt-4">
          <Text type="secondary">该文件类型不支持预览</Text>
          <div className="mt-4">
            <Button type="primary" icon={<DownloadOutlined />} onClick={onDownload}>
              下载文件
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
