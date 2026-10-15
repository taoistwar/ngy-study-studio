import { Button, Card, List, Progress, Space, Tag, Tooltip, Typography } from "antd";
import { ReloadOutlined, SoundOutlined, WarningOutlined } from "@ant-design/icons";
import type { FileRecord } from "@/types";

const { Text } = Typography;

export interface TtsSegmentItem {
  index: number;
  text: string;
  chars: number;
  status: "pending" | "loading" | "success" | "error";
  /** 该段合成出来的音频文件（可为空表示还没合成） */
  file: FileRecord | null;
  error?: string;
  /** 当前段任务进度（0~100） */
  progress?: number;
  /** 当前段任务提示（如「正在合成第 1/1 段…」） */
  message?: string;
  /** 当前段已用时（秒） */
  elapsed?: number;
}

export interface TtsSegmentListProps {
  segments: TtsSegmentItem[];
  /** 有片段被重新生成过，整段音频已过期，需要手工重新合成 */
  stale: boolean;
  composing: boolean;
  /** 批量合成进行中：此时不允许单段重做 */
  busy: boolean;
  onRegenerate: (index: number) => void;
  onCompose: () => void;
  /** 由 fileId 取播放地址 */
  streamUrl: (fileId: string) => string;
}

const formatElapsed = (seconds: number) => {
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return mins > 0 ? `${mins} 分 ${secs} 秒` : `${secs} 秒`;
};

const statusTag = (status: TtsSegmentItem["status"]) => {
  if (status === "success") return <Tag color="success">已合成</Tag>;
  if (status === "loading") return <Tag color="processing">合成中</Tag>;
  if (status === "error") return <Tag color="error">失败</Tag>;
  return <Tag>待合成</Tag>;
};

/**
 * 长文本分段列表：列出后端切好的每段文本，逐段试听、逐段重新生成，
 * 片段有变动后由用户手工「合成整段音频」。
 */
export default function TtsSegmentList({
  segments,
  stale,
  composing,
  busy,
  onRegenerate,
  onCompose,
  streamUrl,
}: TtsSegmentListProps) {
  const readyCount = segments.filter((s) => s.status === "success" && s.file).length;
  const allReady = segments.length > 0 && readyCount === segments.length;

  return (
    <Card
      title={`文本分段（共 ${segments.length} 段，已合成 ${readyCount} 段）`}
      className="mb-6"
      extra={
        <Space wrap>
          {stale && (
            <Text type="warning" className="text-xs">
              <WarningOutlined /> 片段已重新生成，整段音频需重新合成
            </Text>
          )}
          <Tooltip title={allReady ? "把各段音频按顺序拼成整段" : "还有片段未合成"}>
            <Button
              type="primary"
              size="small"
              icon={<SoundOutlined />}
              loading={composing}
              disabled={!allReady || busy || composing}
              onClick={onCompose}
            >
              合成整段音频
            </Button>
          </Tooltip>
        </Space>
      }
    >
      <Text type="secondary" className="text-xs block mb-2">
        各段音频会随「合成整段音频」登记为整段音频的子文件，可单独试听、重做，也能在文件详情里逐段查看
      </Text>
      <List
        size="small"
        dataSource={segments}
        renderItem={(seg) => (
          <List.Item className="!block">
            <div className="flex items-start justify-between gap-4 flex-wrap">
              <div className="min-w-0 flex-1">
                <Space size={4} wrap>
                  <Tag color="blue">第 {seg.index + 1} 段</Tag>
                  <Text type="secondary" className="text-xs">
                    {seg.chars} 字
                  </Text>
                  {statusTag(seg.status)}
                </Space>
                <div className="mt-1 text-sm text-gray-700 whitespace-pre-wrap break-words">{seg.text}</div>
                {seg.status === "error" && seg.error && (
                  <Text type="danger" className="text-xs">
                    {seg.error}
                  </Text>
                )}
                {seg.status === "loading" && (
                  <div className="mt-1 max-w-sm">
                    <Progress percent={Math.round(seg.progress ?? 0)} size="small" status="active" />
                    <Text type="secondary" className="text-xs">
                      {seg.message || "正在合成…"}
                      {seg.elapsed != null ? ` · 已用时 ${formatElapsed(seg.elapsed)}` : ""}
                    </Text>
                  </div>
                )}
              </div>
              <div className="flex flex-col items-end gap-2 flex-shrink-0">
                {seg.file && (
                  <audio controls preload="none" src={streamUrl(seg.file.id)} className="w-64" />
                )}
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  disabled={busy || seg.status === "loading"}
                  onClick={() => onRegenerate(seg.index)}
                >
                  {seg.status === "success" ? "重新生成" : "生成"}
                </Button>
              </div>
            </div>
          </List.Item>
        )}
      />
    </Card>
  );
}
