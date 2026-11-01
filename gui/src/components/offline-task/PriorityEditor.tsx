import { useEffect, useState } from "react";
import { InputNumber } from "antd";
import type { OfflineTask } from "@/services/api";

/** 优先级只在排队中可改，回车或失焦时提交。 */
export default function PriorityEditor({
  task,
  onSave,
}: {
  task: OfflineTask;
  onSave: (taskId: string, priority: number) => Promise<void>;
}) {
  const [value, setValue] = useState(task.priority);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setValue(task.priority);
  }, [task.priority]);

  const save = async () => {
    if (value === task.priority || saving) return;
    setSaving(true);
    try {
      await onSave(task.id, value);
    } finally {
      setSaving(false);
    }
  };

  return (
    <InputNumber
      size="small"
      min={-100}
      max={100}
      value={value}
      disabled={task.status !== "pending"}
      onChange={(next) => setValue(next ?? 0)}
      onBlur={save}
      onPressEnter={save}
      style={{ width: 76 }}
    />
  );
}
