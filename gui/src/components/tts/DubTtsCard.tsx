import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Alert,
  Button,
  Card,
  Progress,
  Select,
  Slider,
  Spin,
  Typography,
} from "antd";
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  CustomerServiceOutlined,
  FileOutlined,
} from "@ant-design/icons";
import { fileApi, ttsApi, type TTSVoice, type TTSTaskProgress } from "@/services/api";
import FilePickerModal from "@/components/tts/FilePickerModal";
import FolderSelect from "@/components/tts/FolderSelect";
import {
  SPEED_MARKS,
  SPEED_MAX,
  SPEED_MIN,
  SPEED_STEP,
  useTtsLanguageOptions,
  voiceOptionLabel,
} from "@/components/tts/ttsOptions";
import type { FileRecord } from "@/types";

const { Paragraph, Text } = Typography;

type Status = "idle" | "loading" | "success" | "error";

const isSubtitleOrLyrics = (record: FileRecord) => {
  const name = (record.original_filename || "").toLowerCase();
  return name.endsWith(".srt") || name.endsWith(".lrc");
};

const formatDuration = (seconds: number | null) => {
  if (!seconds) return "-";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
};

const formatElapsed = (seconds: number) => {
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return mins > 0 ? `${mins} 分 ${secs} 秒` : `${secs} 秒`;
};

interface DubTtsCardProps {
  voices: TTSVoice[];
  voiceId: string;
  onVoiceChange: (voiceId: string) => void;
  language: string;
  onLanguageChange: (language: string) => void;
  speed: number;
  onSpeedChange: (speed: number) => void;
  folderId: string | null;
  onFolderChange: (folderId: string | null) => void;
}

/** 字幕/歌词配音：按每行起始时间对齐生成一条配音音频 */
export default function DubTtsCard({
  voices,
  voiceId,
  onVoiceChange,
  language,
  onLanguageChange,
  speed,
  onSpeedChange,
  folderId,
  onFolderChange,
}: DubTtsCardProps) {
  const navigate = useNavigate();
  const languageOptions = useTtsLanguageOptions();

  const [dubFile, setDubFile] = useState<FileRecord | null>(null);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [status, setStatus] = useState<Status>("idle");
  const [result, setResult] = useState<FileRecord | null>(null);
  const [error, setError] = useState("");
  const [taskProgress, setTaskProgress] = useState<TTSTaskProgress | null>(null);

  const handleSubmit = async () => {
    if (!dubFile) {
      setError("请选择字幕文件 (.srt) 或歌词文件 (.lrc)");
      setStatus("error");
      return;
    }
    const name = (dubFile.original_filename || "").toLowerCase();
    if (!name.endsWith(".srt") && !name.endsWith(".lrc")) {
      setError("请选择 .srt 字幕文件或 .lrc 歌词文件");
      setStatus("error");
      return;
    }
    setStatus("loading");
    setResult(null);
    setError("");
    setTaskProgress(null);
    try {
      const fileRecord = await ttsApi.dub(
        {
          subtitle_file_id: name.endsWith(".srt") ? dubFile.id : undefined,
          lyrics_file_id: name.endsWith(".lrc") ? dubFile.id : undefined,
          voice_id: voiceId,
          language,
          speed,
          folder_id: folderId || undefined,
        },
        setTaskProgress
      );
      setResult(fileRecord);
      setStatus("success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "配音合成失败";
      setError(msg);
      setStatus("error");
    }
  };

  const handleReset = () => {
    setStatus("idle");
    setResult(null);
    setError("");
    setTaskProgress(null);
  };

  return (
    <>
      <Card className="mb-6">
        <Paragraph type="secondary" className="mb-4">
          选择字幕 (.srt) 或歌词 (.lrc) 文件，再选择音色，将按每行开始时间生成配音并合成一条音频。
        </Paragraph>
        <div className="mb-4">
          <label className="block mb-2 font-medium">字幕/歌词文件</label>
          <Button type="default" icon={<FileOutlined />} onClick={() => setFilePickerOpen(true)}>
            {dubFile ? dubFile.original_filename : "选择字幕或歌词文件 (.srt / .lrc)"}
          </Button>
        </div>

        <div className="mb-4">
          <label className="block mb-2 font-medium">音色</label>
          <Select
            value={voiceId}
            onChange={onVoiceChange}
            options={voices.map((voice) => ({ value: voice.id, label: voiceOptionLabel(voice) }))}
            className="w-full max-w-md"
          />
        </div>

        <div className="mb-4">
          <label className="block mb-2 font-medium">语言</label>
          <Select
            value={language}
            onChange={onLanguageChange}
            options={languageOptions}
            className="w-full max-w-xs"
          />
        </div>

        <div className="mb-4">
          <label className="block mb-2 font-medium">
            语速 <Text type="secondary">{speed.toFixed(2)}x</Text>
          </label>
          <div className="max-w-xs">
            <Slider
              value={speed}
              onChange={onSpeedChange}
              min={SPEED_MIN}
              max={SPEED_MAX}
              step={SPEED_STEP}
              marks={SPEED_MARKS}
              tooltip={{ formatter: (value) => (value == null ? "" : `${value.toFixed(2)}x`) }}
            />
          </div>
          <div className="text-gray-400 text-xs">
            小于 1 变慢，大于 1 变快（变速保持音高不变）；每行按起始时间对齐，语速变化不影响行位置
          </div>
        </div>

        <div className="mb-4">
          <FolderSelect value={folderId} onChange={onFolderChange} />
        </div>

        <div className="flex gap-2 mt-4">
          <Button
            type="primary"
            size="large"
            icon={<CustomerServiceOutlined />}
            loading={status === "loading"}
            onClick={handleSubmit}
            disabled={status === "loading" || !dubFile}
          >
            生成配音
          </Button>
          {(status === "success" || status === "error") && (
            <Button size="large" onClick={handleReset}>
              重新生成
            </Button>
          )}
        </div>
      </Card>

      <Card title="生成结果">
        <Spin spinning={status === "loading"} tip="正在合成语音，请稍候...">
          <div className="min-h-[200px]">
            {status === "idle" && !result && !error && (
              <div className="text-center text-gray-400 py-12">生成结果将在此显示</div>
            )}

            {status === "loading" && (
              <div className="text-center text-gray-400 py-12">
                {taskProgress ? (
                  <div className="max-w-md mx-auto text-left">
                    <div className="mb-2 text-gray-600">{taskProgress.message}</div>
                    <Progress percent={Math.round(taskProgress.progress)} status="active" size="small" />
                    <div className="text-xs mt-2">
                      已用时 {formatElapsed(taskProgress.elapsed)}
                      {taskProgress.total > 1 && ` · 已完成 ${taskProgress.done}/${taskProgress.total}`}
                      ；长文本或整篇字幕单次可能十几分钟，可先离开本页，完成后回来查看结果
                    </div>
                  </div>
                ) : (
                  "正在合成语音..."
                )}
              </div>
            )}

            {status === "success" && result && (
              <div>
                <Alert
                  message="合成完成"
                  type="success"
                  icon={<CheckCircleOutlined />}
                  showIcon
                  className="mb-4"
                />
                <div className="mb-4">
                  <Text strong className="block mb-2">
                    生成文件: {result.original_filename}
                  </Text>
                  {result.duration != null && (
                    <Text type="secondary" className="block mb-2">
                      时长: {formatDuration(result.duration)}
                    </Text>
                  )}
                </div>
                <div className="mb-4">
                  <audio controls src={fileApi.getStreamUrl(result.id)} className="w-full max-w-md" />
                </div>
                <div className="flex gap-2 flex-wrap">
                  <Button type="primary" onClick={() => navigate(`/files/${result.id}`)}>
                    查看文件详情
                  </Button>
                  <Button
                    onClick={() => {
                      window.open(fileApi.getStreamUrl(result.id) + "?download=true", "_blank");
                    }}
                  >
                    下载
                  </Button>
                </div>
              </div>
            )}

            {status === "error" && error && (
              <Alert
                message="合成失败"
                description={error}
                type="error"
                icon={<CloseCircleOutlined />}
                showIcon
                className="mb-4"
              />
            )}
          </div>
        </Spin>
      </Card>

      <FilePickerModal
        open={filePickerOpen}
        title="选择字幕或歌词文件 (.srt / .lrc)"
        accept={isSubtitleOrLyrics}
        onCancel={() => setFilePickerOpen(false)}
        onOk={(record) => {
          setDubFile(record);
          setFilePickerOpen(false);
        }}
      />
    </>
  );
}
