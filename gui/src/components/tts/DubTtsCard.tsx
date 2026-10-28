import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Card, Input, Modal, Select, Slider, Typography, message } from "antd";
import { CustomerServiceOutlined, FileOutlined } from "@ant-design/icons";
import { ttsRecordApi, type TTSVoice } from "@/services/api";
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

const isSubtitleOrLyrics = (record: FileRecord) => {
  const name = (record.original_filename || "").toLowerCase();
  return name.endsWith(".srt") || name.endsWith(".lrc");
};

/** 去掉扩展名的文件名，用作配音记录的默认名称 */
const defaultTitle = (record: FileRecord) => {
  const name = record.original_filename || "";
  const stem = name.replace(/\.[^.]+$/, "");
  return `${stem || "字幕"} 配音`;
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

/** 字幕/歌词配音：和单句 TTS 一样提交「合成记录 + 每行一个片段任务」，进度在合成记录页看 */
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
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  // 提交后留在本页便于继续配音下一篇，用这个状态给出「查看进度」入口
  const [submittedRecord, setSubmittedRecord] = useState<{ id: string; total: number } | null>(null);
  const [titleModalVisible, setTitleModalVisible] = useState(false);
  const [recordTitle, setRecordTitle] = useState("");

  /** 点击「生成配音」先校验文件，通过后打开名称输入弹窗（默认用源文件名） */
  const handleOpenTitleModal = () => {
    if (!dubFile) {
      setError("请选择字幕文件 (.srt) 或歌词文件 (.lrc)");
      return;
    }
    if (!isSubtitleOrLyrics(dubFile)) {
      setError("请选择 .srt 字幕文件或 .lrc 歌词文件");
      return;
    }
    setError("");
    setRecordTitle(defaultTitle(dubFile));
    setTitleModalVisible(true);
  };

  const handleConfirmTitle = () => {
    const title = recordTitle.trim();
    if (!title) {
      message.warning("请输入配音记录名称");
      return;
    }
    setTitleModalVisible(false);
    void handleSubmit(title);
  };

  /**
   * 提交配音：后端把字幕/歌词按行拆成片段任务排队合成，
   * 全部完成后按每行起始时间混成整段配音音频。
   */
  const handleSubmit = async (title: string) => {
    if (!dubFile) return;
    const name = (dubFile.original_filename || "").toLowerCase();
    setSubmitting(true);
    setError("");
    setSubmittedRecord(null);
    try {
      const record = await ttsRecordApi.createDub({
        subtitle_file_id: name.endsWith(".srt") ? dubFile.id : undefined,
        lyrics_file_id: name.endsWith(".lrc") ? dubFile.id : undefined,
        title,
        voice_id: voiceId,
        language,
        speed,
        folder_id: folderId || undefined,
      });
      setSubmittedRecord({ id: record.id, total: record.total });
      message.success(`已提交配音任务（共 ${record.total} 行），各行会排队合成`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "提交配音任务失败";
      setError(msg);
      message.error(msg);
    } finally {
      setSubmitting(false);
    }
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

        <div className="flex flex-wrap items-center gap-2 mt-4">
          <Button
            type="primary"
            size="large"
            icon={<CustomerServiceOutlined />}
            loading={submitting}
            onClick={handleOpenTitleModal}
            disabled={submitting || !dubFile}
          >
            生成配音
          </Button>
          <Button size="large" onClick={() => navigate("/tts-records")}>
            合成记录
          </Button>
        </div>
        <div className="text-gray-400 text-xs mt-2">
          每行拆成一个片段任务排队合成，全部完成后按起始时间自动混成整段配音。
          可在「合成记录」页查看进度、重做单行，刷新页面或重启服务都不会丢。
        </div>
        {error && <Alert type="error" showIcon message={error} className="mt-3" />}
        {submittedRecord && (
          <Alert
            type="success"
            showIcon
            className="mt-3"
            message={`已提交配音任务（共 ${submittedRecord.total} 行）`}
            description="各行会按顺序排队合成，全部完成后自动按时间轴混成整段配音音频。可以继续提交下一篇，任务会排队执行。"
            action={
              <Button size="small" type="primary" onClick={() => navigate(`/tts-records/${submittedRecord.id}`)}>
                查看进度
              </Button>
            }
          />
        )}
      </Card>

      <Modal
        title="给这条配音起个名称"
        open={titleModalVisible}
        onCancel={() => setTitleModalVisible(false)}
        onOk={handleConfirmTitle}
        okText="开始生成"
        cancelText="取消"
        confirmLoading={submitting}
        width={420}
      >
        <div className="py-2">
          <Input
            value={recordTitle}
            onChange={(event) => setRecordTitle(event.target.value)}
            onPressEnter={handleConfirmTitle}
            placeholder="例如：第一集 配音"
            maxLength={100}
            showCount
            autoFocus
          />
          <div className="text-gray-400 text-xs mt-2">
            名称用于在「合成记录」里区分这条配音，之后也可以修改。
          </div>
        </div>
      </Modal>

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
