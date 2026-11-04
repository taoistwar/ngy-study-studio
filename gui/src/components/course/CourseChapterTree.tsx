import { Button, Card, Empty, Tree, Typography } from "antd";
import type { TreeProps } from "antd";
import { FolderOutlined } from "@ant-design/icons";

const { Text } = Typography;

interface CourseChapterTreeProps {
  treeData: TreeProps["treeData"];
  selectedChapterId: string | null;
  onSelect: (chapterId: string | null) => void;
  titleRender: TreeProps["titleRender"];
  onDrop: TreeProps["onDrop"];
  onCreateChapter: () => void;
}

/** 课程详情左侧的章节树：悬停改名/删除，拖拽调整顺序与层级。 */
export function CourseChapterTree(props: CourseChapterTreeProps) {
  const { treeData, selectedChapterId, onSelect, titleRender, onDrop, onCreateChapter } = props;

  return (
    <Card title="章节" size="small" className="w-60 flex-shrink-0">
      <Button
        type="default"
        icon={<FolderOutlined />}
        onClick={onCreateChapter}
        className="mb-2 w-full"
        size="small"
      >
        新建章节
      </Button>
      <Text type="secondary" className="block text-[11px] leading-tight mb-2">
        悬停章节可改名/删除，拖拽可调整顺序与层级
      </Text>
      <div
        className={`px-2 py-1 mb-1 rounded cursor-pointer text-sm ${
          selectedChapterId === null ? "bg-blue-50 text-blue-600" : "hover:bg-gray-50"
        }`}
        onClick={() => onSelect(null)}
      >
        全部课节
      </div>
      {!treeData || treeData.length === 0 ? (
        <Empty description="暂无章节" image={Empty.PRESENTED_IMAGE_SIMPLE} />
      ) : (
        <Tree
          treeData={treeData}
          selectedKeys={selectedChapterId ? [selectedChapterId] : []}
          onSelect={(keys) => onSelect((keys[0] as string | undefined) ?? null)}
          titleRender={titleRender}
          draggable={{ icon: false }}
          onDrop={onDrop}
          blockNode
        />
      )}
    </Card>
  );
}
