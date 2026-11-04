import { Button, Card, Descriptions, Divider, Empty, Space, Spin, Typography, message } from "antd";
import { EditOutlined } from "@ant-design/icons";
import { fileApi } from "@/services/api";
import type { FileRecord } from "@/types";
import { isPlayableMediaFile, isSubtitleOrLyricsFile, isVideoFile } from "@/utils/fileKind";
import { formatDuration, formatSize } from "@/utils/format";

const { Text } = Typography;

interface FileInfoPanelProps {
  file: FileRecord;
  /** 字幕/歌词内容行；null 表示还在加载 */
  subtitleLyricsLines: { time: number; text: string }[] | null;
  onEditDescription: () => void;
}

/** 详情页左侧的原始文件信息卡：基础字段、音视频参数、预览与文本内容。 */
export function FileInfoPanel({ file, subtitleLyricsLines, onEditDescription }: FileInfoPanelProps) {
  const isVideo = isVideoFile(file.mime_type, file.file_type);

  return (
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
            <Button type="link" size="small" icon={<EditOutlined />} onClick={onEditDescription}>
              编辑
            </Button>
          </Space>
        </Descriptions.Item>
      </Descriptions>

      {isVideo && (
        <>
          <Divider>视频信息</Divider>
          <Descriptions column={2} size="small">
            <Descriptions.Item label="分辨率">
              {file.video_width && file.video_height ? `${file.video_width} × ${file.video_height}` : "N/A"}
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

      {!isVideo && (file.file_type === "audio" || file.mime_type?.startsWith("audio/")) && (
        <>
          <Divider>音频信息</Divider>
          <Descriptions column={2} size="small">
            <Descriptions.Item label="采样率">
              {file.sample_rate ? `${file.sample_rate} Hz` : "N/A"}
            </Descriptions.Item>
            <Descriptions.Item label="声道数">{file.channels || "N/A"}</Descriptions.Item>
            <Descriptions.Item label="音质">
              {file.is_lossless === true ? "无损" : file.is_lossless === false ? "有损" : "未知"}
            </Descriptions.Item>
            <Descriptions.Item label="比特率">{file.bitrate || "N/A"}</Descriptions.Item>
          </Descriptions>
        </>
      )}

      {isPlayableMediaFile(file) && (
        <>
          <Divider>{isVideo ? "视频预览" : "音频播放"}</Divider>
          {isVideo ? (
            <video
              controls
              crossOrigin="anonymous"
              src={fileApi.getStreamUrl(file.id)}
              className="w-full max-h-96"
              onError={() => message.error("视频播放失败，可能是编码格式不受浏览器支持")}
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
  );
}
