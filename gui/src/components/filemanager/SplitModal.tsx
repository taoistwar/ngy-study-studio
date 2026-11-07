import { useEffect, useState } from "react";
import { Modal, Slider, Typography, message } from "antd";
import { fileApi } from "@/services/api";

const { Text } = Typography;

interface SplitModalProps {
  open: boolean;
  /** 待拆分的主文件；为空时弹窗不发起请求 */
  fileId: string | null;
  onClose: () => void;
  /** 拆分成功后由页面刷新列表 */
  onDone: () => void;
}

/** 按静音把音频拆成多个片段，可调单段上限与停顿回搜范围。 */
export function SplitModal({ open, fileId, onClose, onDone }: SplitModalProps) {
  const [duration, setDuration] = useState(300);
  const [snapSearchSec, setSnapSearchSec] = useState(2.5);
  const [existingChildren, setExistingChildren] = useState(0);
  const [splitting, setSplitting] = useState(false);

  // 每次打开都确认一次已有子文件数，重拆会连带删除旧子文件
  useEffect(() => {
    if (!open || !fileId) return;
    let cancelled = false;
    (async () => {
      try {
        const childFiles = await fileApi.getChildren(fileId);
        if (!cancelled) setExistingChildren(childFiles.length);
      } catch {
        if (!cancelled) setExistingChildren(0);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, fileId]);

  const handleSplit = async () => {
    if (!fileId) return;
    setSplitting(true);
    try {
      const result = await fileApi.split(fileId, duration, snapSearchSec);
      message.success(result.message || "拆分成功");
      setExistingChildren(0);
      onClose();
      onDone();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "拆分失败");
    } finally {
      setSplitting(false);
    }
  };

  return (
    <Modal
      title="拆分音频"
      open={open}
      onOk={handleSplit}
      onCancel={onClose}
      confirmLoading={splitting}
      okText="确定拆分"
      cancelText="取消"
    >
      {existingChildren > 0 && (
        <div className="mb-4 p-3 bg-orange-50 border border-orange-200 rounded">
          <Text type="warning" strong>
            该文件已有 {existingChildren} 个拆分子文件
          </Text>
          <br />
          <Text type="secondary">重新拆分将删除现有的子文件及其识别记录，是否继续？</Text>
        </div>
      )}
      <p className="mb-4">将音频按静音拆分为多个片段</p>
      <p className="mb-2">最大分段时长: {duration} 秒</p>
      <Slider min={30} max={180} step={30} value={duration} onChange={setDuration} />
      <p className="mb-2 mt-4">停顿对齐回搜: {snapSearchSec} 秒</p>
      <Slider min={0} max={15} step={0.5} value={snapSearchSec} onChange={setSnapSearchSec} />
      <Text type="secondary" className="text-xs block mt-1">
        单段达到上限时，在截止点前回搜该时长内的最低音量点，减轻切在句中；0 为不避让
      </Text>
    </Modal>
  );
}
