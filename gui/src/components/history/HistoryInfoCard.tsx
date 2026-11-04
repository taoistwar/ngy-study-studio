import { Button, Card, Descriptions, Space, Tag } from "antd";
import { DownloadOutlined } from "@ant-design/icons";
import { historyApi } from "@/services/api";
import type { ASRHistory } from "@/types";
import { getFileCategory } from "./historyUtils";

interface HistoryInfoCardProps {
  record: ASRHistory;
}

const downloadViaAnchor = (url: string, filename: string) => {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
};

/** 历史详情里的识别信息卡与附加文件下载。 */
export function HistoryInfoCard({ record }: HistoryInfoCardProps) {
  const category = getFileCategory(record.file?.mime_type);
  const showAttachments =
    (category === "audio" && record.metadata?.lyrics_file) ||
    (category === "video" && record.metadata?.subtitle_file);

  return (
    <Card size="small" title="识别信息" className="mb-4">
      <Descriptions column={2} size="small">
        <Descriptions.Item label="识别时间">
          {new Date(record.created_at).toLocaleString()}
        </Descriptions.Item>
        <Descriptions.Item label="来源">
          <Tag color={record.source_type === "realtime" ? "green" : "blue"}>
            {record.source_type === "realtime" ? "录音" : "离线"}
          </Tag>
        </Descriptions.Item>
        <Descriptions.Item label="模型">{record.model_name}</Descriptions.Item>
        <Descriptions.Item label="语言">{record.language || "自动检测"}</Descriptions.Item>
      </Descriptions>

      {showAttachments && (
        <div className="mt-4 pt-4 border-t border-gray-200">
          <div className="text-sm text-gray-500 mb-2">附加文件:</div>
          <Space>
            <Button
              size="small"
              icon={<DownloadOutlined />}
              onClick={() =>
                downloadViaAnchor(
                  historyApi.getLyricsDownloadUrl(record.id),
                  record.metadata?.lyrics_file as string
                )
              }
            >
              下载歌词 (LRC)
            </Button>
            <Button
              size="small"
              icon={<DownloadOutlined />}
              onClick={() =>
                downloadViaAnchor(
                  historyApi.getSubtitleDownloadUrl(record.id),
                  record.metadata?.subtitle_file as string
                )
              }
            >
              下载字幕 (SRT)
            </Button>
          </Space>
        </div>
      )}
    </Card>
  );
}
