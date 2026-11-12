import { useState, useEffect } from "react";
import {
  Card,
  Button,
  Typography,
  Input,
  Modal,
  Table,
  Alert,
  Spin,
  Checkbox,
  Select,
  Dropdown,
} from "antd";
import {
  PlusOutlined,
  DeleteOutlined,
  EditOutlined,
  BulbOutlined,
  MoreOutlined,
  SoundOutlined,
  FileTextOutlined,
  ExperimentOutlined,
} from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import type { MenuProps } from "antd";
import {
  ttsApi,
  fileApi,
  type TTSVoice,
  type TTSPreviewText,
  type TTSPreviewStatusItem,
  type TTSAuditionItem,
} from "@/services/api";
import VoiceEditorModal, {
  type VoiceEditorMode,
} from "@/components/tts/voice/VoiceEditorModal";

const { Title, Paragraph } = Typography;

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

type VoiceKind = "cloned" | "designed";

export default function VoiceManagement() {
  const [voices, setVoices] = useState<TTSVoice[]>(DEFAULT_VOICES);
  const [error, setError] = useState<string>("");
  const [deleteVoiceLoading, setDeleteVoiceLoading] = useState<string | null>(null);

  // 新增/编辑音色弹窗
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorMode, setEditorMode] = useState<VoiceEditorMode>("create");
  const [editorVoiceType, setEditorVoiceType] = useState<VoiceKind>("cloned");
  const [editorVoice, setEditorVoice] = useState<TTSVoice | null>(null);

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

  // 设计音色「候选试听 → 锁定」相关状态
  const [auditionModalVisible, setAuditionModalVisible] = useState(false);
  const [auditionVoice, setAuditionVoice] = useState<TTSVoice | null>(null);
  const [auditions, setAuditions] = useState<TTSAuditionItem[]>([]);
  const [auditionRunning, setAuditionRunning] = useState(false);
  const [auditionBusy, setAuditionBusy] = useState(false);
  const [auditionProgress, setAuditionProgress] = useState("");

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
      .catch((e) => setError(e?.response?.data?.detail ?? "预览文本加载失败"))
      .finally(() => setPreviewTextsLoading(false));
  };

  const loadPreviewStatus = () => {
    ttsApi
      .getPreviewStatus()
      .then((res) => setPreviewStatus(res.items))
      .catch((e) => setError(e?.response?.data?.detail ?? "预览状态加载失败"));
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
    ttsApi
      .getVoices()
      .then((res) => setVoices(res.voices))
      .catch((e) => setError(e?.response?.data?.detail ?? "音色列表加载失败"));
  };

  useEffect(() => {
    loadVoices();
  }, []);

  const openVoiceEditor = (mode: VoiceEditorMode, voiceType: VoiceKind, voice: TTSVoice | null = null) => {
    setEditorMode(mode);
    setEditorVoiceType(voiceType);
    setEditorVoice(voice);
    setEditorOpen(true);
  };

  const closeVoiceEditor = () => {
    setEditorOpen(false);
    setEditorVoice(null);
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

  const handleBatchGeneratePreview = (voiceId: string) => {
    setGenerateVoicePreviewLoading(voiceId);
    setError("");
    ttsApi
      .generatePreviewAudios({ mode: "voice", voice_id: voiceId, speed: 1.0, language: "zh" })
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
      .generatePreviewAudios({ mode: "one", voice_id: voiceId, preview_text_id: previewTextId, speed: 1.0, language: "zh" })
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
    try {
      // 一次任务处理勾选的全部文本，不再为每条文本串行占一个队列坑位
      const res = await ttsApi.generatePreviewAudios({
        mode: "texts",
        voice_id: selectPreviewVoice.id,
        preview_text_ids: selectedPreviewTextIds,
        speed: 1.0,
        language: "zh",
      });
      const failed = (res.errors ?? []).map((item) => item.error).join("; ");
      setError(
        [failed, `已生成 ${res.generated} 条，跳过 ${res.skipped} 条`]
          .filter(Boolean)
          .join("；")
      );
      setTimeout(() => setError(""), 4000);
      loadPreviewStatus();
      setSelectPreviewModalVisible(false);
      setSelectPreviewVoice(null);
      setSelectedPreviewTextIds([]);
    } catch (e) {
      const detail =
        (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail ??
        (e instanceof Error ? e.message : "生成失败");
      setError(detail);
    } finally {
      setGenerateSpecifiedLoading(false);
    }
  };

  const loadAuditions = (voiceId: string, previewTextId?: string) => {
    if (!voiceId) return;
    ttsApi
      .getAuditions(voiceId, previewTextId)
      .then((res) => setAuditions(res.items))
      .catch(() => setAuditions([]));
  };

  const handleOpenAudition = (record: TTSVoice) => {
    setAuditionVoice(record);
    setAuditions([]);
    setAuditionProgress("");
    setAuditionModalVisible(true);
    if (selectedPreviewTextId) loadAuditions(record.id, selectedPreviewTextId);
  };

  const handleStartAudition = async () => {
    if (!auditionVoice) return;
    if (previewTexts.length === 0) {
      setError("请先在音色预览页添加预览文本");
      return;
    }
    setAuditionRunning(true);
    setAuditionProgress("正在生成候选…");
    setError("");
    try {
      const { task_id } = await ttsApi.auditionVoice(auditionVoice.id, {
        preview_text_id: selectedPreviewTextId ?? undefined,
        n: 3,
      });
      for (;;) {
        await new Promise((r) => setTimeout(r, 1000));
        const p = await ttsApi.getPreviewGenerateProgress(task_id);
        setAuditionProgress(p.message || p.status);
        if (p.status === "completed") {
          if (selectedPreviewTextId) await loadAuditions(auditionVoice.id, selectedPreviewTextId);
          break;
        }
        if (p.status === "failed" || p.status === "canceled") {
          setError(p.error || "试听生成失败");
          break;
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "试听生成失败");
    } finally {
      setAuditionRunning(false);
    }
  };

  const handleLockAudition = async (item: TTSAuditionItem) => {
    if (!auditionVoice) return;
    setAuditionBusy(true);
    try {
      await ttsApi.lockVoice(auditionVoice.id, {
        preview_file_id: item.file_id,
        preview_text_id: selectedPreviewTextId ?? undefined,
      });
      setAuditionModalVisible(false);
      setAuditionVoice(null);
      setAuditions([]);
      setError("");
      await loadVoices();
    } catch (e) {
      setError(e instanceof Error ? e.message : "锁定失败");
    } finally {
      setAuditionBusy(false);
    }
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
      width: 240,
      render: (_, record: TTSVoice) => {
        if (record.type === "builtin") {
          return <span className="text-gray-400 text-sm">内置音色不可编辑</span>;
        }
        const voiceKind: VoiceKind = record.type === "designed" ? "designed" : "cloned";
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
        if (record.type === "designed") {
          moreItems.push({
            key: "audition",
            icon: <ExperimentOutlined />,
            label: "试听多种候选",
            disabled: previewTexts.length === 0,
            onClick: () => handleOpenAudition(record),
          });
        }
        return (
          <span className="flex items-center gap-1">
            <Button
              type="text"
              size="small"
              icon={<EditOutlined />}
              onClick={() => openVoiceEditor("edit", voiceKind, record)}
            >
              编辑
            </Button>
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
        管理 TTS 可用音色：内置音色不可修改；可通过语音设计或参考音频克隆添加音色，
        克隆/设计音色支持编辑与删除，删除仅音色未被使用过时可用。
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
          <Button
            type="primary"
            icon={<BulbOutlined />}
            onClick={() => openVoiceEditor("create", "designed")}
          >
            添加设计音色
          </Button>
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => openVoiceEditor("create", "cloned")}
          >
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
            设计音色：自然语言描述生成；克隆音色：参考音频 + 文本克隆。未被使用过的音色可删除。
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

      {/* 新增/编辑音色 */}
      <VoiceEditorModal
        open={editorOpen}
        mode={editorMode}
        voiceType={editorVoiceType}
        voice={editorVoice}
        onCancel={closeVoiceEditor}
        onSaved={() => {
          closeVoiceEditor();
          setError("");
          loadVoices();
        }}
      />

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

      {/* 设计音色：生成多种候选并锁定为稳定克隆音色 */}
      <Modal
        title={`试听多种候选 - ${auditionVoice?.name ?? ""}`}
        open={auditionModalVisible}
        onCancel={() => {
          setAuditionModalVisible(false);
          setAuditionVoice(null);
          setAuditions([]);
          setAuditionProgress("");
        }}
        footer={null}
        width={660}
      >
        <div className="py-2">
          <p className="text-gray-500 text-sm mb-2">
            基于当前预览文本生成 3 版不同候选，挑一版「锁定」为稳定音色（转为克隆，后续合成不再漂移）。
          </p>
          <Button type="primary" loading={auditionRunning} onClick={handleStartAudition}>
            {auditions.length > 0 ? "重新生成 3 版候选" : "生成 3 版候选"}
          </Button>
          {auditionRunning && auditionProgress && (
            <span className="ml-2 text-gray-500 text-sm">{auditionProgress}</span>
          )}
          <div className="mt-4 space-y-3">
            {auditions.map((item) => (
              <div
                key={item.take_index}
                className="flex items-center gap-2 border border-gray-200 rounded p-2"
              >
                <span className="text-sm w-14 shrink-0">第 {item.take_index + 1} 版</span>
                <audio controls src={fileApi.getStreamUrl(item.file_id)} className="flex-1 max-h-8" />
                <Button
                  type="primary"
                  size="small"
                  loading={auditionBusy}
                  onClick={() => handleLockAudition(item)}
                >
                  锁定
                </Button>
              </div>
            ))}
          </div>
          {auditions.length === 0 && !auditionRunning && (
            <p className="text-gray-400 text-sm mt-3">尚未生成候选，点击上方按钮生成。</p>
          )}
        </div>
      </Modal>
    </div>
  );
}
