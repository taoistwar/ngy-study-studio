import { Button, Card, Progress } from "antd";
import { FileOutlined, PlayCircleOutlined, StopOutlined } from "@ant-design/icons";

export interface MergeTaskState {
  status: "pending" | "processing" | "completed" | "failed" | "cancelled";
  progress: number;
  message: string;
  outputFileId?: string;
  output_file_id?: string;
}

interface MergeControlCardProps {
  task: MergeTaskState | null;
  isMerging: boolean;
  starting: boolean;
  /** 少于两个文件时禁止合并 */
  canStart: boolean;
  onStart: () => void;
  onCancel: () => void;
  onOpenOutput: (fileId: string) => void;
}

/** 合并页右下：进度、结果跳转与开始/取消按钮。 */
export function MergeControlCard(props: MergeControlCardProps) {
  const { task, isMerging, starting, canStart, onStart, onCancel, onOpenOutput } = props;
  const outputFileId = task?.outputFileId ?? task?.output_file_id;

  return (
    <Card>
      <div className="space-y-4">
        {task && (
          <div>
            <div className="flex justify-between mb-2">
              <span>{task.message}</span>
              <span>{task.progress}%</span>
            </div>
            <Progress
              percent={task.progress}
              status={
                task.status === "failed"
                  ? "exception"
                  : task.status === "completed"
                    ? "success"
                    : "active"
              }
            />
          </div>
        )}

        {task?.status === "completed" && outputFileId && (
          <div className="rounded border border-green-200 bg-green-50 px-3 py-2">
            <span className="text-green-800 font-medium">合并结果：</span>
            <Button
              type="link"
              icon={<FileOutlined />}
              className="p-0 h-auto text-green-700 font-medium"
              onClick={() => onOpenOutput(outputFileId)}
            >
              查看合并后的文件
            </Button>
          </div>
        )}

        <div className="flex gap-4">
          <Button
            type="primary"
            size="large"
            icon={<PlayCircleOutlined />}
            onClick={onStart}
            loading={starting}
            disabled={isMerging || !canStart}
            className="flex-1"
          >
            开始合并
          </Button>

          {isMerging && (
            <Button danger size="large" icon={<StopOutlined />} onClick={onCancel}>
              取消
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}
