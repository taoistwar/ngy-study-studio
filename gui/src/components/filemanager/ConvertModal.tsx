import { useState } from "react";
import { Modal, Select, message } from "antd";
import { fileApi } from "@/services/api";

const AUDIO_FORMATS = {
  MP3: { description: "MP3 - 通用格式，体积小" },
  WAV: { description: "WAV - 无损，体积大" },
  FLAC: { description: "FLAC - 无损压缩" },
  OGG: { description: "OGG - 开源格式" },
};

interface ConvertModalProps {
  open: boolean;
  fileId: string | null;
  onClose: () => void;
  /** 转换成功后由页面刷新列表 */
  onDone: () => void;
}

/** 音频格式转换。 */
export function ConvertModal({ open, fileId, onClose, onDone }: ConvertModalProps) {
  const [targetFormat, setTargetFormat] = useState("MP3");
  const [converting, setConverting] = useState(false);

  const handleConvert = async () => {
    if (!fileId) return;
    setConverting(true);
    try {
      const result = await fileApi.convert(fileId, targetFormat);
      message.success(result.message || "转换成功");
      onClose();
      onDone();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "转换失败");
    } finally {
      setConverting(false);
    }
  };

  return (
    <Modal
      title="格式转换"
      open={open}
      onOk={handleConvert}
      onCancel={onClose}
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
  );
}
