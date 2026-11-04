import { Button, Card, Empty, Popconfirm, Table, Tabs } from "antd";
import type { ColumnsType } from "antd/es/table";
import { DeleteOutlined } from "@ant-design/icons";
import type { FileRecord } from "@/types";

interface Props {
  activeTab: "child" | "related";
  onTabChange: (key: "child" | "related") => void;
  childrenFiles: FileRecord[];
  relatedFiles: FileRecord[];
  columns: ColumnsType<FileRecord>;
  childPagination: { current: number; pageSize: number; total: number };
  onChildPaginationChange: (page: number, pageSize: number) => void;
  onRowClick: (record: FileRecord) => void;
  onClearChildren: () => void | Promise<void>;
}

/** 详情页右侧：子文件 / 相关文件页签，子文件可整批清空。 */
export function ChildFilesPanel(props: Props) {
  const {
    activeTab,
    onTabChange,
    childrenFiles,
    relatedFiles,
    columns,
    childPagination,
    onChildPaginationChange,
    onRowClick,
    onClearChildren,
  } = props;

  const rowProps = (record: FileRecord) => ({
    onClick: () => onRowClick(record),
    className: "cursor-pointer hover:bg-gray-50",
  });

  return (
    <Card>
      <Tabs
        activeKey={activeTab}
        onChange={(key) => onTabChange(key as "child" | "related")}
        items={[
          {
            key: "child",
            label: `子文件列表 (${childrenFiles.length})`,
            children:
              childrenFiles.length > 0 ? (
                <Table
                  columns={columns}
                  dataSource={childrenFiles}
                  rowKey="id"
                  size="small"
                  pagination={{
                    current: childPagination.current,
                    pageSize: childPagination.pageSize,
                    total: childrenFiles.length,
                    showSizeChanger: true,
                    pageSizeOptions: ["10", "20", "50", "100"],
                    showTotal: (total) => `共 ${total} 个子文件`,
                    onChange: onChildPaginationChange,
                  }}
                  onRow={rowProps}
                />
              ) : (
                <Empty description="该文件没有子文件" />
              ),
          },
          {
            key: "related",
            label: `相关文件列表 (${relatedFiles.length})`,
            children:
              relatedFiles.length > 0 ? (
                <Table
                  columns={columns}
                  dataSource={relatedFiles}
                  rowKey="id"
                  size="small"
                  pagination={{
                    current: 1,
                    pageSize: 20,
                    total: relatedFiles.length,
                    showSizeChanger: true,
                    pageSizeOptions: ["10", "20", "50", "100"],
                    showTotal: (total) => `共 ${total} 个相关文件`,
                  }}
                  onRow={rowProps}
                />
              ) : (
                <Empty description="该文件没有相关文件" />
              ),
          },
        ]}
      />
      {activeTab === "child" && childrenFiles.length > 0 && (
        <div className="flex justify-end mt-4">
          <Popconfirm
            title="确定清空所有子文件？"
            description="将删除所有子文件及其识别记录，此操作不可恢复"
            onConfirm={onClearChildren}
            okText="确定"
            cancelText="取消"
            okButtonProps={{ danger: true }}
          >
            <Button size="small" danger icon={<DeleteOutlined />}>
              清空子文件
            </Button>
          </Popconfirm>
        </div>
      )}
    </Card>
  );
}
