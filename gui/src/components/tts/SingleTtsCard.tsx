import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Card, Checkbox, Input, Modal, Select, Slider, Typography, message } from "antd";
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

const { Text } = Typography;
const { TextArea } = Input;

const isAudioOrVideo = (record: FileRecord) => record.file_type === "audio" || record.file_type === "video";

interface SingleTtsCardProps {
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

/** 单句 TTS：提交后生成「合成记录 + 片段任务」，进度在合成记录页查看 */
export default function SingleTtsCard({
  voices,
  voiceId,
  onVoiceChange,
  language,
  onLanguageChange,
  speed,
  onSpeedChange,
  folderId,
  onFolderChange,
}: SingleTtsCardProps) {
  const navigate = useNavigate();
  const languageOptions = useTtsLanguageOptions();

  const [text, setText] = useState("");
  const [linkAsChild, setLinkAsChild] = useState(false);
  const [parentId, setParentId] = useState<string | null>(null);
  const [parentFile, setParentFile] = useState<FileRecord | null>(null);
  const [parentPickerOpen, setParentPickerOpen] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  // 单句合成提交后留在本页（便于连续提交多篇），用这个状态给出「查看进度」入口
  const [submittedRecord, setSubmittedRecord] = useState<{ id: string; total: number } | null>(null);
  // 生成语音前必须让用户给这条合成记录起个名称，避免用正文当标题难以区分
  const [titleModalVisible, setTitleModalVisible] = useState(false);
  const [recordTitle, setRecordTitle] = useState("");

  /** 点击「生成语音」先做参数校验，通过后打开名称输入弹窗。 */
  const handleOpenTitleModal = () => {
    if (!text.trim()) {
      setError("请输入要合成的文本");
      return;
    }
    if (linkAsChild && !parentId) {
      setError("已勾选「关联为子文件」，请先选择父文件");
      return;
    }
    setError("");
    setRecordTitle("");
    setTitleModalVisible(true);
  };

  /** 名称必填：为空时保持弹窗打开并提示，确认后再真正提交。 */
  const handleConfirmTitle = () => {
    const title = recordTitle.trim();
    if (!title) {
      message.warning("请输入合成记录名称");
      return;
    }
    setTitleModalVisible(false);
    void handleGenerate(title);
  };

  /**
   * 提交离线合成：后端创建「合成记录」并按 ~100 字拆成片段任务排队执行。
   * 页面不等待合成完成，进度在合成记录页看，刷新/重启后仍能继续。
   */
  const handleGenerate = async (title: string) => {
    setSubmitting(true);
    setError("");
    setSubmittedRecord(null);
    try {
      const record = await ttsRecordApi.create({
        text: text.trim(),
        title,
        voice_id: voiceId,
        language,
        speed,
        folder_id: folderId || undefined,
        parent_id: linkAsChild ? parentId || undefined : undefined,
        link_as_child: linkAsChild,
      });
      setSubmittedRecord({ id: record.id, total: record.total });
      setText("");
      setRecordTitle("");
      message.success(`已提交合成任务（共 ${record.total} 段），片段会排队合成`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "提交合成任务失败";
      setError(msg);
      message.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card className="mb-6">
      <div className="mb-4">
        <label className="block mb-2 font-medium">输入文本</label>
        <TextArea
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="输入要合成的文本..."
          rows={5}
          className="w-full"
        />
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
        <div className="text-gray-400 text-xs">小于 1 变慢，大于 1 变快（变速保持音高不变）</div>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-4">
        <FolderSelect value={folderId} onChange={onFolderChange} />
        <Checkbox checked={linkAsChild} onChange={(event) => setLinkAsChild(event.target.checked)}>
          关联为子文件
        </Checkbox>
        {linkAsChild && (
          <Button type="default" icon={<FileOutlined />} onClick={() => setParentPickerOpen(true)}>
            {parentFile ? parentFile.original_filename : "选择父文件"}
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 mt-4">
        <Button
          type="primary"
          size="large"
          icon={<CustomerServiceOutlined />}
          loading={submitting}
          onClick={handleOpenTitleModal}
          disabled={submitting}
        >
          生成语音
        </Button>
        <Button size="large" onClick={() => navigate("/tts-records")}>
          合成记录
        </Button>
      </div>
      <div className="text-gray-400 text-xs mt-2">
        提交后按约 100 字拆成多个片段任务排队合成。可在「合成记录」页查看进度、重做单段或重新拼接，
        刷新页面或重启服务都不会丢。
      </div>
      {error && <Alert type="error" showIcon message={error} className="mt-3" />}
      {submittedRecord && (
        <Alert
          type="success"
          showIcon
          className="mt-3"
          message={`已提交合成任务（共 ${submittedRecord.total} 段）`}
          description="片段会按顺序排队合成，全部完成后自动拼成整段音频。可以继续提交下一篇，任务会排队执行。"
          action={
            <Button size="small" type="primary" onClick={() => navigate(`/tts-records/${submittedRecord.id}`)}>
              查看进度
            </Button>
          }
        />
      )}

      <Modal
        title="给这条语音起个名称"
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
            placeholder="例如：第一章 导论"
            maxLength={100}
            showCount
            autoFocus
          />
          <div className="text-gray-400 text-xs mt-2">
            名称用于在「合成记录」里区分这条语音，之后也可以修改。
          </div>
        </div>
      </Modal>

      <FilePickerModal
        open={parentPickerOpen}
        title="选择父文件（音频/视频）"
        accept={isAudioOrVideo}
        onCancel={() => setParentPickerOpen(false)}
        onOk={(record) => {
          setParentId(record.id);
          setParentFile(record);
          setParentPickerOpen(false);
        }}
      />
    </Card>
  );
}
