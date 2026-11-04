import { Button, Card, Input, Select, Space, Table, Tag, Tooltip } from "antd";
import { RightOutlined, SearchOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import type { FileRecord } from "@/types";

type MediaTypeFilter = "audio" | "video";

interface MergeSourcePanelProps {
  searchInput: string;
  onSearchInputChange: (value: string) => void;
  onSearch: (value: string) => void;
  mediaTypeFilter: MediaTypeFilter;
  onMediaTypeFilterChange: (value: MediaTypeFilter) => void;

  files: FileRecord[];
  fileColumns: ColumnsType<FileRecord>;
  filesLoading: boolean;
  filesPage: number;
  filesTotal: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  selectedParentFile: FileRecord | null;
  onSelectParentFile: (file: FileRecord) => void;

  childFiles: FileRecord[];
  childFileColumns: ColumnsType<FileRecord>;
  childFilesLoading: boolean;

  relatedFiles: FileRecord[];
  relatedFileColumns: ColumnsType<FileRecord>;
  relatedFilesLoading: boolean;

  /** 关闭已展开的父文件，清空子文件与相关文件 */
  onCloseParent: () => void;
}

/** 合并页左侧：可选原始文件 + 其子文件 / 相关文件。 */
export function MergeSourcePanel(props: MergeSourcePanelProps) {
  const {
    searchInput,
    onSearchInputChange,
    onSearch,
    mediaTypeFilter,
    onMediaTypeFilterChange,
    files,
    fileColumns,
    filesLoading,
    filesPage,
    filesTotal,
    pageSize,
    onPageChange,
    selectedParentFile,
    onSelectParentFile,
    childFiles,
    childFileColumns,
    childFilesLoading,
    relatedFiles,
    relatedFileColumns,
    relatedFilesLoading,
    onCloseParent,
  } = props;

  return (
    <div className="space-y-4">
      <Card title="可选文件（原始文件）" className="flex flex-col" style={{ minHeight: 300 }}>
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <Input.Search
            placeholder="按文件名搜索"
            allowClear
            value={searchInput}
            onChange={(e) => onSearchInputChange(e.target.value)}
            onSearch={onSearch}
            style={{ width: 200 }}
            enterButton={
              <Button type="primary" icon={<SearchOutlined />}>
                搜索
              </Button>
            }
          />
          <Select
            value={mediaTypeFilter}
            onChange={onMediaTypeFilterChange}
            style={{ width: 100 }}
            options={[
              { value: "audio", label: "仅音频" },
              { value: "video", label: "仅视频" },
            ]}
          />
        </div>
        <div className="flex-1 min-h-0 overflow-hidden">
          <Table
            dataSource={files}
            columns={fileColumns}
            rowKey="id"
            size="small"
            tableLayout="fixed"
            loading={filesLoading}
            scroll={{ y: 200 }}
            pagination={{
              current: filesPage,
              pageSize,
              total: filesTotal,
              showSizeChanger: false,
              showTotal: (total) => `共 ${total} 条`,
              onChange: onPageChange,
            }}
            onRow={(record) => ({
              onClick: () => onSelectParentFile(record),
              className: selectedParentFile?.id === record.id ? "bg-blue-50" : "cursor-pointer",
            })}
          />
        </div>
      </Card>

      {selectedParentFile && (
        <Card
          title={
            <Space>
              <RightOutlined />
              <span>子文件 ({childFiles.length})</span>
              <Tooltip title={selectedParentFile.original_filename}>
                <Tag
                  color="blue"
                  style={{
                    marginInlineEnd: 0,
                    maxWidth: 240,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {selectedParentFile.original_filename}
                </Tag>
              </Tooltip>
            </Space>
          }
          className="flex flex-col"
          style={{ minHeight: 200 }}
          extra={
            <Button size="small" onClick={onCloseParent}>
              关闭
            </Button>
          }
        >
          <div className="flex-1 min-h-0 overflow-hidden">
            <Table
              dataSource={childFiles}
              columns={childFileColumns}
              rowKey="id"
              size="small"
              tableLayout="fixed"
              loading={childFilesLoading}
              scroll={{ y: 120 }}
              pagination={false}
              locale={{ emptyText: "该文件没有子文件" }}
            />
          </div>
        </Card>
      )}

      {selectedParentFile && (
        <Card
          title={
            <Space>
              <RightOutlined />
              <span>相关文件 ({relatedFiles.length})</span>
            </Space>
          }
          className="flex flex-col"
          style={{ minHeight: 180 }}
        >
          <div className="flex-1 min-h-0 overflow-hidden">
            <Table
              dataSource={relatedFiles}
              columns={relatedFileColumns}
              rowKey="id"
              size="small"
              tableLayout="fixed"
              loading={relatedFilesLoading}
              scroll={{ y: 120 }}
              pagination={false}
              locale={{ emptyText: "该文件没有相关文件" }}
            />
          </div>
        </Card>
      )}
    </div>
  );
}
