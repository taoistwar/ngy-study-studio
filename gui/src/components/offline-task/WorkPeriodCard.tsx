import { useEffect, useState } from "react";
import { Button, Card, Empty, Space, TimePicker, Typography } from "antd";
import { DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import dayjs from "dayjs";
import type { OfflineTaskWorkPeriod } from "@/services/api";

const { Paragraph, Text } = Typography;

interface WorkPeriodCardProps {
  /** 已保存的时间段，保存成功后会回传新值 */
  periods: OfflineTaskWorkPeriod[];
  saving: boolean;
  onSave: (periods: OfflineTaskWorkPeriod[]) => void;
}

/** 工作时间段：只在指定时段内领取新任务，空列表表示全天运行。 */
export default function WorkPeriodCard({ periods, saving, onSave }: WorkPeriodCardProps) {
  const [draft, setDraft] = useState<OfflineTaskWorkPeriod[]>(periods);

  useEffect(() => {
    setDraft(periods);
  }, [periods]);

  const update = (index: number, field: keyof OfflineTaskWorkPeriod, value: string) => {
    setDraft((prev) => prev.map((period, idx) => (idx === index ? { ...period, [field]: value } : period)));
  };

  return (
    <Card
      title="工作时间段"
      extra={
        <Button size="small" type="primary" loading={saving} onClick={() => onSave(draft)}>
          保存
        </Button>
      }
      className="h-full"
    >
      <Paragraph className="text-gray-500 !mb-3">
        仅在这些时间段内领取新任务；不添加时间段表示全天运行（仍受手动暂停约束）。
      </Paragraph>
      {draft.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="未限制时间，全天运行"
          className="!my-4"
        />
      ) : (
        <Space direction="vertical" className="w-full">
          {draft.map((period, index) => (
            <Space key={index} wrap>
              <TimePicker
                value={dayjs(`2000-01-01T${period.start}:00`)}
                format="HH:mm"
                allowClear={false}
                minuteStep={5}
                onChange={(value) => value && update(index, "start", value.format("HH:mm"))}
              />
              <Text type="secondary">至</Text>
              <TimePicker
                value={dayjs(`2000-01-01T${period.end}:00`)}
                format="HH:mm"
                allowClear={false}
                minuteStep={5}
                onChange={(value) => value && update(index, "end", value.format("HH:mm"))}
              />
              <Button
                danger
                type="text"
                icon={<DeleteOutlined />}
                onClick={() => setDraft((prev) => prev.filter((_, idx) => idx !== index))}
              />
            </Space>
          ))}
        </Space>
      )}
      <Button
        className="mt-3"
        type="dashed"
        icon={<PlusOutlined />}
        onClick={() => setDraft((prev) => [...prev, { start: "09:00", end: "18:00" }])}
      >
        添加时间段
      </Button>
    </Card>
  );
}
