import { Button, Card, Empty, Input, Table, Typography } from "antd";
import type { TableProps } from "antd/es/table";
import type { ColumnsType } from "antd/es/table";
import { PlusOutlined } from "@ant-design/icons";
import type { Lesson } from "@/services/api";

const { Text } = Typography;

interface LessonPagination {
  current: number;
  pageSize: number;
  total: number;
}

interface CourseLessonPanelProps {
  lessons: Lesson[];
  columns: ColumnsType<Lesson>;
  loading: boolean;
  pagination: LessonPagination;
  pageSizeOptions: number[];
  onTableChange: TableProps<Lesson>["onChange"];
  selectedChapterId: string | null;
  keyword: string;
  keywordInput: string;
  onKeywordInputChange: (value: string) => void;
  onSearch: (value: string) => void;
  onCreateLesson: () => void;
}

/** 课程详情右侧的课节表格：搜索 + 服务端分页 + 空态提示。 */
export function CourseLessonPanel(props: CourseLessonPanelProps) {
  const {
    lessons,
    columns,
    loading,
    pagination,
    pageSizeOptions,
    onTableChange,
    selectedChapterId,
    keyword,
    keywordInput,
    onKeywordInputChange,
    onSearch,
    onCreateLesson,
  } = props;

  return (
    <Card
      title="课节列表"
      size="small"
      className="flex-1 min-w-0"
      extra={
        <Button type="primary" size="small" icon={<PlusOutlined />} onClick={onCreateLesson}>
          新建课节
        </Button>
      }
    >
      <div className="mb-2 flex items-center justify-between gap-3 flex-wrap">
        <Text type="secondary" className="text-xs">
          {selectedChapterId ? "当前章节下" : "该课程全部"} 共 {pagination.total} 节课
          {keyword ? `，匹配「${keyword}」` : ""}
        </Text>
        <Input.Search
          placeholder="搜索课节名称或介绍"
          allowClear
          size="small"
          style={{ width: 240 }}
          value={keywordInput}
          onChange={(e) => onKeywordInputChange(e.target.value)}
          onSearch={onSearch}
        />
      </div>
      <Table<Lesson>
        columns={columns}
        dataSource={lessons}
        rowKey="id"
        loading={loading}
        size="small"
        scroll={{ x: "max-content" }}
        pagination={{
          current: pagination.current,
          pageSize: pagination.pageSize,
          total: pagination.total,
          showSizeChanger: true,
          pageSizeOptions,
          showQuickJumper: true,
          showTotal: (total) => `共 ${total} 节课`,
        }}
        onChange={onTableChange}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                keyword
                  ? `没有匹配「${keyword}」的课节`
                  : selectedChapterId
                    ? "该章节下暂无课节"
                    : "该课程暂无课节"
              }
            >
              {keyword ? (
                <Button
                  size="small"
                  onClick={() => {
                    onKeywordInputChange("");
                    onSearch("");
                  }}
                >
                  清空搜索
                </Button>
              ) : null}
            </Empty>
          ),
        }}
      />
    </Card>
  );
}
