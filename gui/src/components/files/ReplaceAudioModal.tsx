import { useEffect, useState } from "react";
import { Alert, Button, Modal, Progress, Typography, message } from "antd";
import { SoundOutlined } from "@ant-design/icons";
import FilePickerModal from "@/components/course/FilePickerModal";
import { mergeApi } from "@/services/api";
import type { FileRecord } from "@/types";

const { Text } = Typography;

export interface ReplaceAudioModalProps {
  open: boolean;
  /** 当前打开的视频文件 */
  video: FileRecord | null;
  onCancel: () => void;
  /** 替换完成，回传新生成文件的 id */
  onReplaced: (newFileId: string) => void;
}

/**
 * 把视频文件的音轨替换成指定音频文件。
 * 画面直接流复制，结果作为新文件入库，原视频不动。
 */
export default function ReplaceAudioModal({ open, video, onCancel, onReplaced }: ReplaceAudioModalProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [audio, setAudio] = useState<{ id: string; name: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [taskId, setTaskId] = useState("");
  const [taskProgress, setTaskProgress] = useState(0);
  const [taskMessage, setTaskMessage] = useState("");

  useEffect(() => {
    if (open) {
      setAudio(null);
      setPickerOpen(false);
      setTaskId("");
      setTaskProgress(0);
      setTaskMessage("");
    }
  }, [open]);

  const handleOk = async () => {
    if (!video) return;
    if (!audio) {
      message.warning("请先选择一个音频文件");
      return;
    }
    setSubmitting(true);
    setTaskId("");
    setTaskProgress(0);
    setTaskMessage("任务已提交，等待执行…");
    try {
      const submitted = await mergeApi.replaceAudio(video.id, audio.id);
      setTaskId(submitted.task_id);
      const task = await mergeApi.waitReplaceAudioTask(submitted.task_id, (t) => {
        setTaskProgress(Math.round(t.progress ?? 0));
        setTaskMessage(t.message ?? "");
      });
      const newFileId = task.result?.new_file_id;
      if (!newFileId) throw new Error("任务已完成，但未生成新文件");
      message.success(task.result?.message || "音频替换完成");
      onReplaced(newFileId);
    } catch (error) {
      message.error((error as Error).message || "替换音频失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Modal
        title="替换视频音频"
        open={open}
        onCancel={onCancel}
        onOk={handleOk}
        confirmLoading={submitting}
        okText="开始替换"
        cancelText="取消"
        okButtonProps={{ disabled: !audio }}
        destroyOnHidden
      >
        <div className="space-y-3">
          <div>
            <Text type="secondary">视频文件：</Text>
            <Text>{video?.original_filename ?? "-"}</Text>
          </div>
          <div className="flex items-center gap-3">
            <Text type="secondary">新音频：</Text>
            <Text>{audio ? audio.name : "未选择"}</Text>
            <Button size="small" icon={<SoundOutlined />} onClick={() => setPickerOpen(true)}>
              选择音频文件
            </Button>
          </div>
          <Alert
            type="info"
            showIcon
            message="画面不重新编码，只替换音轨"
            description="音频会按视频容器重新编码（如 mp4 用 AAC 192k）；时长以视频为准，音频偏短补静音、偏长被截断。结果保存为新文件，原视频保持不变。"
          />
          {taskId && (
            <div className="space-y-1">
              <Text type="secondary">{taskMessage || "任务排队中…"}</Text>
              <Progress percent={taskProgress} status={submitting ? "active" : "success"} />
              <Text type="secondary" className="text-xs">
                任务在后台执行，可关闭本窗口；进度也能到「离线任务」页查看。
              </Text>
            </div>
          )}
        </div>
      </Modal>

      <FilePickerModal
        open={pickerOpen}
        title="选择音频文件"
        mediaType="audio"
        selectedIds={audio ? [audio.id] : []}
        onCancel={() => setPickerOpen(false)}
        onOk={(ids, labels) => {
          if (ids.length !== 1) {
            message.warning("请选择一个音频文件");
            return;
          }
          setAudio({ id: ids[0], name: labels[0]?.label ?? ids[0] });
          setPickerOpen(false);
        }}
      />
    </>
  );
}
