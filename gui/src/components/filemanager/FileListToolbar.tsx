import { Button, Input, Popconfirm, Select, Space } from "antd";
import { ApartmentOutlined, DeleteOutlined, DragOutlined } from "@ant-design/icons";

interface FileListToolbarProps {
  title: string;
  /** 已勾选的文件数，为 0 时批量操作按钮不显示 */
  selectedCount: number;
  onBatchSetParent: () => void;
  onBatchMove: () => void;
  onBatchDelete: () => void;
  searchId: string;
  onSearchIdChange: (value: string) => void;
  searchName: string;
  onSearchNameChange: (value: string) => void;
  fileType: string;
  onFileTypeChange: (value: string) => void;
  fileCategory: string;
  onFileCategoryChange: (value: string) => void;
  onSearch: () => void;
  onReset: () => void;
}

/** 文件列表的标题栏（批量操作）与筛选条件栏。 */
export function FileListToolbar({
  title,
  selectedCount,
  onBatchSetParent,
  onBatchMove,
  onBatchDelete,
  searchId,
  onSearchIdChange,
  searchName,
  onSearchNameChange,
  fileType,
  onFileTypeChange,
  fileCategory,
  onFileCategoryChange,
  onSearch,
  onReset,
}: FileListToolbarProps) {
  return (
    <>
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
        <span className="font-medium">{title}</span>
        {selectedCount > 0 && (
          <Space size="small">
            <Button size="small" icon={<ApartmentOutlined />} onClick={onBatchSetParent}>
              批量设为子文件 ({selectedCount})
            </Button>
            <Button type="primary" size="small" icon={<DragOutlined />} onClick={onBatchMove}>
              批量移动 ({selectedCount})
            </Button>
            <Popconfirm
              title={`确定删除选中的 ${selectedCount} 个文件?`}
              onConfirm={onBatchDelete}
              okText="确定"
              cancelText="取消"
            >
              <Button type="primary" danger size="small" icon={<DeleteOutlined />}>
                批量删除 ({selectedCount})
              </Button>
            </Popconfirm>
          </Space>
        )}
      </div>
      <div className="px-4 py-2 border-b border-gray-100 flex flex-wrap items-center gap-2">
        <Input
          placeholder="文件ID"
          allowClear
          value={searchId}
          onChange={(e) => onSearchIdChange(e.target.value)}
          style={{ width: 140 }}
          size="small"
        />
        <Input
          placeholder="文件名"
          allowClear
          value={searchName}
          onChange={(e) => onSearchNameChange(e.target.value)}
          style={{ width: 160 }}
          size="small"
        />
        <Select
          placeholder="类型"
          allowClear
          value={fileType || undefined}
          onChange={(v) => onFileTypeChange(v ?? "")}
          style={{ width: 100 }}
          size="small"
          options={[
            { value: "", label: "全部" },
            { value: "audio", label: "音频" },
            { value: "video", label: "视频" },
            { value: "lyrics", label: "歌词" },
            { value: "subtitles", label: "字幕" },
            { value: "text", label: "文本" },
          ]}
        />
        <Select
          placeholder="分类"
          allowClear
          value={fileCategory || undefined}
          onChange={(v) => onFileCategoryChange(v ?? "")}
          style={{ width: 100 }}
          size="small"
          options={[
            { value: "", label: "全部" },
            { value: "raw", label: "原始" },
            { value: "extract", label: "提取" },
            { value: "convert", label: "转换" },
          ]}
        />
        <Space size="small">
          <Button type="primary" size="small" onClick={onSearch}>
            搜索
          </Button>
          <Button size="small" onClick={onReset}>
            重置
          </Button>
        </Space>
      </div>
    </>
  );
}
