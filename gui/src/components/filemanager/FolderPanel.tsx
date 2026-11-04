import { useState } from "react";
import { Button, Tree } from "antd";
import { FolderAddOutlined } from "@ant-design/icons";

/** 左侧目录树里根节点的固定 key */
const ROOT_KEY = "root";

const MIN_WIDTH = 150;
const MAX_WIDTH = 500;

interface FolderPanelProps {
  treeData: any[];
  selectedFolderId: string | null;
  onSelectFolder: (folderId: string | null) => void;
  expandedKeys: string[];
  onExpand: (keys: string[]) => void;
  onCreateFolder: () => void;
}

/** 文件管理左侧的目录树面板，宽度可用分隔条拖动调整。 */
export function FolderPanel({
  treeData,
  selectedFolderId,
  onSelectFolder,
  expandedKeys,
  onExpand,
  onCreateFolder,
}: FolderPanelProps) {
  const [width, setWidth] = useState(256);
  const [resizing, setResizing] = useState(false);

  return (
    <>
      <div
        className="flex-shrink-0 flex flex-col"
        style={{
          width,
          height: "100%",
          border: "1px solid var(--border-1)",
          borderRadius: "12px",
          background: "var(--surface-1)",
        }}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
          <span className="font-medium">目录</span>
          <Button
            type="text"
            size="small"
            icon={<FolderAddOutlined />}
            onClick={onCreateFolder}
          >
            新建
          </Button>
        </div>
        <div className="flex-1 overflow-auto p-3">
          <Tree
            treeData={treeData}
            selectedKeys={[selectedFolderId || ROOT_KEY]}
            expandedKeys={expandedKeys}
            onExpand={(keys) => onExpand(keys as string[])}
            onSelect={(keys) => {
              const key = keys[0];
              // 重复点击已选中的节点时 keys 为空，保持当前选择不变
              if (!key) return;
              onSelectFolder(key === ROOT_KEY ? null : String(key));
            }}
          />
        </div>
      </div>

      <div
        className="cursor-col-resize flex-shrink-0"
        style={{
          backgroundColor: resizing ? "var(--brand)" : "var(--border-2)",
          cursor: "col-resize",
          minWidth: "6px",
          width: "6px",
          height: "100%",
          transition: "background-color 0.2s",
        }}
        onMouseEnter={(e) => {
          if (!resizing) e.currentTarget.style.backgroundColor = "var(--brand-ring)";
        }}
        onMouseLeave={(e) => {
          if (!resizing) e.currentTarget.style.backgroundColor = "var(--border-2)";
        }}
        onMouseDown={(e) => {
          setResizing(true);
          const startX = e.clientX;
          const startWidth = width;

          const handleMouseMove = (moveEvent: MouseEvent) => {
            const delta = moveEvent.clientX - startX;
            setWidth(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, startWidth + delta)));
          };

          const handleMouseUp = () => {
            setResizing(false);
            document.removeEventListener("mousemove", handleMouseMove);
            document.removeEventListener("mouseup", handleMouseUp);
          };

          document.addEventListener("mousemove", handleMouseMove);
          document.addEventListener("mouseup", handleMouseUp);
        }}
      />
    </>
  );
}
