import { useState } from "react";
import { Modal, Radio, Select, Slider, Typography, message } from "antd";
import { asrApi, type ASRTaskProgress } from "@/services/api";
import type { FileRecord, LongAudioASRResult } from "@/types";

const { Text } = Typography;

const MODEL_OPTIONS = [{ value: "Qwen3-ASR-1.7B", label: "Qwen3-ASR-1.7B (推荐)" }];

/** 超过这个时长且还没有拆分子文件的音频，先按静音拆分再识别 */
const LONG_FILE_SECONDS = 600;

interface RecognizeModalProps {
  open: boolean;
  file: FileRecord | null;
  onClose: () => void;
  /** 识别进度上报给页面，用于表格上方的加载提示 */
  onProgress: (progress: ASRTaskProgress | null) => void;
  /** 识别开始/结束，页面据此显示遮罩 */
  onBusyChange: (busy: boolean) => void;
  /** 识别成功后由页面刷新列表 */
  onDone: () => void;
  /** 由调用方判定的长文件，优先于内部按 600 秒推断 */
  forceLongFile?: boolean;
  /** 生成选项的初始值，不同页面默认值不同 */
  defaultGenerate?: { lyrics?: boolean; subtitle?: boolean; text?: boolean };
  /** 自定义识别成功后的提示；不传则用默认的 summary 提示 */
  onRecognized?: (result: LongAudioASRResult) => void;
}

/** 单文件语音识别：选模型、选产出文件类型，长音频可自动拆分。 */
export function RecognizeModal({
  open,
  file,
  onClose,
  onProgress,
  onBusyChange,
  onDone,
  forceLongFile,
  defaultGenerate,
  onRecognized,
}: RecognizeModalProps) {
  const [model, setModel] = useState("Qwen3-ASR-1.7B");
  const [generateLyrics, setGenerateLyrics] = useState(defaultGenerate?.lyrics ?? true);
  const [generateSubtitle, setGenerateSubtitle] = useState(defaultGenerate?.subtitle ?? false);
  const [generateText, setGenerateText] = useState(defaultGenerate?.text ?? true);
  const [maxSplitDuration, setMaxSplitDuration] = useState(300);
  const [submitting, setSubmitting] = useState(false);

  const isLongFile =
    forceLongFile ??
    ((file?.children_count ?? 0) === 0 && (file?.duration ?? 0) > LONG_FILE_SECONDS);

  const handleConfirm = async () => {
    if (!file) return;

    setSubmitting(true);
    onProgress(null);
    onClose();
    onBusyChange(true);

    try {
      const maxSplit = isLongFile ? maxSplitDuration : undefined;
      const result = await asrApi.recognizeFile(
        file.id,
        model,
        maxSplit,
        { generateLyrics, generateSubtitle, generateText },
        file.file_type as "audio" | "video",
        (progress) => onProgress(progress),
      );

      if (onRecognized) onRecognized(result);
      else message.success(result.summary || "识别完成");
      onDone();
    } catch (err) {
      message.error("识别失败: " + (err as Error).message);
    } finally {
      setSubmitting(false);
      onBusyChange(false);
      onProgress(null);
    }
  };

  return (
    <Modal
      title="语音识别"
      open={open}
      onCancel={onClose}
      onOk={handleConfirm}
      confirmLoading={submitting}
      okText="开始识别"
      cancelText="取消"
      destroyOnClose
    >
      <div className="space-y-4">
        <div>
          <label className="block mb-2 font-medium">选择模型</label>
          <Select
            value={model}
            onChange={setModel}
            options={MODEL_OPTIONS}
            className="w-full max-w-xs"
          />
        </div>

        <div>
          <label className="block mb-2 font-medium">生成选项</label>
          <div className="flex flex-wrap gap-4">
            <Radio.Group value={generateLyrics} onChange={(e) => setGenerateLyrics(e.target.value)}>
              <Radio.Button value={true}>生成歌词文件 (.lrc)</Radio.Button>
              <Radio.Button value={false}>不生成歌词</Radio.Button>
            </Radio.Group>
            <Radio.Group
              value={generateSubtitle}
              onChange={(e) => setGenerateSubtitle(e.target.value)}
            >
              <Radio.Button value={true}>生成字幕文件 (.srt)</Radio.Button>
              <Radio.Button value={false}>不生成字幕</Radio.Button>
            </Radio.Group>
            <Radio.Group value={generateText} onChange={(e) => setGenerateText(e.target.value)}>
              <Radio.Button value={true}>生成纯文本文件 (.txt)</Radio.Button>
              <Radio.Button value={false}>不生成文本</Radio.Button>
            </Radio.Group>
          </div>
        </div>

        {isLongFile && (
          <div>
            <label className="block mb-2 font-medium">最大分段时长（秒）</label>
            <div className="flex items-center gap-4">
              <Slider
                min={30}
                max={180}
                step={30}
                value={maxSplitDuration}
                onChange={setMaxSplitDuration}
                className="flex-1"
              />
              <Text>{maxSplitDuration} 秒</Text>
            </div>
            <Text type="secondary" className="text-xs">
              长音频将按静音自动拆分，此值为单段最大时长
            </Text>
          </div>
        )}
      </div>
    </Modal>
  );
}
