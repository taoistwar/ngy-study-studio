import { useState, useEffect, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import {
  Card,
  Button,
  Select,
  Slider,
  Typography,
  Spin,
  Input,
  Alert,
  Modal,
  Tree,
  Table,
  Checkbox,
  Tabs,
  Tag,
  Progress,
  message,
} from "antd";
import {
  CustomerServiceOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  FolderOutlined,
  FolderOpenOutlined,
  FileOutlined,
} from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import {
  ttsApi,
  ttsRecordApi,
  fileApi,
  type Folder,
  type TTSVoice,
  type TTSTaskProgress,
} from "@/services/api";
import { languageLabel, useLanguages } from "@/services/languages";
import type { FileRecord } from "@/types";

const { Title, Paragraph, Text } = Typography;
const { TextArea } = Input;

// TTS 模型支持的语言代码（Auto 是模型自己的语言探测哨兵值，原样透传），
// 展示文案由 /api/languages 提供
const TTS_LANGUAGE_CODES = ["zh", "en"];

// 语速倍率范围，与后端 api/tts/model.py 的 SPEED_MIN/SPEED_MAX 保持一致
const SPEED_MIN = 0.5;
const SPEED_MAX = 2.0;
const SPEED_STEP = 0.05;

// Fallback if API fails (builtin voices)
const DEFAULT_VOICES: TTSVoice[] = [
  { id: "Vivian", name: "薇薇安 - 明亮清晰，适合快语速", type: "builtin" },
  { id: "Serena", name: "Serena - 温暖柔和，适合旁白/知识类", type: "builtin" },
  { id: "Uncle_Fu", name: "福叔 - 低沉稳重，适合正式叙述", type: "builtin" },
  { id: "Dylan", name: "Dylan - 北京话，口语感", type: "builtin" },
  { id: "Eric", name: "Eric - 成都话，轻松对话", type: "builtin" },
  { id: "Ryan", name: "Ryan - 英文男声，有节奏感", type: "builtin" },
  { id: "Aiden", name: "Aiden - 美式男声，阳光清晰", type: "builtin" },
  { id: "Ono_Anna", name: "Ono Anna - 日文，轻快礼貌", type: "builtin" },
  { id: "Sohee", name: "Sohee - 韩文，温暖细腻", type: "builtin" },
];

type Status = "idle" | "loading" | "success" | "error";

const OFFLINE_TTS_STORAGE_KEY = "offline-tts-state";

interface StoredTTSState {
  status: Status;
  result: FileRecord | null;
  error: string;
  text: string;
  speaker?: string;
  voiceId?: string;
  language: string;
  speed?: number;
  linkAsChild: boolean;
  folderId: string | null;
  parentId: string | null;
  parentFile: FileRecord | null;
}

function loadStoredState(): Partial<StoredTTSState> | null {
  try {
    const raw = sessionStorage.getItem(OFFLINE_TTS_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Partial<StoredTTSState>;
  } catch {
    return null;
  }
}

function saveStoredState(state: StoredTTSState) {
  try {
    sessionStorage.setItem(OFFLINE_TTS_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

function clearStoredState() {
  try {
    sessionStorage.removeItem(OFFLINE_TTS_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export default function OfflineTTS() {
  const navigate = useNavigate();
  const languages = useLanguages();
  const languageOptions = [
    ...TTS_LANGUAGE_CODES.map((code) => ({
      value: code,
      label: languageLabel(languages, code) || code,
    })),
    { value: "Auto", label: "自动检测" },
  ];
  const [text, setText] = useState("");
  const [voiceId, setVoiceId] = useState("Vivian");
  const [language, setLanguage] = useState("zh");
  const [speed, setSpeed] = useState(1.0);
  const [linkAsChild, setLinkAsChild] = useState(false);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [parentId, setParentId] = useState<string | null>(null);
  const [parentFile, setParentFile] = useState<FileRecord | null>(null);

  const [voices, setVoices] = useState<TTSVoice[]>(DEFAULT_VOICES);
  const [status, setStatus] = useState<Status>("idle");
  const [result, setResult] = useState<FileRecord | null>(null);
  const [error, setError] = useState<string>("");
  const [taskProgress, setTaskProgress] = useState<TTSTaskProgress | null>(null);
  // 单句合成提交后留在本页（便于连续提交多篇），用这个状态给出「查看进度」入口
  const [submitting, setSubmitting] = useState(false);
  const [submittedRecord, setSubmittedRecord] = useState<{ id: string; total: number } | null>(null);
  // 生成语音前必须让用户给这条合成记录起个名称，避免用正文当标题难以区分
  const [titleModalVisible, setTitleModalVisible] = useState(false);
  const [recordTitle, setRecordTitle] = useState("");

  const [folderModalVisible, setFolderModalVisible] = useState(false);
  const [parentModalVisible, setParentModalVisible] = useState(false);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [folderTreeExpandedKeys, setFolderTreeExpandedKeys] = useState<string[]>(["root"]);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);

  const [mainFiles, setMainFiles] = useState<FileRecord[]>([]);
  const [mainFilesLoading, setMainFilesLoading] = useState(false);
  const [mainFilesPagination, setMainFilesPagination] = useState({ current: 1, pageSize: 20, total: 0 });
  const [mainFilesSearch, setMainFilesSearch] = useState("");
  const [mainFilesFolderId, setMainFilesFolderId] = useState<string | null>(null);
  const [tempSelectedParentFile, setTempSelectedParentFile] = useState<FileRecord | null>(null);

  // 配音模式：字幕/歌词文件选择
  const [activeTab, setActiveTab] = useState<string>("single");
  const [dubFile, setDubFile] = useState<FileRecord | null>(null);
  const [dubFileModalVisible, setDubFileModalVisible] = useState(false);
  const [dubFiles, setDubFiles] = useState<FileRecord[]>([]);
  const [dubFilesLoading, setDubFilesLoading] = useState(false);
  const [dubFilesPagination, setDubFilesPagination] = useState({ current: 1, pageSize: 20, total: 0 });
  const [dubFilesSearch, setDubFilesSearch] = useState("");
  const [dubFilesFolderId, setDubFilesFolderId] = useState<string | null>(null);
  const [tempSelectedDubFile, setTempSelectedDubFile] = useState<FileRecord | null>(null);

  const loadVoices = () => {
    ttsApi.getVoices().then((res) => setVoices(res.voices)).catch(() => {});
  };

  useEffect(() => {
    loadVoices();
  }, []);

  // Keep voiceId in sync with loaded voices (e.g. after clone or when stored id no longer exists)
  useEffect(() => {
    if (voices.length === 0) return;
    const exists = voices.some((v) => v.id === voiceId);
    if (!exists) setVoiceId(voices[0].id);
  }, [voices]);

  // 进入页面时恢复上次结果（例如从文件详情页回退）
  useEffect(() => {
    const stored = loadStoredState();
    if (!stored) return;
    if (stored.status != null) setStatus(stored.status);
    if (stored.result != null) setResult(stored.result);
    if (stored.error != null) setError(stored.error);
    if (stored.text != null) setText(stored.text);
    const savedVoiceId = stored.voiceId ?? stored.speaker;
    if (savedVoiceId != null) setVoiceId(savedVoiceId);
    if (stored.language != null) setLanguage(stored.language);
    if (stored.speed != null) setSpeed(stored.speed);
    if (stored.linkAsChild != null) setLinkAsChild(stored.linkAsChild);
    if (stored.folderId != null) setFolderId(stored.folderId);
    if (stored.parentId != null) setParentId(stored.parentId);
    if (stored.parentFile != null) setParentFile(stored.parentFile);
  }, []);

  // 有结果或错误时写入 sessionStorage，便于回退后恢复
  useEffect(() => {
    if (status === "success" && result) {
      saveStoredState({
        status,
        result,
        error,
        text,
        voiceId,
        language,
        speed,
        linkAsChild,
        folderId,
        parentId,
        parentFile,
      });
    } else if (status === "error") {
      saveStoredState({
        status,
        result: null,
        error,
        text,
        voiceId,
        language,
        speed,
        linkAsChild,
        folderId,
        parentId,
        parentFile,
      });
    }
  }, [
    status,
    result,
    error,
    text,
    voiceId,
    language,
    speed,
    linkAsChild,
    folderId,
    parentId,
    parentFile,
  ]);

  useEffect(() => {
    if (folderModalVisible) {
      fileApi.getFolderTree().then((res) => setFolders(res.folders)).catch(() => {});
      setSelectedFolderId(folderId);
    }
  }, [folderModalVisible]);

  useEffect(() => {
    if (parentModalVisible) {
      fileApi.getFolderTree().then((res) => setFolders(res.folders)).catch(() => {});
      fetchMainFiles(1, "", mainFilesFolderId);
    }
  }, [parentModalVisible, mainFilesFolderId]);

  useEffect(() => {
    if (dubFileModalVisible) {
      fileApi.getFolderTree().then((res) => setFolders(res.folders)).catch(() => {});
      fetchDubFiles(1, "", dubFilesFolderId);
    }
  }, [dubFileModalVisible, dubFilesFolderId]);

  const fetchMainFiles = async (page: number = 1, search: string = "", folderIdParam?: string | null) => {
    setMainFilesLoading(true);
    try {
      const response = await fileApi.getList(
        page,
        mainFilesPagination.pageSize,
        folderIdParam ?? mainFilesFolderId,
        { search: search || undefined }
      );
      setMainFiles(response.items);
      setMainFilesPagination((prev) => ({ ...prev, current: page, total: response.total }));
    } catch (err) {
      console.error("Failed to fetch files:", err);
    } finally {
      setMainFilesLoading(false);
    }
  };

  const isSubtitleOrLyrics = (record: FileRecord) => {
    const name = (record.original_filename || "").toLowerCase();
    return name.endsWith(".srt") || name.endsWith(".lrc");
  };

  const fetchDubFiles = async (page: number = 1, search: string = "", folderIdParam?: string | null) => {
    setDubFilesLoading(true);
    try {
      const response = await fileApi.getList(
        page,
        dubFilesPagination.pageSize,
        folderIdParam ?? dubFilesFolderId,
        { search: search || undefined }
      );
      const filtered = (response.items as FileRecord[]).filter(isSubtitleOrLyrics);
      setDubFiles(filtered);
      setDubFilesPagination((prev) => ({ ...prev, current: page, total: response.total }));
    } catch (err) {
      console.error("Failed to fetch files:", err);
    } finally {
      setDubFilesLoading(false);
    }
  };

  const formatDuration = (seconds: number | null) => {
    if (!seconds) return "-";
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, "0")}`;
  };

  const formatElapsed = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = Math.round(seconds % 60);
    return mins > 0 ? `${mins} 分 ${secs} 秒` : `${secs} 秒`;
  };

  const formatSize = (bytes: number) => {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  };

  const isAudioOrVideo = (record: FileRecord) =>
    record.file_type === "audio" || record.file_type === "video";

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

  const folderTreeData = [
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
  const mainFileColumns: ColumnsType<FileRecord> = [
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

  /** 点击「生成语音」先做参数校验，通过后打开名称输入弹窗。 */
  const handleOpenTitleModal = () => {
    const trimmed = text.trim();
    if (!trimmed) {
      setError("请输入要合成的文本");
      setStatus("error");
      return;
    }
    if (linkAsChild && !parentId) {
      setError("已勾选「关联为子文件」，请先选择父文件");
      setStatus("error");
      return;
    }
    setRecordTitle("");
    setTitleModalVisible(true);
  };

  /** 名称必填：为空时保持弹窗打开并提示，确认后再真正提交。 */
  const handleConfirmTitle = () => {
    const title = recordTitle.trim();
    if (!title) {
      message.warning("请输入合成记录名称");
      return;
    }
    setTitleModalVisible(false);
    void handleGenerate(title);
  };

  /**
   * 提交离线合成：后端创建「合成记录」并按 ~100 字拆成片段任务排队执行。
   * 页面不等待合成完成，直接跳到记录详情，刷新/重启后仍能继续看进度。
   */
  const handleGenerate = async (title: string) => {
    const trimmed = text.trim();
    if (!trimmed) {
      setError("请输入要合成的文本");
      setStatus("error");
      return;
    }
    if (linkAsChild && !parentId) {
      setError("已勾选「关联为子文件」，请先选择父文件");
      setStatus("error");
      return;
    }

    setSubmitting(true);
    setError("");
    setSubmittedRecord(null);
    try {
      const record = await ttsRecordApi.create({
        text: trimmed,
        title,
        voice_id: voiceId,
        language,
        speed,
        folder_id: folderId || undefined,
        parent_id: linkAsChild ? parentId || undefined : undefined,
        link_as_child: linkAsChild,
      });
      setSubmittedRecord({ id: record.id, total: record.total });
      setText("");
      setRecordTitle("");
      setStatus("idle");
      message.success(`已提交合成任务（共 ${record.total} 段），片段会排队合成`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "提交合成任务失败";
      setError(msg);
      setStatus("error");
      message.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = () => {
    clearStoredState();
    setStatus("idle");
    setResult(null);
    setError("");
    setTaskProgress(null);
  };

  const handleDubSubmit = async () => {
    if (!dubFile) {
      setError("请选择字幕文件 (.srt) 或歌词文件 (.lrc)");
      setStatus("error");
      return;
    }
    const name = (dubFile.original_filename || "").toLowerCase();
    if (!name.endsWith(".srt") && !name.endsWith(".lrc")) {
      setError("请选择 .srt 字幕文件或 .lrc 歌词文件");
      setStatus("error");
      return;
    }
    setStatus("loading");
    setResult(null);
    setError("");
    setTaskProgress(null);
    try {
      const fileRecord = await ttsApi.dub(
        {
          subtitle_file_id: name.endsWith(".srt") ? dubFile.id : undefined,
          lyrics_file_id: name.endsWith(".lrc") ? dubFile.id : undefined,
          voice_id: voiceId,
          language,
          speed,
          folder_id: folderId || undefined,
        },
        setTaskProgress
      );
      setResult(fileRecord);
      setStatus("success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "配音合成失败";
      setError(msg);
      setStatus("error");
    }
  };

  const handleConfirmFolder = () => {
    setFolderId(selectedFolderId === "root" ? null : selectedFolderId);
    setFolderModalVisible(false);
  };

  const handleConfirmParent = () => {
    if (tempSelectedParentFile) {
      setParentId(tempSelectedParentFile.id);
      setParentFile(tempSelectedParentFile);
    }
    setParentModalVisible(false);
    setTempSelectedParentFile(null);
  };

  const getFolderName = (id: string | null) => {
    if (!id || id === "root") return "根目录";
    const find = (list: Folder[]): string | null => {
      for (const f of list) {
        if (f.id === id) return f.name;
        if (f.children?.length) {
          const found = find(f.children);
          if (found) return found;
        }
      }
      return null;
    };
    return find(folders) ?? id;
  };

  const dubFileColumns: ColumnsType<FileRecord> = [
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

  return (
    <div className="max-w-5xl mx-auto">
      <Title level={3}>离线 TTS</Title>
      <Paragraph className="text-gray-500">
        使用 Qwen3-TTS-1.7B 模型将文本转为语音。支持单句合成与字幕/歌词配音（按时间轴对齐），生成文件自动加入文件管理。
      </Paragraph>

      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        className="mb-4"
        items={[
          {
            key: "single",
            label: "单句 TTS",
            children: (
              <Card className="mb-6">
                <div className="mb-4">
                  <label className="block mb-2 font-medium">输入文本</label>
                  <TextArea
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    placeholder="输入要合成的文本..."
                    rows={5}
                    className="w-full"
                  />
                </div>

                <div className="mb-4">
                  <label className="block mb-2 font-medium">音色</label>
                  <Select
                    value={voiceId}
                    onChange={setVoiceId}
                    options={voices.map((v) => ({
                      value: v.id,
                      label:
                        v.type === "cloned"
                          ? `${v.name} (克隆)`
                          : v.type === "designed"
                            ? `${v.name} (设计)`
                            : v.name,
                    }))}
                    className="w-full max-w-md"
                  />
                </div>

                <div className="mb-4">
                  <label className="block mb-2 font-medium">语言</label>
                  <Select
                    value={language}
                    onChange={setLanguage}
                    options={languageOptions}
                    className="w-full max-w-xs"
                  />
                </div>

                <div className="mb-4">
                  <label className="block mb-2 font-medium">
                    语速 <Text type="secondary">{speed.toFixed(2)}x</Text>
                  </label>
                  <div className="max-w-xs">
                    <Slider
                      value={speed}
                      onChange={setSpeed}
                      min={SPEED_MIN}
                      max={SPEED_MAX}
                      step={SPEED_STEP}
                      marks={{ 0.5: "0.5x", 1: "1x", 1.5: "1.5x", 2: "2x" }}
                      tooltip={{ formatter: (v) => (v == null ? "" : `${v.toFixed(2)}x`) }}
                    />
                  </div>
                  <div className="text-gray-400 text-xs">小于 1 变慢，大于 1 变快（变速保持音高不变）</div>
                </div>

                <div className="mb-4 flex flex-wrap items-center gap-4">
                  <Button
                    type="default"
                    icon={<FolderOutlined />}
                    onClick={() => {
                      setFolderModalVisible(true);
                      setSelectedFolderId(folderId);
                    }}
                  >
                    {folderId ? `保存到: ${getFolderName(folderId)}` : "选择保存文件夹（可选）"}
                  </Button>
                  <Checkbox checked={linkAsChild} onChange={(e) => setLinkAsChild(e.target.checked)}>
                    关联为子文件
                  </Checkbox>
                  {linkAsChild && (
                    <Button
                      type="default"
                      icon={<FileOutlined />}
                      onClick={() => {
                        setParentModalVisible(true);
                        setTempSelectedParentFile(null);
                      }}
                    >
                      {parentFile ? parentFile.original_filename : "选择父文件"}
                    </Button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 mt-4">
                  <Button
                    type="primary"
                    size="large"
                    icon={<CustomerServiceOutlined />}
                    loading={submitting}
                    onClick={handleOpenTitleModal}
                    disabled={submitting}
                  >
                    生成语音
                  </Button>
                  <Button size="large" onClick={() => navigate("/tts-records")}>
                    合成记录
                  </Button>
                </div>
                <div className="text-gray-400 text-xs mt-2">
                  提交后按约 100 字拆成多个片段任务排队合成。可在「合成记录」页查看进度、重做单段或重新拼接，
                  刷新页面或重启服务都不会丢。
                </div>
                {status === "error" && error && (
                  <Alert type="error" showIcon message={error} className="mt-3" />
                )}
                {submittedRecord && (
                  <Alert
                    type="success"
                    showIcon
                    className="mt-3"
                    message={`已提交合成任务（共 ${submittedRecord.total} 段）`}
                    description="片段会按顺序排队合成，全部完成后自动拼成整段音频。可以继续提交下一篇，任务会排队执行。"
                    action={
                      <Button
                        size="small"
                        type="primary"
                        onClick={() => navigate(`/tts-records/${submittedRecord.id}`)}
                      >
                        查看进度
                      </Button>
                    }
                  />
                )}
              </Card>
            ),
          },
          {
            key: "dub",
            label: "字幕/歌词配音",
            children: (
              <Card className="mb-6">
                <Paragraph type="secondary" className="mb-4">
                  选择字幕 (.srt) 或歌词 (.lrc) 文件，再选择音色，将按每行开始时间生成配音并合成一条音频。
                </Paragraph>
                <div className="mb-4">
                  <label className="block mb-2 font-medium">字幕/歌词文件</label>
                  <Button
                    type="default"
                    icon={<FileOutlined />}
                    onClick={() => {
                      setDubFileModalVisible(true);
                      setTempSelectedDubFile(null);
                    }}
                  >
                    {dubFile ? dubFile.original_filename : "选择字幕或歌词文件 (.srt / .lrc)"}
                  </Button>
                </div>

                <div className="mb-4">
                  <label className="block mb-2 font-medium">音色</label>
                  <Select
                    value={voiceId}
                    onChange={setVoiceId}
                    options={voices.map((v) => ({
                      value: v.id,
                      label:
                        v.type === "cloned"
                          ? `${v.name} (克隆)`
                          : v.type === "designed"
                            ? `${v.name} (设计)`
                            : v.name,
                    }))}
                    className="w-full max-w-md"
                  />
                </div>

                <div className="mb-4">
                  <label className="block mb-2 font-medium">语言</label>
                  <Select
                    value={language}
                    onChange={setLanguage}
                    options={languageOptions}
                    className="w-full max-w-xs"
                  />
                </div>

                <div className="mb-4">
                  <label className="block mb-2 font-medium">
                    语速 <Text type="secondary">{speed.toFixed(2)}x</Text>
                  </label>
                  <div className="max-w-xs">
                    <Slider
                      value={speed}
                      onChange={setSpeed}
                      min={SPEED_MIN}
                      max={SPEED_MAX}
                      step={SPEED_STEP}
                      marks={{ 0.5: "0.5x", 1: "1x", 1.5: "1.5x", 2: "2x" }}
                      tooltip={{ formatter: (v) => (v == null ? "" : `${v.toFixed(2)}x`) }}
                    />
                  </div>
                  <div className="text-gray-400 text-xs">
                    小于 1 变慢，大于 1 变快（变速保持音高不变）；每行按起始时间对齐，语速变化不影响行位置
                  </div>
                </div>

                <div className="mb-4">
                  <Button
                    type="default"
                    icon={<FolderOutlined />}
                    onClick={() => {
                      setFolderModalVisible(true);
                      setSelectedFolderId(folderId);
                    }}
                  >
                    {folderId ? `保存到: ${getFolderName(folderId)}` : "选择保存文件夹（可选）"}
                  </Button>
                </div>

                <div className="flex gap-2 mt-4">
                  <Button
                    type="primary"
                    size="large"
                    icon={<CustomerServiceOutlined />}
                    loading={status === "loading"}
                    onClick={handleDubSubmit}
                    disabled={status === "loading" || !dubFile}
                  >
                    生成配音
                  </Button>
                  {(status === "success" || status === "error") && (
                    <Button size="large" onClick={handleReset}>
                      重新生成
                    </Button>
                  )}
                </div>
              </Card>
            ),
          },
        ]}
      />

      {/* 单句合成已改为「合成记录 + 片段任务」，进度在合成记录页看，这里只展示配音结果 */}
      {activeTab === "dub" && (
      <Card title="生成结果">
        <Spin spinning={status === "loading"} tip="正在合成语音，请稍候...">
          <div className="min-h-[200px]">
            {status === "idle" && !result && !error && (
              <div className="text-center text-gray-400 py-12">生成结果将在此显示</div>
            )}

            {status === "loading" && (
              <div className="text-center text-gray-400 py-12">
                {taskProgress ? (
                  <div className="max-w-md mx-auto text-left">
                    <div className="mb-2 text-gray-600">{taskProgress.message}</div>
                    <Progress
                      percent={Math.round(taskProgress.progress)}
                      status="active"
                      size="small"
                    />
                    <div className="text-xs mt-2">
                      已用时 {formatElapsed(taskProgress.elapsed)}
                      {taskProgress.total > 1 && ` · 已完成 ${taskProgress.done}/${taskProgress.total}`}
                      ；长文本或整篇字幕单次可能十几分钟，可先离开本页，完成后回来查看结果
                    </div>
                  </div>
                ) : (
                  "正在合成语音..."
                )}
              </div>
            )}

            {status === "success" && result && (
              <div>
                <Alert
                  message="合成完成"
                  type="success"
                  icon={<CheckCircleOutlined />}
                  showIcon
                  className="mb-4"
                />
                <div className="mb-4">
                  <Text strong className="block mb-2">
                    生成文件: {result.original_filename}
                  </Text>
                  {result.duration != null && (
                    <Text type="secondary" className="block mb-2">
                      时长: {formatDuration(result.duration)}
                    </Text>
                  )}
                </div>
                <div className="mb-4">
                  <audio
                    controls
                    src={fileApi.getStreamUrl(result.id)}
                    className="w-full max-w-md"
                  />
                </div>
                <div className="flex gap-2 flex-wrap">
                  <Button
                    type="primary"
                    onClick={() => {
                      const isChild = result.file_category === "child" || (linkAsChild && !!parentId);
                      if (isChild) {
                        navigate(`/files/child/${result.id}`);
                      } else {
                        navigate(`/files/${result.id}`);
                      }
                    }}
                  >
                    查看文件详情
                  </Button>
                  <Button
                    onClick={() => {
                      window.open(fileApi.getStreamUrl(result.id) + "?download=true", "_blank");
                    }}
                  >
                    下载
                  </Button>
                </div>
              </div>
            )}

            {status === "error" && error && (
              <div>
                <Alert
                  message="合成失败"
                  description={error}
                  type="error"
                  icon={<CloseCircleOutlined />}
                  showIcon
                  className="mb-4"
                />
              </div>
            )}
          </div>
        </Spin>
      </Card>
      )}

      <Modal
        title="给这条语音起个名称"
        open={titleModalVisible}
        onCancel={() => setTitleModalVisible(false)}
        onOk={handleConfirmTitle}
        okText="开始生成"
        cancelText="取消"
        confirmLoading={submitting}
        width={420}
      >
        <div className="py-2">
          <Input
            value={recordTitle}
            onChange={(e) => setRecordTitle(e.target.value)}
            onPressEnter={handleConfirmTitle}
            placeholder="例如：第一章 导论"
            maxLength={100}
            showCount
            autoFocus
          />
          <div className="text-gray-400 text-xs mt-2">
            名称用于在「合成记录」里区分这条语音，之后也可以修改。
          </div>
        </div>
      </Modal>

      <Modal
        title="选择保存文件夹"
        open={folderModalVisible}
        onCancel={() => setFolderModalVisible(false)}
        onOk={handleConfirmFolder}
        okText="确定"
        cancelText="取消"
        width={400}
      >
        <div className="py-2">
          <Tree
            treeData={folderTreeData}
            selectedKeys={[selectedFolderId ?? "root"]}
            expandedKeys={folderTreeExpandedKeys}
            onExpand={(keys) => setFolderTreeExpandedKeys(keys as string[])}
            onSelect={(keys) => {
              const key = keys[0];
              if (key) setSelectedFolderId(key === "root" ? null : (key as string));
            }}
            blockNode
          />
        </div>
      </Modal>

      <Modal
        title="选择字幕或歌词文件 (.srt / .lrc)"
        open={dubFileModalVisible}
        onCancel={() => {
          setDubFileModalVisible(false);
          setTempSelectedDubFile(null);
        }}
        onOk={() => {
          if (tempSelectedDubFile) {
            setDubFile(tempSelectedDubFile);
          }
          setDubFileModalVisible(false);
          setTempSelectedDubFile(null);
        }}
        okText="确定"
        cancelText="取消"
        width={900}
        okButtonProps={{ disabled: !tempSelectedDubFile }}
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
                selectedKeys={[dubFilesFolderId ?? "root"]}
                expandedKeys={folderTreeExpandedKeys}
                onExpand={(keys) => setFolderTreeExpandedKeys(keys as string[])}
                onSelect={(keys) => {
                  const key = keys[0];
                  if (key) setDubFilesFolderId(key === "root" ? null : (key as string));
                }}
                blockNode
              />
            </div>
          </div>
          <div className="flex-1 flex flex-col min-w-0">
            <div className="mb-2">
              <Input.Search
                placeholder="搜索文件名..."
                value={dubFilesSearch}
                onChange={(e) => setDubFilesSearch(e.target.value)}
                onSearch={(v) => fetchDubFiles(1, v, dubFilesFolderId)}
                allowClear
              />
            </div>
            <Table
              columns={dubFileColumns}
              dataSource={dubFiles}
              rowKey="id"
              size="small"
              loading={dubFilesLoading}
              pagination={{
                current: dubFilesPagination.current,
                pageSize: dubFilesPagination.pageSize,
                total: dubFilesPagination.total,
                showSizeChanger: false,
                showTotal: (total) => `共 ${total} 个文件`,
                onChange: (page) => fetchDubFiles(page, dubFilesSearch, dubFilesFolderId),
              }}
              onRow={(record) => ({
                onClick: () => isSubtitleOrLyrics(record) && setTempSelectedDubFile(record),
                className:
                  tempSelectedDubFile?.id === record.id ? "bg-blue-50" : "cursor-pointer",
              })}
              scroll={{ x: 1100, y: 260 }}
            />
          </div>
        </div>
      </Modal>

      <Modal
        title="选择父文件（音频/视频）"
        open={parentModalVisible}
        onCancel={() => {
          setParentModalVisible(false);
          setTempSelectedParentFile(null);
        }}
        onOk={handleConfirmParent}
        okText="确定"
        cancelText="取消"
        width={900}
        okButtonProps={{ disabled: !tempSelectedParentFile }}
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
                selectedKeys={[mainFilesFolderId ?? "root"]}
                expandedKeys={folderTreeExpandedKeys}
                onExpand={(keys) => setFolderTreeExpandedKeys(keys as string[])}
                onSelect={(keys) => {
                  const key = keys[0];
                  if (key) setMainFilesFolderId(key === "root" ? null : (key as string));
                }}
                blockNode
              />
            </div>
          </div>
          <div className="flex-1 flex flex-col min-w-0">
            <div className="mb-2">
              <Input.Search
                placeholder="搜索文件名..."
                value={mainFilesSearch}
                onChange={(e) => setMainFilesSearch(e.target.value)}
                onSearch={(v) => fetchMainFiles(1, v, mainFilesFolderId)}
                allowClear
              />
            </div>
            <Table
              columns={mainFileColumns}
              dataSource={mainFiles}
              rowKey="id"
              size="small"
              loading={mainFilesLoading}
              pagination={{
                current: mainFilesPagination.current,
                pageSize: mainFilesPagination.pageSize,
                total: mainFilesPagination.total,
                showSizeChanger: false,
                showTotal: (total) => `共 ${total} 个文件`,
                onChange: (page) => fetchMainFiles(page, mainFilesSearch, mainFilesFolderId),
              }}
              onRow={(record) => ({
                onClick: () => isAudioOrVideo(record) && setTempSelectedParentFile(record),
                className: [
                  tempSelectedParentFile?.id === record.id ? "bg-blue-50" : "",
                  !isAudioOrVideo(record) ? "opacity-60 cursor-not-allowed" : "cursor-pointer",
                ]
                  .filter(Boolean)
                  .join(" "),
              })}
              scroll={{ x: 1100, y: 260 }}
            />
          </div>
        </div>
      </Modal>
    </div>
  );
}
