import { useState, useEffect, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import {
  Card,
  Button,
  Typography,
  List,
  Tree,
  Modal,
  Form,
  Input,
  Select,
  Popconfirm,
  message,
  Empty,
  Spin,
  Table,
  Tag,
} from "antd";
import {
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  FolderOutlined,
  FolderOpenOutlined,
  FileOutlined,
  PlayCircleOutlined,
  BulbOutlined,
} from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import {
  courseSetApi,
  courseDirectoryApi,
  courseApi,
  fileApi,
  type CourseSet,
  type Course,
  type CourseDirectoryTreeItem,
  type Folder,
} from "@/services/api";
import type { FileRecord } from "@/types";

const { Title, Text } = Typography;
const { TextArea } = Input;

export default function CourseManagement() {
  const navigate = useNavigate();
  const [courseSets, setCourseSets] = useState<CourseSet[]>([]);
  const [selectedSetId, setSelectedSetId] = useState<string | null>(null);
  const [dirTree, setDirTree] = useState<CourseDirectoryTreeItem[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [selectedDirId, setSelectedDirId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [setModalOpen, setSetModalOpen] = useState(false);
  const [setForm] = Form.useForm();
  const [editingSetId, setEditingSetId] = useState<string | null>(null);
  const [dirModalOpen, setDirModalOpen] = useState(false);
  const [dirForm] = Form.useForm();
  const [courseModalOpen, setCourseModalOpen] = useState(false);
  const [courseForm] = Form.useForm();
  const [editingCourseId, setEditingCourseId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [mediaKind, setMediaKind] = useState<"video" | "audio">("video");

  // 媒体文件选择弹窗（多选）
  const [mediaFileModalOpen, setMediaFileModalOpen] = useState(false);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [fileTreeExpandedKeys, setFileTreeExpandedKeys] = useState<string[]>(["root"]);
  const [mediaFileFolderId, setMediaFileFolderId] = useState<string | null>(null);
  const [mediaFileList, setMediaFileList] = useState<FileRecord[]>([]);
  const [mediaFileListLoading, setMediaFileListLoading] = useState(false);
  const [mediaFilePagination, setMediaFilePagination] = useState({ current: 1, pageSize: 20, total: 0 });
  const [mediaFileSearch, setMediaFileSearch] = useState("");
  const [tempSelectedMediaIds, setTempSelectedMediaIds] = useState<string[]>([]);

  // 字幕/歌词文件选择弹窗（多选）
  const [subLyricsModalOpen, setSubLyricsModalOpen] = useState(false);
  const [subLyricsFolderId, setSubLyricsFolderId] = useState<string | null>(null);
  const [subLyricsFileList, setSubLyricsFileList] = useState<FileRecord[]>([]);
  const [subLyricsFileListLoading, setSubLyricsFileListLoading] = useState(false);
  const [subLyricsPagination, setSubLyricsPagination] = useState({ current: 1, pageSize: 20, total: 0 });
  const [subLyricsSearch, setSubLyricsSearch] = useState("");
  const [tempSelectedSubLyricsIds, setTempSelectedSubLyricsIds] = useState<string[]>([]);

  /** 课程弹窗内展示：已选媒体 / 字幕 / 歌词 的文件名（与 id 顺序一致） */
  const [courseMediaFileLabels, setCourseMediaFileLabels] = useState<{ id: string; label: string }[]>([]);
  const [courseSubtitleFileLabels, setCourseSubtitleFileLabels] = useState<{ id: string; label: string }[]>([]);
  const [courseLyricsFileLabels, setCourseLyricsFileLabels] = useState<{ id: string; label: string }[]>([]);
  const [courseFileDetailLoading, setCourseFileDetailLoading] = useState(false);

  const resolveFileLabels = async (ids: string[]): Promise<{ id: string; label: string }[]> => {
    const unique = [...new Set(ids.filter(Boolean))];
    return Promise.all(
      unique.map(async (id) => {
        try {
          const f = await fileApi.get(id);
          return { id, label: f.original_filename || id };
        } catch {
          return { id, label: `无法加载 (${id.slice(0, 8)}…)` };
        }
      })
    ).then((rows) => {
      const byId = new Map(rows.map((r) => [r.id, r]));
      return ids.filter(Boolean).map((id) => byId.get(id) ?? { id, label: id });
    });
  };

  const loadCourseSets = async () => {
    try {
      const res = await courseSetApi.list();
      setCourseSets(res.items ?? []);
      if (selectedSetId && !(res.items ?? []).some((s) => s.id === selectedSetId)) {
        setSelectedSetId(null);
      }
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载课程集失败");
    }
  };

  const loadDirTree = async () => {
    if (!selectedSetId) {
      setDirTree([]);
      return;
    }
    try {
      const res = await courseDirectoryApi.getTree(selectedSetId);
      setDirTree(res.tree ?? []);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载目录树失败");
    }
  };

  const loadCourses = async () => {
    if (!selectedSetId) {
      setCourses([]);
      return;
    }
    setLoading(true);
    try {
      const res = await courseApi.listBySet(selectedSetId, selectedDirId ?? undefined);
      setCourses(res.items ?? []);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "加载课程列表失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadCourseSets();
  }, []);

  useEffect(() => {
    loadDirTree();
    loadCourses();
  }, [selectedSetId, selectedDirId]);

  const handleCreateSet = () => {
    setEditingSetId(null);
    setForm.setFieldsValue({ name: "", introduction: "" });
    setSetModalOpen(true);
  };

  const handleEditSet = (s: CourseSet) => {
    setEditingSetId(s.id);
    setForm.setFieldsValue({ name: s.name, introduction: s.introduction });
    setSetModalOpen(true);
  };

  const handleSetSubmit = async () => {
    try {
      const v = await setForm.validateFields();
      setSubmitting(true);
      if (editingSetId) {
        await courseSetApi.update(editingSetId, { name: v.name, introduction: v.introduction });
        message.success("已更新课程集");
      } else {
        await courseSetApi.create({ name: v.name, introduction: v.introduction });
        message.success("已创建课程集");
      }
      setSetModalOpen(false);
      loadCourseSets();
    } catch (e) {
      if (e instanceof Error && (e as unknown as { errorFields?: unknown[] }).errorFields) return;
      message.error(e instanceof Error ? e.message : "操作失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteSet = async (id: string) => {
    try {
      await courseSetApi.delete(id);
      message.success("已删除课程集");
      if (selectedSetId === id) setSelectedSetId(null);
      loadCourseSets();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "删除失败");
    }
  };

  const handleCreateDir = () => {
    if (!selectedSetId) return;
    dirForm.setFieldsValue({ name: "", parent_id: null });
    setDirModalOpen(true);
  };

  const handleDirSubmit = async () => {
    if (!selectedSetId) return;
    try {
      const v = await dirForm.validateFields();
      setSubmitting(true);
      await courseDirectoryApi.create({
        course_set_id: selectedSetId,
        name: v.name,
        parent_id: v.parent_id || null,
      });
      message.success("已创建目录");
      setDirModalOpen(false);
      loadDirTree();
    } catch (e) {
      if (e instanceof Error && (e as unknown as { errorFields?: unknown[] }).errorFields) return;
      message.error(e instanceof Error ? e.message : "操作失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateCourse = () => {
    if (!selectedSetId) return;
    setEditingCourseId(null);
    setCourseMediaFileLabels([]);
    setCourseSubtitleFileLabels([]);
    setCourseLyricsFileLabels([]);
    setCourseFileDetailLoading(false);
    courseForm.setFieldsValue({
      name: "",
      introduction: "",
      directory_id: selectedDirId || (dirTree[0]?.id ?? ""),
      media_file_ids: [],
      subtitle_file_ids: [],
      lyrics_file_ids: [],
    });
    setMediaKind("video");
    setCourseModalOpen(true);
  };

  const handleEditCourse = (c: Course) => {
    setEditingCourseId(c.id);
    const mediaIds = c.media_file_ids?.length ? c.media_file_ids : (c.media_file_id ? [c.media_file_id] : []);
    const subIds = c.subtitle_file_ids?.length ? c.subtitle_file_ids : (c.subtitle_file_id ? [c.subtitle_file_id] : []);
    const lyrIds = c.lyrics_file_ids?.length ? c.lyrics_file_ids : (c.lyrics_file_id ? [c.lyrics_file_id] : []);
    courseForm.setFieldsValue({
      name: c.name,
      introduction: c.introduction,
      directory_id: c.directory_id,
      media_file_ids: mediaIds,
      subtitle_file_ids: subIds,
      lyrics_file_ids: lyrIds,
    });
    setMediaKind(subIds.length > 0 ? "video" : "audio");
    setCourseMediaFileLabels([]);
    setCourseSubtitleFileLabels([]);
    setCourseLyricsFileLabels([]);
    setCourseFileDetailLoading(true);
    setCourseModalOpen(true);
    void (async () => {
      try {
        const [m, s, l] = await Promise.all([
          resolveFileLabels(mediaIds),
          resolveFileLabels(subIds),
          resolveFileLabels(lyrIds),
        ]);
        setCourseMediaFileLabels(m);
        setCourseSubtitleFileLabels(s);
        setCourseLyricsFileLabels(l);
      } finally {
        setCourseFileDetailLoading(false);
      }
    })();
  };

  const fetchMediaFiles = async (page: number = 1, search: string = "", folderIdParam?: string | null) => {
    setMediaFileListLoading(true);
    try {
      const res = await fileApi.getList(
        page,
        mediaFilePagination.pageSize,
        folderIdParam ?? mediaFileFolderId,
        { search: search || undefined, media_type: mediaKind }
      );
      setMediaFileList(res.items ?? []);
      setMediaFilePagination((p) => ({ ...p, current: page, total: res.total ?? 0 }));
    } catch {
      setMediaFileList([]);
    } finally {
      setMediaFileListLoading(false);
    }
  };

  const fetchSubLyricsFiles = async (page: number = 1, search: string = "", folderIdParam?: string | null) => {
    setSubLyricsFileListLoading(true);
    try {
      const res = await fileApi.getList(
        page,
        subLyricsPagination.pageSize,
        folderIdParam ?? subLyricsFolderId,
        { search: search || undefined }
      );
      const list = (res.items ?? []).filter((f) => {
        const name = (f.original_filename || "").toLowerCase();
        return mediaKind === "video" ? name.endsWith(".srt") : name.endsWith(".lrc");
      });
      setSubLyricsFileList(list);
      setSubLyricsPagination((p) => ({ ...p, current: page, total: res.total ?? 0 }));
    } catch {
      setSubLyricsFileList([]);
    } finally {
      setSubLyricsFileListLoading(false);
    }
  };

  useEffect(() => {
    if (mediaFileModalOpen) {
      fileApi.getFolderTree().then((r) => setFolders(r.folders ?? [])).catch(() => {});
      fetchMediaFiles(1, "", mediaFileFolderId);
    }
  }, [mediaFileModalOpen, mediaFileFolderId, mediaKind]);

  useEffect(() => {
    if (subLyricsModalOpen) {
      fileApi.getFolderTree().then((r) => setFolders(r.folders ?? [])).catch(() => {});
      fetchSubLyricsFiles(1, "", subLyricsFolderId);
    }
  }, [subLyricsModalOpen, subLyricsFolderId, mediaKind]);

  const handleCourseSubmit = async () => {
    if (!selectedSetId) return;
    try {
      const v = await courseForm.validateFields();
      setSubmitting(true);
      const mediaIds = (v.media_file_ids ?? []) as string[];
      const subIds = (v.subtitle_file_ids ?? []) as string[];
      const lyrIds = (v.lyrics_file_ids ?? []) as string[];
      if (editingCourseId) {
        await courseApi.update(editingCourseId, {
          name: v.name,
          introduction: v.introduction,
          directory_id: v.directory_id,
          media_file_ids: mediaIds,
          subtitle_file_ids: subIds,
          lyrics_file_ids: lyrIds,
        });
        message.success("已更新课程");
      } else {
        await courseApi.create({
          course_set_id: selectedSetId,
          directory_id: v.directory_id,
          name: v.name,
          introduction: v.introduction || "",
          media_file_ids: mediaIds,
          subtitle_file_ids: mediaKind === "video" ? subIds : undefined,
          lyrics_file_ids: mediaKind === "audio" ? lyrIds : undefined,
        });
        message.success("已创建课程");
      }
      setCourseModalOpen(false);
      setCourseMediaFileLabels([]);
      setCourseSubtitleFileLabels([]);
      setCourseLyricsFileLabels([]);
      setCourseFileDetailLoading(false);
      loadCourses();
    } catch (e) {
      if (e instanceof Error && (e as unknown as { errorFields?: unknown[] }).errorFields) return;
      message.error(e instanceof Error ? e.message : "操作失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteCourse = async (id: string) => {
    try {
      await courseApi.delete(id);
      message.success("已删除课程");
      loadCourses();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "删除失败");
    }
  };

  const treeData = dirTree.map((n) => ({
    key: n.id,
    title: n.name,
    children: n.children?.length ? n.children.map((c) => ({ key: c.id, title: c.name, children: [] })) : undefined,
  }));

  type FileSelectTreeNode = { key: string; title: ReactNode; children?: FileSelectTreeNode[] };
  const buildFileSelectTreeData = (folderList: Folder[]): FileSelectTreeNode[] =>
    folderList.map((folder) => ({
      key: folder.id,
      title: (
        <span className="flex items-center gap-1">
          <FolderOutlined className="text-yellow-500" />
          {folder.name}
        </span>
      ),
      children: folder.children?.length ? buildFileSelectTreeData(folder.children) : undefined,
    }));
  const folderTreeData: FileSelectTreeNode[] = [
    {
      key: "root",
      title: (
        <span className="flex items-center gap-1">
          <FolderOpenOutlined className="text-yellow-500" />
          根目录
        </span>
      ),
      children: buildFileSelectTreeData(folders),
    },
  ];

  const formatDuration = (seconds: number | null) => {
    if (!seconds) return "-";
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, "0")}`;
  };
  const formatSize = (bytes: number) => {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  };
  const fileTypeColorMap: Record<string, string> = {
    audio: "blue",
    video: "purple",
    lyrics: "orange",
    subtitles: "cyan",
  };
  const fileCategoryMap: Record<string, { color: string; label: string }> = {
    original: { color: "blue", label: "原始" },
    extract: { color: "purple", label: "提取" },
    convert: { color: "green", label: "转换" },
    split: { color: "orange", label: "拆分" },
  };
  const mediaFileColumns: ColumnsType<FileRecord> = [
    { title: "文件ID", dataIndex: "id", key: "id", ellipsis: true, width: 120 },
    { title: "文件名", dataIndex: "original_filename", key: "original_filename", ellipsis: true, width: 200 },
    {
      title: "类型",
      dataIndex: "file_type",
      key: "file_type",
      width: 80,
      render: (v: string) => <Tag color={fileTypeColorMap[v] ?? "default"}>{v}</Tag>,
    },
    { title: "时长", dataIndex: "duration", key: "duration", width: 80, render: formatDuration },
    { title: "大小", dataIndex: "file_size", key: "file_size", width: 100, render: formatSize },
    {
      title: "采样率",
      dataIndex: "sample_rate",
      key: "sample_rate",
      width: 100,
      render: (v: number | null) => (v ? `${(v / 1000).toFixed(1)} kHz` : "-"),
    },
    {
      title: "声道",
      dataIndex: "channels",
      key: "channels",
      width: 70,
      render: (v: number | null) =>
        v ? (v === 1 ? "单声道" : v === 2 ? "立体声" : `${v}声道`) : "-",
    },
    { title: "比特率", dataIndex: "bitrate", key: "bitrate", width: 100, render: (v: string | null) => v || "-" },
    {
      title: "音质",
      dataIndex: "is_lossless",
      key: "is_lossless",
      width: 80,
      render: (v: boolean | null) =>
        v === true ? (
          <Tag color="green">无损</Tag>
        ) : v === false ? (
          <Tag color="blue">有损</Tag>
        ) : (
          <Tag>未知</Tag>
        ),
    },
    {
      title: "子文件",
      dataIndex: "children_count",
      key: "children_count",
      width: 80,
      render: (count: number) =>
        count != null && count > 0 ? <Tag color="purple">{count}</Tag> : "-",
    },
    {
      title: "分类",
      dataIndex: "file_category",
      key: "file_category",
      width: 80,
      render: (v: string | undefined) => {
        const config = fileCategoryMap[v || ""];
        return config ? <Tag color={config.color}>{config.label}</Tag> : "-";
      },
    },
    {
      title: "创建时间",
      dataIndex: "created_at",
      key: "created_at",
      width: 180,
      render: (text: string) => new Date(text).toLocaleString(),
    },
  ];
  const subLyricsFileColumns: ColumnsType<FileRecord> = [
    { title: "文件ID", dataIndex: "id", key: "id", ellipsis: true, width: 120 },
    { title: "文件名", dataIndex: "original_filename", key: "original_filename", ellipsis: true, width: 200 },
    {
      title: "类型",
      dataIndex: "file_type",
      key: "file_type",
      width: 80,
      render: (v: string) => <Tag color={fileTypeColorMap[v] ?? "default"}>{v}</Tag>,
    },
    { title: "时长", dataIndex: "duration", key: "duration", width: 80, render: formatDuration },
    { title: "大小", dataIndex: "file_size", key: "file_size", width: 100, render: formatSize },
    {
      title: "采样率",
      dataIndex: "sample_rate",
      key: "sample_rate",
      width: 100,
      render: (v: number | null) => (v ? `${(v / 1000).toFixed(1)} kHz` : "-"),
    },
    {
      title: "声道",
      dataIndex: "channels",
      key: "channels",
      width: 70,
      render: (v: number | null) =>
        v ? (v === 1 ? "单声道" : v === 2 ? "立体声" : `${v}声道`) : "-",
    },
    { title: "比特率", dataIndex: "bitrate", key: "bitrate", width: 100, render: (v: string | null) => v || "-" },
    {
      title: "音质",
      dataIndex: "is_lossless",
      key: "is_lossless",
      width: 80,
      render: (v: boolean | null) =>
        v === true ? (
          <Tag color="green">无损</Tag>
        ) : v === false ? (
          <Tag color="blue">有损</Tag>
        ) : (
          <Tag>未知</Tag>
        ),
    },
    {
      title: "子文件",
      dataIndex: "children_count",
      key: "children_count",
      width: 80,
      render: (count: number) =>
        count != null && count > 0 ? <Tag color="purple">{count}</Tag> : "-",
    },
    {
      title: "分类",
      dataIndex: "file_category",
      key: "file_category",
      width: 80,
      render: (v: string | undefined) => {
        const config = fileCategoryMap[v || ""];
        return config ? <Tag color={config.color}>{config.label}</Tag> : "-";
      },
    },
    {
      title: "创建时间",
      dataIndex: "created_at",
      key: "created_at",
      width: 180,
      render: (text: string) => new Date(text).toLocaleString(),
    },
  ];

  const dirOptionsForForm = (function flatten(nodes: CourseDirectoryTreeItem[], prefix = ""): { value: string; label: string }[] {
    return nodes.flatMap((n) => [
      { value: n.id, label: prefix + n.name },
      ...(n.children?.length ? flatten(n.children, prefix + "  ") : []),
    ]);
  })(dirTree);

  return (
    <div className="space-y-4">
      <Title level={5}>课程管理</Title>

      <div className="flex gap-4 flex-wrap">
        <Card title="课程集" size="small" className="w-64 flex-shrink-0">
          <Button type="primary" icon={<PlusOutlined />} onClick={handleCreateSet} className="mb-2 w-full">
            新建课程集
          </Button>
          <List
            size="small"
            dataSource={courseSets}
            renderItem={(s) => (
              <List.Item
                className="cursor-pointer"
                onClick={() => setSelectedSetId(s.id)}
                style={{ backgroundColor: selectedSetId === s.id ? "#e6f4ff" : undefined }}
                actions={[
                  <Button type="link" size="small" icon={<EditOutlined />} onClick={(ev) => { ev.stopPropagation(); handleEditSet(s); }} />,
                  <Popconfirm title="确定删除该课程集？" onConfirm={() => handleDeleteSet(s.id)}>
                    <Button type="link" size="small" danger icon={<DeleteOutlined />} onClick={(ev) => ev.stopPropagation()} />
                  </Popconfirm>,
                ]}
              >
                <Text ellipsis>{s.name}</Text>
              </List.Item>
            )}
          />
        </Card>

        {selectedSetId && (
          <>
            <Card title="目录" size="small" className="w-56 flex-shrink-0">
              <Button type="default" icon={<FolderOutlined />} onClick={handleCreateDir} className="mb-2 w-full" size="small">
                新建目录
              </Button>
              {dirTree.length === 0 ? (
                <Empty description="暂无目录" image={Empty.PRESENTED_IMAGE_SIMPLE} />
              ) : (
                <Tree
                  treeData={treeData}
                  selectedKeys={selectedDirId ? [selectedDirId] : []}
                  onSelect={(keys) => setSelectedDirId(keys[0] as string | null) ?? null}
                  blockNode
                />
              )}
            </Card>

            <Card title="课程列表" size="small" className="flex-1 min-w-0">
              <div className="flex justify-between items-center mb-2">
                <span />
                <Button type="primary" icon={<PlusOutlined />} onClick={handleCreateCourse}>
                  新建课程
                </Button>
              </div>
              {loading ? (
                <Spin />
              ) : courses.length === 0 ? (
                <Empty description="该目录下暂无课程" />
              ) : (
                <List
                  size="small"
                  dataSource={courses}
                  renderItem={(c) => (
                    <List.Item
                      actions={[
                        <Button type="link" size="small" icon={<PlayCircleOutlined />} onClick={() => navigate(`/study/${c.id}`)}>
                          进入学习
                        </Button>,
                        <Button type="link" size="small" icon={<BulbOutlined />} onClick={() => navigate(`/interpretation?courseId=${c.id}`)}>
                          解读
                        </Button>,
                        <Button type="link" size="small" icon={<EditOutlined />} onClick={() => handleEditCourse(c)} />,
                        <Popconfirm title="确定删除该课程？" onConfirm={() => handleDeleteCourse(c.id)}>
                          <Button type="link" size="small" danger icon={<DeleteOutlined />} />
                        </Popconfirm>,
                      ]}
                    >
                      <List.Item.Meta title={c.name} description={c.introduction ? c.introduction.slice(0, 80) + (c.introduction.length > 80 ? "…" : "") : undefined} />
                    </List.Item>
                  )}
                />
              )}
            </Card>
          </>
        )}
      </div>

      <Modal
        title={editingSetId ? "编辑课程集" : "新建课程集"}
        open={setModalOpen}
        onCancel={() => setSetModalOpen(false)}
        onOk={handleSetSubmit}
        confirmLoading={submitting}
        destroyOnClose
      >
        <Form form={setForm} layout="vertical">
          <Form.Item name="name" label="名称" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="introduction" label="介绍">
            <TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="新建目录"
        open={dirModalOpen}
        onCancel={() => setDirModalOpen(false)}
        onOk={handleDirSubmit}
        confirmLoading={submitting}
        destroyOnClose
      >
        <Form form={dirForm} layout="vertical">
          <Form.Item name="parent_id" label="父目录">
            <Select allowClear options={dirOptionsForForm} placeholder="不选为根目录" />
          </Form.Item>
          <Form.Item name="name" label="目录名称" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={editingCourseId ? "编辑课程" : "新建课程"}
        open={courseModalOpen}
        onCancel={() => {
          setCourseModalOpen(false);
          setCourseMediaFileLabels([]);
          setCourseSubtitleFileLabels([]);
          setCourseLyricsFileLabels([]);
          setCourseFileDetailLoading(false);
        }}
        onOk={handleCourseSubmit}
        confirmLoading={submitting}
        width={620}
        destroyOnHidden
      >
        <Form form={courseForm} layout="vertical">
          <Form.Item name="directory_id" label="所属目录" rules={[{ required: true, message: "请选择目录" }]}>
            <Select
              options={dirOptionsForForm}
              placeholder={dirOptionsForForm.length === 0 ? "请先在左侧新建目录" : "选择目录"}
              disabled={dirOptionsForForm.length === 0}
            />
          </Form.Item>
          <Form.Item name="name" label="课程名称" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="introduction" label="介绍">
            <TextArea rows={2} />
          </Form.Item>
          <Form.Item label="类型">
            <Select
              value={mediaKind}
              onChange={(k) => {
                setMediaKind(k);
                courseForm.setFieldsValue({
                  subtitle_file_ids: [],
                  lyrics_file_ids: [],
                });
                setCourseSubtitleFileLabels([]);
                setCourseLyricsFileLabels([]);
              }}
              options={[
                { value: "video", label: "视频 + 字幕 (.srt)" },
                { value: "audio", label: "音频 + 歌词 (.lrc)" },
              ]}
              style={{ width: 200 }}
            />
          </Form.Item>
          <Form.Item
            name="media_file_ids"
            label={mediaKind === "video" ? "视频文件" : "音频文件"}
            rules={[
              {
                validator: (_, val: string[] | undefined) =>
                  (Array.isArray(val) && val.length >= 1) ? Promise.resolve() : Promise.reject(new Error("请至少选择一个媒体文件")),
              },
            ]}
          >
            <div className="space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <Button
                  type="default"
                  icon={<FileOutlined />}
                  onClick={() => {
                    setTempSelectedMediaIds(courseForm.getFieldValue("media_file_ids") ?? []);
                    setMediaFileModalOpen(true);
                  }}
                >
                  {mediaKind === "video" ? "选择视频文件（可多选）" : "选择音频文件（可多选）"}
                </Button>
                <span className="text-gray-500">
                  已选 {(courseForm.getFieldValue("media_file_ids") ?? []).length} 个
                </span>
                {courseFileDetailLoading && <Spin size="small" />}
              </div>
              {courseMediaFileLabels.length > 0 && (
                <div className="rounded border border-gray-200 bg-gray-50/80 px-3 py-2 max-h-36 overflow-y-auto">
                  <div className="text-xs text-gray-500 mb-1">
                    {mediaKind === "video" ? "已选视频" : "已选音频"}
                  </div>
                  <ul className="text-sm space-y-0.5 m-0 pl-4 list-disc">
                    {courseMediaFileLabels.map((x) => (
                      <li key={x.id} className="truncate" title={x.label}>
                        {x.label}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </Form.Item>
          {mediaKind === "video" && (
            <Form.Item name="subtitle_file_ids" label="字幕文件 (.srt)">
              <div className="space-y-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <Button
                    type="default"
                    icon={<FileOutlined />}
                    onClick={() => {
                      setTempSelectedSubLyricsIds(courseForm.getFieldValue("subtitle_file_ids") ?? []);
                      setSubLyricsModalOpen(true);
                    }}
                  >
                    选择字幕文件（可多选）
                  </Button>
                  <span className="text-gray-500">
                    已选 {(courseForm.getFieldValue("subtitle_file_ids") ?? []).length} 个
                  </span>
                </div>
                {courseSubtitleFileLabels.length > 0 && (
                  <div className="rounded border border-gray-200 bg-gray-50/80 px-3 py-2 max-h-36 overflow-y-auto">
                    <div className="text-xs text-gray-500 mb-1">已选字幕</div>
                    <ul className="text-sm space-y-0.5 m-0 pl-4 list-disc">
                      {courseSubtitleFileLabels.map((x) => (
                        <li key={x.id} className="truncate" title={x.label}>
                          {x.label}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </Form.Item>
          )}
          {mediaKind === "audio" && (
            <Form.Item name="lyrics_file_ids" label="歌词文件 (.lrc)">
              <div className="space-y-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <Button
                    type="default"
                    icon={<FileOutlined />}
                    onClick={() => {
                      setTempSelectedSubLyricsIds(courseForm.getFieldValue("lyrics_file_ids") ?? []);
                      setSubLyricsModalOpen(true);
                    }}
                  >
                    选择歌词文件（可多选）
                  </Button>
                  <span className="text-gray-500">
                    已选 {(courseForm.getFieldValue("lyrics_file_ids") ?? []).length} 个
                  </span>
                </div>
                {courseLyricsFileLabels.length > 0 && (
                  <div className="rounded border border-gray-200 bg-gray-50/80 px-3 py-2 max-h-36 overflow-y-auto">
                    <div className="text-xs text-gray-500 mb-1">已选歌词</div>
                    <ul className="text-sm space-y-0.5 m-0 pl-4 list-disc">
                      {courseLyricsFileLabels.map((x) => (
                        <li key={x.id} className="truncate" title={x.label}>
                          {x.label}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </Form.Item>
          )}
        </Form>
      </Modal>

      <Modal
        title={mediaKind === "video" ? "选择视频文件（可多选）" : "选择音频文件（可多选）"}
        open={mediaFileModalOpen}
        onCancel={() => {
          setMediaFileModalOpen(false);
          setTempSelectedMediaIds([]);
        }}
        onOk={() => {
          courseForm.setFieldsValue({ media_file_ids: tempSelectedMediaIds });
          void resolveFileLabels(tempSelectedMediaIds).then(setCourseMediaFileLabels);
          setMediaFileModalOpen(false);
          setTempSelectedMediaIds([]);
        }}
        okText="确定"
        cancelText="取消"
        width={900}
        okButtonProps={{ disabled: tempSelectedMediaIds.length === 0 }}
        zIndex={1100}
      >
        <div className="flex gap-4" style={{ minHeight: 320 }}>
          <div
            className="flex-shrink-0 flex flex-col rounded border border-gray-200 bg-gray-50/50"
            style={{ width: 200 }}
          >
            <div className="px-3 py-2 border-b border-gray-200 font-medium text-sm">目录</div>
            <div className="flex-1 overflow-auto p-2">
              <Tree
                treeData={folderTreeData}
                selectedKeys={[mediaFileFolderId ?? "root"]}
                expandedKeys={fileTreeExpandedKeys}
                onExpand={(keys) => setFileTreeExpandedKeys(keys as string[])}
                onSelect={(keys) => {
                  const key = keys[0];
                  if (key) setMediaFileFolderId(key === "root" ? null : (key as string));
                }}
                blockNode
              />
            </div>
          </div>
          <div className="flex-1 flex flex-col min-w-0">
            <div className="mb-2 flex items-center gap-2">
              <Input.Search
                placeholder="搜索文件名..."
                value={mediaFileSearch}
                onChange={(e) => setMediaFileSearch(e.target.value)}
                onSearch={(v) => fetchMediaFiles(1, v, mediaFileFolderId)}
                allowClear
              />
              <span className="text-gray-500 text-sm">已选 {tempSelectedMediaIds.length} 个</span>
            </div>
            <Table
              columns={mediaFileColumns}
              dataSource={mediaFileList}
              rowKey="id"
              size="small"
              loading={mediaFileListLoading}
              rowSelection={{
                selectedRowKeys: tempSelectedMediaIds,
                onChange: (keys) => setTempSelectedMediaIds(keys as string[]),
              }}
              pagination={{
                current: mediaFilePagination.current,
                pageSize: mediaFilePagination.pageSize,
                total: mediaFilePagination.total,
                showSizeChanger: false,
                showTotal: (total) => `共 ${total} 个文件`,
                onChange: (page) => fetchMediaFiles(page, mediaFileSearch, mediaFileFolderId),
              }}
              scroll={{ x: 1100, y: 260 }}
            />
          </div>
        </div>
      </Modal>

      <Modal
        title={mediaKind === "video" ? "选择字幕文件 (.srt)（可多选）" : "选择歌词文件 (.lrc)（可多选）"}
        open={subLyricsModalOpen}
        onCancel={() => {
          setSubLyricsModalOpen(false);
          setTempSelectedSubLyricsIds([]);
        }}
        onOk={() => {
          if (mediaKind === "video") {
            courseForm.setFieldsValue({ subtitle_file_ids: tempSelectedSubLyricsIds });
            void resolveFileLabels(tempSelectedSubLyricsIds).then(setCourseSubtitleFileLabels);
          } else {
            courseForm.setFieldsValue({ lyrics_file_ids: tempSelectedSubLyricsIds });
            void resolveFileLabels(tempSelectedSubLyricsIds).then(setCourseLyricsFileLabels);
          }
          setSubLyricsModalOpen(false);
          setTempSelectedSubLyricsIds([]);
        }}
        okText="确定"
        cancelText="取消"
        width={900}
        zIndex={1100}
      >
        <div className="flex gap-4" style={{ minHeight: 320 }}>
          <div
            className="flex-shrink-0 flex flex-col rounded border border-gray-200 bg-gray-50/50"
            style={{ width: 200 }}
          >
            <div className="px-3 py-2 border-b border-gray-200 font-medium text-sm">目录</div>
            <div className="flex-1 overflow-auto p-2">
              <Tree
                treeData={folderTreeData}
                selectedKeys={[subLyricsFolderId ?? "root"]}
                expandedKeys={fileTreeExpandedKeys}
                onExpand={(keys) => setFileTreeExpandedKeys(keys as string[])}
                onSelect={(keys) => {
                  const key = keys[0];
                  if (key) setSubLyricsFolderId(key === "root" ? null : (key as string));
                }}
                blockNode
              />
            </div>
          </div>
          <div className="flex-1 flex flex-col min-w-0">
            <div className="mb-2 flex items-center gap-2">
              <Input.Search
                placeholder="搜索文件名..."
                value={subLyricsSearch}
                onChange={(e) => setSubLyricsSearch(e.target.value)}
                onSearch={(v) => fetchSubLyricsFiles(1, v, subLyricsFolderId)}
                allowClear
              />
              <span className="text-gray-500 text-sm">已选 {tempSelectedSubLyricsIds.length} 个</span>
            </div>
            <Table
              columns={subLyricsFileColumns}
              dataSource={subLyricsFileList}
              rowKey="id"
              size="small"
              loading={subLyricsFileListLoading}
              rowSelection={{
                selectedRowKeys: tempSelectedSubLyricsIds,
                onChange: (keys) => setTempSelectedSubLyricsIds(keys as string[]),
              }}
              pagination={{
                current: subLyricsPagination.current,
                pageSize: subLyricsPagination.pageSize,
                total: subLyricsPagination.total,
                showSizeChanger: false,
                showTotal: (total) => `共 ${total} 个文件`,
                onChange: (page) => fetchSubLyricsFiles(page, subLyricsSearch, subLyricsFolderId),
              }}
              scroll={{ x: 1100, y: 260 }}
            />
          </div>
        </div>
      </Modal>
    </div>
  );
}
