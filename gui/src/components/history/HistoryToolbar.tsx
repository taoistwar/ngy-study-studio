import { Button, Card, Col, DatePicker, Input, Row, Space } from "antd";
import { ReloadOutlined, SearchOutlined } from "@ant-design/icons";
import type { Dayjs } from "dayjs";

const { RangePicker } = DatePicker;

type DateRange = [Dayjs | null, Dayjs | null] | null;

interface HistoryToolbarProps {
  dateRange: DateRange;
  onDateRangeChange: (dates: DateRange) => void;
  searchText: string;
  onSearchTextChange: (value: string) => void;
  onSearch: () => void;
  onReset: () => void;
}

/** 识别记录页的搜索栏：时间范围 + 关键字。 */
export function HistoryToolbar(props: HistoryToolbarProps) {
  const { dateRange, onDateRangeChange, searchText, onSearchTextChange, onSearch, onReset } = props;

  return (
    <Card className="mb-4">
      <Row gutter={16} align="middle">
        <Col span={8}>
          <Space>
            <span>时间范围:</span>
            <RangePicker
              value={dateRange}
              onChange={(dates) => onDateRangeChange(dates as DateRange)}
              format="YYYY-MM-DD"
              placeholder={["开始日期", "结束日期"]}
            />
          </Space>
        </Col>
        <Col span={10}>
          <Input
            placeholder="搜索文件名或识别文本..."
            value={searchText}
            onChange={(e) => onSearchTextChange(e.target.value)}
            onPressEnter={onSearch}
            prefix={<SearchOutlined />}
            allowClear
          />
        </Col>
        <Col span={6}>
          <Space>
            <Button type="primary" icon={<SearchOutlined />} onClick={onSearch}>
              搜索
            </Button>
            <Button icon={<ReloadOutlined />} onClick={onReset}>
              重置
            </Button>
          </Space>
        </Col>
      </Row>
    </Card>
  );
}
