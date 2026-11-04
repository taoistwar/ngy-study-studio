import {
  Alert,
  Button,
  Card,
  Collapse,
  Input,
  Progress,
  Spin,
  Tag,
  Typography,
} from "antd";
import { CheckCircleOutlined, CloseCircleOutlined, FileOutlined } from "@ant-design/icons";
import { fileApi, type ASRTaskProgress } from "@/services/api";
import type { LongAudioASRResult, SegmentResult } from "@/types";

const { Text } = Typography;
const { TextArea } = Input;
const { Panel } = Collapse;

type Status = "idle" | "loading" | "success" | "error";

interface RecognitionResultCardProps {
  status: Status;
  result: LongAudioASRResult | null;
  error: string | null;
  progress: ASRTaskProgress | null;
}

/** 离线识别页的结果区：进度、成功结果与生成文件、失败提示。 */
export function RecognitionResultCard({ status, result, error, progress }: RecognitionResultCardProps) {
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

  );
}
