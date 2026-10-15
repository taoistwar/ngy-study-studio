import { useState, useEffect, type ReactNode } from "react";
import {
  Card,
  Button,
  Typography,
  Input,
  Modal,
  Tree,
  Table,
  Alert,
  Spin,
  Empty,
  Radio,
  Dropdown,
  Checkbox,
  Select,
} from "antd";
import {
  PlusOutlined,
  DeleteOutlined,
  FolderOutlined,
  FolderOpenOutlined,
  FileOutlined,
  EditOutlined,
  BulbOutlined,
  MoreOutlined,
  SoundOutlined,
  FileTextOutlined,
} from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import type { MenuProps } from "antd";
import {
  ttsApi,
  fileApi,
  historyApi,
  type Folder,
  type TTSVoice,
  type TTSPreviewText,
  type TTSPreviewStatusItem,
} from "@/services/api";
import type { FileRecord } from "@/types";
import type { ASRHistory } from "@/types";

const { Title, Paragraph, Text } = Typography;
const { TextArea } = Input;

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

type RefSourceType = "original" | "child";

export default function VoiceManagement() {
  const [voices, setVoices] = useState<TTSVoice[]>(DEFAULT_VOICES);
  const [error, setError] = useState<string>("");

  const [cloneModalVisible, setCloneModalVisible] = useState(false);
  const [cloneName, setCloneName] = useState("");
  const [cloneRefFile, setCloneRefFile] = useState<FileRecord | null>(null);
  const [cloneRefText, setCloneRefText] = useState("");
  const [cloneLoading, setCloneLoading] = useState(false);
  const [deleteVoiceLoading, setDeleteVoiceLoading] = useState<string | null>(null);

  const [designModalVisible, setDesignModalVisible] = useState(false);
  const [designName, setDesignName] = useState("");
  const [designInstruct, setDesignInstruct] = useState("");
  const [designLoading, setDesignLoading] = useState(false);

  // 参考音频选择：原始文件 / 子文件
  const [refSourceType, setRefSourceType] = useState<RefSourceType>("original");
  const [fileSelectModalVisible, setFileSelectModalVisible] = useState(false);
  const [refSelectStep, setRefSelectStep] = useState<1 | 2>(1);
  const [tempParentForRef, setTempParentForRef] = useState<FileRecord | null>(null);
  const [mainFiles, setMainFiles] = useState<FileRecord[]>([]);
  const [mainFilesLoading, setMainFilesLoading] = useState(false);
  const [mainFilesPagination, setMainFilesPagination] = useState({ current: 1, pageSize: 20, total: 0 });
  const [mainFilesSearch, setMainFilesSearch] = useState("");
  const [mainFilesFolderId, setMainFilesFolderId] = useState<string | null>(null);
  const [childFiles, setChildFiles] = useState<FileRecord[]>([]);
  const [childFilesLoading, setChildFilesLoading] = useState(false);
  const [childFilesSearch, setChildFilesSearch] = useState("");

  const [folders, setFolders] = useState<Folder[]>([]);
  const [folderTreeExpandedKeys, setFolderTreeExpandedKeys] = useState<string[]>(["root"]);

  // 选中文件的识别记录
  const [refFileHistory, setRefFileHistory] = useState<ASRHistory[]>([]);
  const [refFileHistoryLoading, setRefFileHistoryLoading] = useState(false);

  const [voiceSearch, setVoiceSearch] = useState("");
  const [generateVoicePreviewLoading, setGenerateVoicePreviewLoading] = useState<string | null>(null);
  const [selectPreviewModalVisible, setSelectPreviewModalVisible] = useState(false);
  const [selectPreviewVoice, setSelectPreviewVoice] = useState<TTSVoice | null>(null);
  const [previewTexts, setPreviewTexts] = useState<TTSPreviewText[]>([]);
  const [previewTextsLoading, setPreviewTextsLoading] = useState(false);
  const [previewStatus, setPreviewStatus] = useState<TTSPreviewStatusItem[]>([]);
  const [selectedPreviewTextId, setSelectedPreviewTextId] = useState<string | null>(null);
  const [selectedPreviewTextIds, setSelectedPreviewTextIds] = useState<string[]>([]);
  const [generateSpecifiedLoading, setGenerateSpecifiedLoading] = useState(false);
  const [generateOnePreviewLoading, setGenerateOnePreviewLoading] = useState<string | null>(null);

  const loadPreviewTexts = () => {
    setPreviewTextsLoading(true);
    ttsApi.previewTexts
      .list()
      .then((res) => {
        setPreviewTexts(res.items);
        setSelectedPreviewTextId((prev) =>
          res.items.length > 0 && prev === null ? res.items[0].id : prev
        );
      })
      .catch(() => {})
      .finally(() => setPreviewTextsLoading(false));
  };

  const loadPreviewStatus = () => {
    ttsApi.getPreviewStatus().then((res) => setPreviewStatus(res.items)).catch(() => {});
  };

  useEffect(() => {
    loadPreviewTexts();
    loadPreviewStatus();
  }, []);

  const getPreviewFileId = (voiceId: string, previewTextId: string | null) =>
    previewTextId
      ? previewStatus.find((s) => s.voice_id === voiceId && s.preview_text_id === previewTextId)?.file_id ?? null
      : null;

  const loadVoices = () => {
    ttsApi.getVoices().then((res) => setVoices(res.voices)).catch(() => {});
  };

  useEffect(() => {
    loadVoices();
  }, []);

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

  const formatDateTime = (iso: string) => {
    try {
      const d = new Date(iso);
      return d.toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" });
    } catch {
      return iso;
    }
  };

  const fetchMainFiles = async (page: number = 1, search: string = "", folderIdParam?: string | null) => {
    setMainFilesLoading(true);
    try {
      const response = await fileApi.getList(
        page,
        mainFilesPagination.pageSize,
        folderIdParam ?? mainFilesFolderId,
        { search: search || undefined, media_type: "audio" }
      );
      setMainFiles(response.items);
      setMainFilesPagination((prev) => ({ ...prev, current: page, total: response.total }));
    } catch (err) {
      console.error("Failed to fetch files:", err);
    } finally {
      setMainFilesLoading(false);
    }
  };

  const fetchChildFiles = async (parentId: string) => {
    setChildFilesLoading(true);
    try {
      const children = await fileApi.getChildren(parentId);
      setChildFiles(children);
    } catch (err) {
      console.error("Failed to fetch child files:", err);
      setChildFiles([]);
    } finally {
      setChildFilesLoading(false);
    }
  };

  const fetchRefFileHistory = async (fileId: string) => {
    setRefFileHistoryLoading(true);
    try {
      const list = await historyApi.getByFile(fileId);
      setRefFileHistory(list);
    } catch (err) {
      console.error("Failed to fetch history:", err);
      setRefFileHistory([]);
    } finally {
      setRefFileHistoryLoading(false);
    }
  };

  useEffect(() => {
    if (fileSelectModalVisible) {
      fileApi.getFolderTree().then((res) => setFolders(res.folders)).catch(() => {});
    }
  }, [fileSelectModalVisible]);

  useEffect(() => {
    if (fileSelectModalVisible) {
      if (refSelectStep === 1) {
        fetchMainFiles(1, mainFilesSearch, mainFilesFolderId);
      }
    }
  }, [fileSelectModalVisible, mainFilesFolderId, refSelectStep]);

  useEffect(() => {
    if (cloneRefFile) {
      fetchRefFileHistory(cloneRefFile.id);
    } else {
      setRefFileHistory([]);
    }
  }, [cloneRefFile?.id]);

  const isAudioOrVideo = (record: FileRecord) =>
    record.file_type === "audio" || record.file_type === "video";

  const handleOpenFileSelect = () => {
    setFileSelectModalVisible(true);
    setRefSelectStep(1);
    setTempParentForRef(null);
    setMainFilesSearch("");
    setMainFilesFolderId(null);
  };

  const handleMainFileSelect = (record: FileRecord) => {
    if (!isAudioOrVideo(record)) return;
    if (refSourceType === "original") {
      setCloneRefFile(record);
      setFileSelectModalVisible(false);
    } else {
      setTempParentForRef(record);
      fetchChildFiles(record.id);
      setRefSelectStep(2);
      setChildFilesSearch("");
    }
  };

  const handleChildFileSelect = (record: FileRecord) => {
    setCloneRefFile(record);
    setFileSelectModalVisible(false);
    setRefSelectStep(1);
    setTempParentForRef(null);
  };

  const handleSetRefText = (text: string) => {
    setCloneRefText(text);
  };

  const handleConfirmFileSelect = () => {
    if (refSourceType === "original" && tempParentForRef) {
      setCloneRefFile(tempParentForRef);
      setFileSelectModalVisible(false);
      setTempParentForRef(null);
    }
  };

  const filteredChildFiles = childFilesSearch
    ? childFiles.filter((f) =>
        f.original_filename.toLowerCase().includes(childFilesSearch.toLowerCase())
      )
    : childFiles;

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

  const mainFileColumns: ColumnsType<FileRecord> = [
    { title: "文件名", dataIndex: "original_filename", key: "original_filename", ellipsis: true },
    { title: "时长", dataIndex: "duration", key: "duration", width: 80, render: formatDuration },
    { title: "大小", dataIndex: "file_size", key: "file_size", width: 100, render: formatSize },
    {
      title: "类型",
      key: "type",
      width: 100,
      render: (_, record) =>
        record.children_count && record.children_count > 0
          ? `已拆分(${record.children_count})`
          : "音频",
    },
  ];

  const childFileColumns: ColumnsType<FileRecord> = [
    { title: "文件名", dataIndex: "original_filename", key: "original_filename", ellipsis: true },
    { title: "时长", dataIndex: "duration", key: "duration", width: 80, render: formatDuration },
    { title: "大小", dataIndex: "file_size", key: "file_size", width: 100, render: formatSize },
  ];

  const handleCloneVoice = async () => {
    if (!cloneName.trim()) {
      setError("请输入音色名称");
      return;
    }
    if (!cloneRefFile) {
      setError("请选择参考音频文件");
      return;
    }
    setError("");
    setCloneLoading(true);
    try {
      await ttsApi.cloneVoice({
        name: cloneName.trim(),
        ref_audio_file_id: cloneRefFile.id,
        ref_text: cloneRefText.trim() || undefined,
      });
      setCloneModalVisible(false);
      setCloneName("");
      setCloneRefFile(null);
      setCloneRefText("");
      setRefFileHistory([]);
      loadVoices();
    } catch (err) {
      setError(err instanceof Error ? err.message : "添加克隆音色失败");
    } finally {
      setCloneLoading(false);
    }
  };

  const handleDeleteVoice = async (id: string) => {
    setDeleteVoiceLoading(id);
    setError("");
    try {
      await ttsApi.deleteVoice(id);
      const { voices: nextVoices } = await ttsApi.getVoices();
      setVoices(nextVoices);
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setDeleteVoiceLoading(null);
    }
  };

  const resetCloneModal = () => {
    setCloneModalVisible(false);
    setCloneName("");
    setCloneRefFile(null);
    setCloneRefText("");
    setRefFileHistory([]);
    setError("");
  };

  const handleDesignVoice = async () => {
    if (!designName.trim()) {
      setError("请输入音色名称");
      return;
    }
    if (!designInstruct.trim()) {
      setError("请填写语音描述");
      return;
    }
    setError("");
    setDesignLoading(true);
    try {
      await ttsApi.designVoice({ name: designName.trim(), instruct: designInstruct.trim() });
      setDesignModalVisible(false);
      setDesignName("");
      setDesignInstruct("");
      loadVoices();
    } catch (err) {
      setError(err instanceof Error ? err.message : "添加设计音色失败");
    } finally {
      setDesignLoading(false);
    }
  };

  const handleBatchGeneratePreview = (voiceId: string) => {
    setGenerateVoicePreviewLoading(voiceId);
    setError("");
    ttsApi
      .generatePreviewAudios({ mode: "voice", voice_id: voiceId })
      .then((res) => {
        loadPreviewStatus();
        const failed = res.errors?.length
          ? `；失败：${res.errors.map((e) => e.error).join("; ")}`
          : "";
        if (res.generated > 0 || res.skipped > 0 || res.errors?.length) {
          setError(`已生成 ${res.generated} 条，跳过 ${res.skipped} 条${failed}`);
          setTimeout(() => setError(""), 4000);
        } else {
          setError("");
        }
      })
      .catch((e) => setError(e?.response?.data?.detail ?? e?.message ?? "批量生成失败"))
      .finally(() => setGenerateVoicePreviewLoading(null));
  };

  const handleGenerateOnePreview = (voiceId: string, previewTextId: string) => {
    const key = `${voiceId}-${previewTextId}`;
    setGenerateOnePreviewLoading(key);
    setError("");
    ttsApi
      .generatePreviewAudios({ mode: "one", voice_id: voiceId, preview_text_id: previewTextId })
      .then((res) => {
        loadPreviewStatus();
        if (res.errors?.length) setError(res.errors.map((e) => e.error).join("; "));
      })
      .catch((e) => setError(e?.response?.data?.detail ?? e?.message ?? "生成失败"))
      .finally(() => setGenerateOnePreviewLoading(null));
  };

  const handleOpenSelectPreviewModal = (record: TTSVoice) => {
    setSelectPreviewVoice(record);
    setSelectedPreviewTextIds([]);
    setSelectPreviewModalVisible(true);
  };

  const handleGenerateSpecifiedPreview = async () => {
    if (!selectPreviewVoice || selectedPreviewTextIds.length === 0) return;
    setGenerateSpecifiedLoading(true);
    setError("");
    let done = 0;
    for (const previewTextId of selectedPreviewTextIds) {
      try {
        const res = await ttsApi.generatePreviewAudios({
          mode: "one",
          voice_id: selectPreviewVoice.id,
          preview_text_id: previewTextId,
        });
        const itemErrors = res.errors ?? [];
        if (itemErrors.length) {
          const failed = itemErrors.map((item) => item.error).join("; ");
          setError((prev) => (prev ? `${prev}; ` : "") + failed);
        } else {
          done++;
        }
      } catch (e) {
        const detail =
          (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail ??
          (e instanceof Error ? e.message : "生成失败");
        setError((prev) => (prev ? `${prev}; ` : "") + detail);
      }
    }
    setGenerateSpecifiedLoading(false);
    loadPreviewStatus();
    if (done > 0) {
      setError((prev) => (prev ? `${prev}; ` : "") + `已生成 ${done} 条`);
      setTimeout(() => setError(""), 4000);
    }
    setSelectPreviewModalVisible(false);
    setSelectPreviewVoice(null);
    setSelectedPreviewTextIds([]);
  };

  const voiceTypeLabel: Record<string, string> = {
    builtin: "内置",
    designed: "设计",
    cloned: "克隆",
  };

  const filteredVoices = voiceSearch.trim()
    ? voices.filter((v) =>
        v.name.toLowerCase().includes(voiceSearch.trim().toLowerCase())
      )
    : voices;

  const voiceColumns: ColumnsType<TTSVoice> = [
    {
      title: "音色类型",
      dataIndex: "type",
      key: "type",
      width: 100,
      render: (type: string) => voiceTypeLabel[type] ?? type,
    },
    {
      title: "名称",
      dataIndex: "name",
      key: "name",
    },
    {
      title: "预览",
      key: "preview",
      width: 250,
      render: (_, record: TTSVoice) => {
        if (!selectedPreviewTextId || previewTexts.length === 0) {
          return <span className="text-gray-400 text-sm">请先在音色预览页添加预览文本</span>;
        }
        const fileId = getPreviewFileId(record.id, selectedPreviewTextId);
        const genKey = `${record.id}-${selectedPreviewTextId}`;
        if (!fileId) {
          return (
            <span className="flex items-center gap-1">
              <span className="text-gray-500 text-sm">未生成</span>
              <Button
                type="link"
                size="small"
                loading={generateOnePreviewLoading === genKey}
                onClick={() => handleGenerateOnePreview(record.id, selectedPreviewTextId)}
              >
                生成
              </Button>
            </span>
          );
        }
        return (
          <audio
            key={genKey}
            controls
            src={fileApi.getStreamUrl(fileId)}
            className="max-h-8 w-full"
            style={{ minWidth: 160 }}
          />
        );
      },
    },
    {
      title: "操作",
      key: "action",
      width: 180,
      render: (_, record: TTSVoice) => {
        const moreItems: MenuProps["items"] = [
          {
            key: "batch-preview",
            icon: <SoundOutlined />,
            label: "批量生成预览",
            disabled: previewTexts.length === 0,
            onClick: () => handleBatchGeneratePreview(record.id),
          },
          {
            key: "specified-preview",
            icon: <FileTextOutlined />,
            label: "生成指定预览",
            disabled: previewTexts.length === 0,
            onClick: () => handleOpenSelectPreviewModal(record),
          },
        ];
        return (
          <span className="flex items-center gap-1">
            {record.type !== "builtin" && (
              <Button
                type="text"
                danger
                size="small"
                icon={<DeleteOutlined />}
                loading={deleteVoiceLoading === record.id}
                onClick={() => handleDeleteVoice(record.id)}
              >
                删除
              </Button>
            )}
            {record.type === "builtin" && <span className="text-gray-400 text-sm">不可删除</span>}
            <Dropdown menu={{ items: moreItems }} trigger={["click"]}>
              <Button
                type="text"
                size="small"
                icon={<MoreOutlined />}
                loading={generateVoicePreviewLoading === record.id}
              >
                更多
              </Button>
            </Dropdown>
          </span>
        );
      },
    },
  ];

  return (
    <div className="max-w-4xl mx-auto">
      <Title level={3}>音色管理</Title>
      <Paragraph className="text-gray-500">
        管理 TTS 可用音色：内置音色不可修改；可通过语音设计或参考音频克隆添加音色，未被使用过的设计/克隆音色可删除。
      </Paragraph>

      {error && (
        <Alert
          message={error}
          type="error"
          showIcon
          closable
          onClose={() => setError("")}
          className="mb-4"
        />
      )}

      <Card className="mb-6">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <Button type="primary" icon={<BulbOutlined />} onClick={() => setDesignModalVisible(true)}>
            添加设计音色
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setCloneModalVisible(true)}>
            添加克隆音色
          </Button>
          <Input.Search
            placeholder="按音色名称搜索"
            allowClear
            value={voiceSearch}
            onChange={(e) => setVoiceSearch(e.target.value)}
            onSearch={(v) => setVoiceSearch(v)}
            className="w-48"
          />
          <span className="text-gray-500 text-sm">
            设计音色：自然语言描述生成；克隆音色：参考音频 + 文本克隆。仅当音色未被使用过时可删除。
          </span>
        </div>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">预览文本：</span>
          <Select
            placeholder="选择预览文本（表格中播放器将播放该文本的预览）"
            value={selectedPreviewTextId ?? undefined}
            onChange={(v) => setSelectedPreviewTextId(v)}
            loading={previewTextsLoading}
            allowClear={false}
            className="min-w-[200px]"
            options={previewTexts.map((pt) => ({
              value: pt.id,
              label: pt.text.length > 40 ? pt.text.slice(0, 40) + "…" : pt.text,
            }))}
          />
          {previewTexts.length === 0 && !previewTextsLoading && (
            <span className="text-gray-400 text-sm">请先在「音色预览」页添加预览文本</span>
          )}
        </div>
        <Table
          dataSource={filteredVoices}
          rowKey="id"
          size="small"
          pagination={false}
          columns={voiceColumns}
          locale={{ emptyText: voiceSearch.trim() ? "无匹配音色" : "暂无音色，点击上方按钮添加" }}
        />
      </Card>

      {/* 生成指定预览：选择预览文本 */}
      <Modal
        title={`生成指定预览 - ${selectPreviewVoice?.name ?? ""}`}
        open={selectPreviewModalVisible}
        onCancel={() => {
          setSelectPreviewModalVisible(false);
          setSelectPreviewVoice(null);
          setSelectedPreviewTextIds([]);
        }}
        onOk={handleGenerateSpecifiedPreview}
        okText="生成"
        cancelText="取消"
        confirmLoading={generateSpecifiedLoading}
        okButtonProps={{ disabled: selectedPreviewTextIds.length === 0 }}
      >
        <div className="py-2">
          <p className="text-gray-500 text-sm mb-2">勾选要生成预览音频的预览文本（已生成过的会覆盖）：</p>
          {previewTextsLoading ? (
            <Spin />
          ) : previewTexts.length === 0 ? (
            <span className="text-gray-400">暂无预览文本，请先在音色预览页添加</span>
          ) : (
            <div className="max-h-64 overflow-auto border border-gray-200 rounded p-2">
              <Checkbox
                checked={selectedPreviewTextIds.length === previewTexts.length}
                indeterminate={
                  selectedPreviewTextIds.length > 0 && selectedPreviewTextIds.length < previewTexts.length
                }
                onChange={(e) =>
                  setSelectedPreviewTextIds(e.target.checked ? previewTexts.map((p) => p.id) : [])
                }
              >
                全选
              </Checkbox>
              <div className="mt-2 space-y-1">
                {previewTexts.map((pt) => (
                  <div key={pt.id}>
                    <Checkbox
                      checked={selectedPreviewTextIds.includes(pt.id)}
                      onChange={(e) =>
                        setSelectedPreviewTextIds((ids) =>
                          e.target.checked ? [...ids, pt.id] : ids.filter((id) => id !== pt.id)
                        )
                      }
                    >
                      <span className="truncate max-w-[320px] inline-block align-bottom" title={pt.text}>
                        {pt.text.length > 50 ? pt.text.slice(0, 50) + "…" : pt.text}
                      </span>
                    </Checkbox>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </Modal>

      {/* 添加设计音色弹窗 */}
      <Modal
        title="添加设计音色"
        open={designModalVisible}
        onCancel={() => {
          setDesignModalVisible(false);
          setDesignName("");
          setDesignInstruct("");
          setError("");
        }}
        onOk={handleDesignVoice}
        okText="添加"
        cancelText="取消"
        width={560}
        confirmLoading={designLoading}
        okButtonProps={{ disabled: !designName.trim() || !designInstruct.trim() }}
      >
        <div className="space-y-4 py-2">
          <div>
            <label className="block mb-1 font-medium text-sm">音色名称</label>
            <Input
              placeholder="例如：少年男声"
              value={designName}
              onChange={(e) => setDesignName(e.target.value)}
            />
          </div>
          <div>
            <label className="block mb-1 font-medium text-sm">语音描述（自然语言，用于 VoiceDesign 模型）</label>
            <TextArea
              placeholder="描述音色特点，如：男声，17 岁左右，音调偏亮，带一点紧张感"
              value={designInstruct}
              onChange={(e) => setDesignInstruct(e.target.value)}
              rows={4}
            />
          </div>
        </div>
      </Modal>

      {/* 添加克隆音色弹窗 */}
      <Modal
        title="添加克隆音色"
        open={cloneModalVisible}
        onCancel={resetCloneModal}
        onOk={handleCloneVoice}
        okText="添加"
        cancelText="取消"
        width={720}
        confirmLoading={cloneLoading}
        okButtonProps={{ disabled: !cloneName.trim() || !cloneRefFile }}
      >
        <div className="space-y-4 py-2">
          <div>
            <label className="block mb-1 font-medium text-sm">音色名称</label>
            <Input
              placeholder="例如：我的配音"
              value={cloneName}
              onChange={(e) => setCloneName(e.target.value)}
            />
          </div>

          <div>
            <label className="block mb-2 font-medium text-sm">参考音频</label>
            <div className="flex items-center gap-4 flex-wrap mb-2">
              <span className="text-gray-600 text-sm">音频来源：</span>
              <Radio.Group
                value={refSourceType}
                onChange={(e) => {
                  setRefSourceType(e.target.value);
                  setCloneRefFile(null);
                }}
              >
                <Radio value="original">
                  <FileOutlined className="mr-1" />
                  原始文件
                </Radio>
                <Radio value="child">
                  <FolderOutlined className="mr-1" />
                  子文件
                </Radio>
              </Radio.Group>
              <Button type="primary" size="small" onClick={handleOpenFileSelect}>
                {refSourceType === "original" ? "选择原始文件" : "选择子文件"}
              </Button>
            </div>
            {cloneRefFile && (
              <div className="rounded border border-gray-200 bg-gray-50 px-3 py-2 text-sm">
                <Text strong>已选：</Text>
                {cloneRefFile.original_filename}
                <span className="text-gray-500 ml-2">
                  时长 {formatDuration(cloneRefFile.duration)} · 大小 {formatSize(cloneRefFile.file_size)}
                </span>
              </div>
            )}
          </div>

          {cloneRefFile && (
            <div>
              <label className="block mb-2 font-medium text-sm">识别记录（可选用作参考文本）</label>
              <Spin spinning={refFileHistoryLoading}>
                {refFileHistory.length === 0 && !refFileHistoryLoading && (
                  <div className="text-gray-400 py-3 text-sm">该文件暂无识别记录，请手动输入下方参考文本</div>
                )}
                {refFileHistory.length > 0 && (
                  <div className="border border-gray-200 rounded overflow-hidden">
                    <Table
                      dataSource={refFileHistory}
                      rowKey="id"
                      size="small"
                      pagination={false}
                      scroll={{ y: 200 }}
                      columns={[
                        {
                          title: "识别时间",
                          dataIndex: "created_at",
                          key: "created_at",
                          width: 150,
                          render: (v: string) => formatDateTime(v),
                        },
                        {
                          title: "识别结果预览",
                          dataIndex: "text",
                          key: "text",
                          ellipsis: true,
                          render: (text: string) => (
                            <span title={text} className="line-clamp-2">
                              {text ? (text.length > 80 ? text.slice(0, 80) + "…" : text) : "(空)"}
                            </span>
                          ),
                        },
                        {
                          title: "操作",
                          key: "action",
                          width: 120,
                          render: (_, record: ASRHistory) => (
                            <Button
                              type="link"
                              size="small"
                              icon={<EditOutlined />}
                              onClick={() => handleSetRefText(record.text || "")}
                            >
                              设为参考文本
                            </Button>
                          ),
                        },
                      ]}
                      expandable={{
                        expandedRowRender: (record: ASRHistory) => (
                          <div className="bg-gray-50 p-2 rounded text-sm whitespace-pre-wrap max-h-40 overflow-auto">
                            {record.text || "(无内容)"}
                          </div>
                        ),
                      }}
                    />
                  </div>
                )}
              </Spin>
            </div>
          )}

          <div>
            <label className="block mb-1 font-medium text-sm">参考文本（参考音频对应的文字，可提升克隆效果）</label>
            <TextArea
              placeholder="输入参考音频中朗读的文字，或从上方识别记录中「设为参考文本」填入"
              value={cloneRefText}
              onChange={(e) => setCloneRefText(e.target.value)}
              rows={4}
            />
          </div>
        </div>
      </Modal>

      {/* 选择参考音频文件弹窗 */}
      <Modal
        title={
          refSelectStep === 1
            ? refSourceType === "original"
              ? "选择原始文件"
              : "选择原始文件（第一步：选父文件）"
            : `选择子文件 - ${tempParentForRef?.original_filename}`
        }
        open={fileSelectModalVisible}
        onCancel={() => {
          setFileSelectModalVisible(false);
          setRefSelectStep(1);
          setTempParentForRef(null);
        }}
        width={900}
        footer={
          refSelectStep === 2 ? (
            <Button onClick={() => { setRefSelectStep(1); setTempParentForRef(null); }}>
              上一步
            </Button>
          ) : refSourceType === "original" ? (
            <>
              <Button onClick={() => { setFileSelectModalVisible(false); setRefSelectStep(1); setTempParentForRef(null); }}>取消</Button>
              <Button type="primary" onClick={handleConfirmFileSelect} disabled={!tempParentForRef}>确定</Button>
            </>
          ) : (
            <Button onClick={() => { setFileSelectModalVisible(false); setRefSelectStep(1); setTempParentForRef(null); }}>取消</Button>
          )
        }
      >
        {refSelectStep === 1 ? (
          <div className="flex gap-4" style={{ minHeight: 380 }}>
            <div className="flex-shrink-0 flex flex-col rounded border border-gray-200 bg-gray-50/50" style={{ width: 220 }}>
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
              <Input.Search
                placeholder="搜索文件名..."
                value={mainFilesSearch}
                onChange={(e) => setMainFilesSearch(e.target.value)}
                onSearch={(v) => fetchMainFiles(1, v, mainFilesFolderId)}
                allowClear
                className="mb-2"
              />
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
                  onClick: () => isAudioOrVideo(record) && handleMainFileSelect(record),
                  className: [
                    tempParentForRef?.id === record.id ? "bg-blue-50" : "",
                    !isAudioOrVideo(record) ? "opacity-60 cursor-not-allowed" : "cursor-pointer",
                  ].filter(Boolean).join(" "),
                })}
                scroll={{ y: 320 }}
              />
              {tempParentForRef && refSourceType === "original" && (
                <div className="mt-2 p-2 bg-blue-50 rounded text-sm">
                  已选：{tempParentForRef.original_filename}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div>
            <Input.Search
              placeholder="搜索子文件名..."
              value={childFilesSearch}
              onChange={(e) => setChildFilesSearch(e.target.value)}
              allowClear
              className="mb-3"
            />
            {childFilesLoading ? (
              <div className="text-center py-12">
                <Spin />
              </div>
            ) : filteredChildFiles.length > 0 ? (
              <Table
                columns={[
                  ...childFileColumns,
                  {
                    title: "操作",
                    key: "action",
                    width: 80,
                    render: (_, record) => (
                      <Button type="primary" size="small" onClick={() => handleChildFileSelect(record)}>
                        选择
                      </Button>
                    ),
                  },
                ]}
                dataSource={filteredChildFiles}
                rowKey="id"
                size="small"
                pagination={{ pageSize: 10, showTotal: (total) => `共 ${total} 个子文件` }}
                scroll={{ y: 320 }}
              />
            ) : (
              <Empty description="该文件没有子文件" />
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
