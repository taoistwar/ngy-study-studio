import { Table } from "antd";
import type { TableProps } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { FileRecord } from "@/types";

interface FileTableProps {
  columns: ColumnsType<FileRecord>;
  data: FileRecord[];
  loading: boolean;
  pagination: {
    current: number;
    pageSize: number;
    total: number;
  };
  onPageChange: (page: number) => void;
  onChange: TableProps<FileRecord>["onChange"];
  onRowClick: (record: FileRecord) => void;
  selectedRowKeys: string[];
  onSelectionChange: (keys: string[]) => void;
}

/** 文件列表表格：点击行进入详情，支持多选与分页。 */
export function FileTable({
  columns,
  data,
  loading,
  pagination,
  onPageChange,
  onChange,
  onRowClick,
  selectedRowKeys,
  onSelectionChange,
}: FileTableProps) {
  return (
    <Table
      columns={columns}
      dataSource={data}
      rowKey="id"
      loading={loading}
      size="small"
      scroll={{ x: "max-content" }}
      pagination={{
        ...pagination,
        showSizeChanger: false,
        showTotal: (total) => `共 ${total} 个文件`,
        onChange: onPageChange,
      }}
      onChange={onChange}
      onRow={(record) => ({
        onClick: () => onRowClick(record),
        className: "cursor-pointer hover:bg-gray-50",
      })}
      rowSelection={{
        selectedRowKeys,
        onChange: (keys) => onSelectionChange(keys as string[]),
      }}
    />
  );
}
