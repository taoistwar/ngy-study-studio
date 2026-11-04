import type { CourseChapterTreeItem } from "@/services/api";

export type ChapterTreeNode = {
  key: string;
  title: string;
  chapter: CourseChapterTreeItem;
  children?: ChapterTreeNode[];
};

/** 章节树接口数据转 antd Tree 需要的结构。 */
export const toChapterTreeData = (nodes: CourseChapterTreeItem[]): ChapterTreeNode[] =>
  nodes.map((n) => ({
    key: n.id,
    title: n.name,
    chapter: n,
    children: n.children?.length ? toChapterTreeData(n.children) : undefined,
  }));
