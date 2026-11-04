import { Button, Input, Modal } from "antd";
import { formatLrcTime } from "./historyUtils";

const { TextArea } = Input;

interface LyricLineEditModalProps {
  open: boolean;
  /** 弹窗标题，歌词与字幕共用这个组件 */
  title: string;
  /** 该行起始时间（秒），仅用于显示 */
  time?: number;
  text: string;
  saving: boolean;
  onTextChange: (text: string) => void;
  onSave: () => void | Promise<void>;
  onClose: () => void;
}

/** 单行歌词/字幕文本编辑弹窗。 */
export function LyricLineEditModal({
  open,
  title,
  time,
  text,
  saving,
  onTextChange,
  onSave,
  onClose,
}: LyricLineEditModalProps) {
  return (
    <Modal
      title={title}
      open={open}
      onCancel={onClose}
      footer={[
        <Button key="cancel" onClick={onClose}>
          取消
        </Button>,
        <Button key="save" type="primary" loading={saving} onClick={() => void onSave()}>
          保存
        </Button>,
      ]}
    >
      <div className="mb-4">
        <div className="text-sm text-gray-500 mb-2">
          时间: {time !== undefined ? formatLrcTime(time) : ""}
        </div>
        <TextArea
          value={text}
          onChange={(e) => onTextChange(e.target.value)}
          rows={3}
          className="font-mono"
        />
      </div>
    </Modal>
  );
}
