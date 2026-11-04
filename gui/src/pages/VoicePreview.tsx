import { useState, useEffect } from "react";
import {
  Card,
  Button,
  Typography,
  Input,
  Modal,
  Table,
  Alert,
  Select,
  Slider,
  Progress,
} from "antd";
import { useTtsLanguageOptions } from "@/components/tts/ttsOptions";
import {
  PlusOutlined,
  DeleteOutlined,
  EditOutlined,
  SoundOutlined,
} from "@ant-design/icons";
import {
  ttsApi,
  fileApi,
  type TTSVoice,
  type TTSPreviewText,
  type TTSPreviewStatusItem,
  type TTSPreviewGenerateProgress,
} from "@/services/api";

const { Title, Paragraph, Text } = Typography;
const { TextArea } = Input;

// 语速倍率范围，与后端 api/tts/model.py 的 SPEED_MIN/SPEED_MAX 保持一致
const SPEED_MIN = 0.5;
const SPEED_MAX = 2.0;
const SPEED_STEP = 0.05;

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

export default function VoicePreview() {
  const [voices, setVoices] = useState<TTSVoice[]>(DEFAULT_VOICES);
  const [error, setError] = useState<string>("");
  const [previewTexts, setPreviewTexts] = useState<TTSPreviewText[]>([]);
  const [previewStatus, setPreviewStatus] = useState<TTSPreviewStatusItem[]>([]);
  const [previewTextsLoading, setPreviewTextsLoading] = useState(false);
  const [previewAddModalVisible, setPreviewAddModalVisible] = useState(false);
  const [previewAddText, setPreviewAddText] = useState("");
  const [previewAddSortOrder, setPreviewAddSortOrder] = useState(0);
  const [previewAddLoading, setPreviewAddLoading] = useState(false);
  const [previewEditModalVisible, setPreviewEditModalVisible] = useState(false);
  const [previewEditId, setPreviewEditId] = useState<string | null>(null);
  const [previewEditText, setPreviewEditText] = useState("");
  const [previewEditSortOrder, setPreviewEditSortOrder] = useState(0);
  const [previewEditLoading, setPreviewEditLoading] = useState(false);
  const [generateAllLoading, setGenerateAllLoading] = useState(false);
  const [generateOneLoading, setGenerateOneLoading] = useState<string | null>(null);
  const [previewResultMessage, setPreviewResultMessage] = useState<string | null>(null);
  const [previewGenerateProgress, setPreviewGenerateProgress] =
    useState<TTSPreviewGenerateProgress | null>(null);
  const [speed, setSpeed] = useState(1.0);
  const [language, setLanguage] = useState("zh");
  const languageOptions = useTtsLanguageOptions();
  const [selectedVoiceId, setSelectedVoiceId] = useState<string | null>(null);

  const loadVoices = () => {
    ttsApi
      .getVoices()
      .then((res) => {
        setVoices(res.voices);
        setSelectedVoiceId((prev) => {
          if (res.voices.length === 0) return null;
          if (prev && res.voices.some((voice) => voice.id === prev)) return prev;
          return res.voices[0].id;
        });
      })
      .catch((e) => setError(e?.response?.data?.detail ?? "音色列表加载失败"));
  };
  const loadPreviewTexts = () => {
    setPreviewTextsLoading(true);
    ttsApi.previewTexts
      .list()
      .then((res) => setPreviewTexts(res.items))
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
    loadVoices();
  }, []);
  useEffect(() => {
    loadPreviewTexts();
    loadPreviewStatus();
  }, []);

  const formatDateTime = (iso: string) => {
    try {
      const d = new Date(iso);
      return d.toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" });
    } catch {
      return iso;
    }
  };

  const getPreviewFileId = (voiceId: string, previewTextId: string) =>
    previewStatus.find((s) => s.voice_id === voiceId && s.preview_text_id === previewTextId)?.file_id ?? null;

  const handlePreviewAdd = () => {
    if (!previewAddText.trim()) return;
    setPreviewAddLoading(true);
    ttsApi.previewTexts
      .create({ text: previewAddText.trim(), sort_order: previewAddSortOrder })
      .then(() => {
        setPreviewAddModalVisible(false);
        setPreviewAddText("");
        setPreviewAddSortOrder(0);
        loadPreviewTexts();
      })
      .catch((e) => setError(e?.response?.data?.detail ?? "添加失败"))
      .finally(() => setPreviewAddLoading(false));
  };
  const handlePreviewEdit = () => {
    if (!previewEditId) return;
    setPreviewEditLoading(true);
    ttsApi.previewTexts
      .update(previewEditId, { text: previewEditText.trim(), sort_order: previewEditSortOrder })
      .then(() => {
        setPreviewEditModalVisible(false);
        setPreviewEditId(null);
        loadPreviewTexts();
      })
      .catch((e) => setError(e?.response?.data?.detail ?? "更新失败"))
      .finally(() => setPreviewEditLoading(false));
  };
  const handlePreviewDelete = (id: string) => {
    ttsApi.previewTexts
      .delete(id)
      .then(() => {
        loadPreviewTexts();
        loadPreviewStatus();
      })
      .catch((e) => setError(e?.response?.data?.detail ?? "删除失败"));
  };
  const handleGenerateAll = () => {
    setGenerateAllLoading(true);
    setPreviewResultMessage(null);
    setError("");
    setPreviewGenerateProgress(null);
    let lastGenerated = 0;
    ttsApi
      .generatePreviewAudios({ mode: "all", speed, language }, (p) => {
        setPreviewGenerateProgress(p);
        // 每完成一条就刷新一次状态，让已生成的预览立即出现在表格里
        if (p.generated !== lastGenerated) {
          lastGenerated = p.generated;
          loadPreviewStatus();
        }
      })
      .then((res) => {
        loadPreviewStatus();
        setPreviewResultMessage(`已生成 ${res.generated} 条，跳过 ${res.skipped} 条`);
        if (res.errors?.length) setError(res.errors.map((e) => e.error).join("; "));
        setTimeout(() => setPreviewResultMessage(null), 5000);
      })
      .catch((e) => setError(e?.response?.data?.detail ?? e?.message ?? "批量生成失败"))
      .finally(() => {
        setGenerateAllLoading(false);
        setPreviewGenerateProgress(null);
      });
  };
  const handleGenerateOne = (voiceId: string, previewTextId: string) => {
    const key = `${voiceId}-${previewTextId}`;
    setGenerateOneLoading(key);
    ttsApi
      .generatePreviewAudios({
        mode: "one", voice_id: voiceId, preview_text_id: previewTextId, speed, language
      })
      .then((res) => {
        loadPreviewStatus();
        if (res.errors?.length) setError(res.errors.map((e) => e.error).join("; "));
      })
      .catch((e) => setError(e?.response?.data?.detail ?? e?.message ?? "生成失败"))
      .finally(() => setGenerateOneLoading(null));
  };

  return (
    <div className="max-w-4xl mx-auto">
      <Title level={3}>音色预览</Title>
      <Paragraph className="text-gray-500">
        管理用于预览的示例文本，并为各音色生成预览音频。每个「音色 × 预览文本」对应一条预览音频，已有则跳过。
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
      {generateAllLoading && previewGenerateProgress && (
        <Alert
          message={previewGenerateProgress.message}
          type="info"
          showIcon
          className="mb-4"
          description={
            <Progress
              percent={Math.round(previewGenerateProgress.progress)}
              size="small"
              status="active"
            />
          }
        />
      )}
      {previewResultMessage && (
        <Alert
          message={previewResultMessage}
          type="info"
          showIcon
          className="mb-4"
          closable
          onClose={() => setPreviewResultMessage(null)}
        />
      )}

      <Card className="mb-6">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => {
              setPreviewAddModalVisible(true);
              setPreviewAddText("");
              setPreviewAddSortOrder(0);
            }}
          >
            添加预览文本
          </Button>
          <Button
            icon={<SoundOutlined />}
            loading={generateAllLoading}
            onClick={handleGenerateAll}
            disabled={previewTexts.length === 0}
          >
            为所有音色生成预览
          </Button>
        </div>
        <div className="mb-4">
          <div className="mb-1">
            <span className="text-sm font-medium">语速：</span>
            <Text type="secondary">{speed.toFixed(2)}x</Text>
          </div>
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
            变速保持音高不变；已有预览不会被批量生成覆盖，改了语速后请点该行的「生成」重新生成
          </div>
          <div className="mt-3 flex items-center gap-2">
            <span className="text-sm font-medium">预览语言：</span>
            <Select
              value={language}
              onChange={setLanguage}
              options={languageOptions}
              style={{ width: 140 }}
            />
            <span className="text-gray-400 text-xs">与正式合成保持一致，英文文本请选英语</span>
          </div>
        </div>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">音色：</span>
          <Select
            placeholder="选择音色（表格中播放器将播放该音色的预览）"
            value={selectedVoiceId ?? undefined}
            onChange={(v) => setSelectedVoiceId(v)}
            allowClear={false}
            className="min-w-[220px]"
            options={voices.map((v) => ({
              value: v.id,
              label: v.name,
            }))}
          />
          {voices.length === 0 && (
            <span className="text-gray-400 text-sm">暂无音色</span>
          )}
        </div>
        <Table
          dataSource={previewTexts}
          rowKey="id"
          loading={previewTextsLoading}
          size="small"
          pagination={false}
          columns={[
            {
              title: "文本",
              dataIndex: "text",
              key: "text",
              ellipsis: true,
              render: (t: string) => (
                <span title={t}>{t.length > 60 ? t.slice(0, 60) + "…" : t}</span>
              ),
            },
            {
              title: "预览",
              key: "preview",
              width: 220,
              render: (_, record: TTSPreviewText) => {
                if (!selectedVoiceId || voices.length === 0) {
                  return <span className="text-gray-400 text-sm">请先选择音色</span>;
                }
                const fileId = getPreviewFileId(selectedVoiceId, record.id);
                const genKey = `${selectedVoiceId}-${record.id}`;
                if (!fileId) {
                  return (
                    <span className="flex items-center gap-1">
                      <span className="text-gray-500 text-sm">未生成</span>
                      <Button
                        type="link"
                        size="small"
                        loading={generateOneLoading === genKey}
                        onClick={() => handleGenerateOne(selectedVoiceId, record.id)}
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
            { title: "排序", dataIndex: "sort_order", key: "sort_order", width: 72 },
            {
              title: "创建时间",
              dataIndex: "created_at",
              key: "created_at",
              width: 160,
              render: (v: string) => formatDateTime(v),
            },
            {
              title: "操作",
              key: "action",
              width: 120,
              render: (_, record: TTSPreviewText) => (
                <span className="flex gap-1">
                  <Button
                    type="link"
                    size="small"
                    icon={<EditOutlined />}
                    onClick={() => {
                      setPreviewEditId(record.id);
                      setPreviewEditText(record.text);
                      setPreviewEditSortOrder(record.sort_order);
                      setPreviewEditModalVisible(true);
                    }}
                  >
                    编辑
                  </Button>
                  <Button
                    type="link"
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    onClick={() => handlePreviewDelete(record.id)}
                  >
                    删除
                  </Button>
                </span>
              ),
            },
          ]}
        />
      </Card>

      <Modal
        title="添加预览文本"
        open={previewAddModalVisible}
        onCancel={() => {
          setPreviewAddModalVisible(false);
          setPreviewAddText("");
        }}
        onOk={handlePreviewAdd}
        okText="添加"
        cancelText="取消"
        confirmLoading={previewAddLoading}
        okButtonProps={{ disabled: !previewAddText.trim() }}
      >
        <div className="space-y-3 py-2">
          <div>
            <label className="block mb-1 font-medium text-sm">预览文本</label>
            <TextArea
              placeholder="用于该文本与各音色合成预览音频"
              value={previewAddText}
              onChange={(e) => setPreviewAddText(e.target.value)}
              rows={3}
            />
          </div>
          <div>
            <label className="block mb-1 font-medium text-sm">排序（数字越小越靠前）</label>
            <Input
              type="number"
              value={previewAddSortOrder}
              onChange={(e) =>
                setPreviewAddSortOrder(Number(e.target.value) || 0)
              }
            />
          </div>
        </div>
      </Modal>

      <Modal
        title="编辑预览文本"
        open={previewEditModalVisible}
        onCancel={() => {
          setPreviewEditModalVisible(false);
          setPreviewEditId(null);
        }}
        onOk={handlePreviewEdit}
        okText="保存"
        cancelText="取消"
        confirmLoading={previewEditLoading}
        okButtonProps={{ disabled: !previewEditText.trim() }}
      >
        <div className="space-y-3 py-2">
          <div>
            <label className="block mb-1 font-medium text-sm">预览文本</label>
            <TextArea
              value={previewEditText}
              onChange={(e) => setPreviewEditText(e.target.value)}
              rows={3}
            />
          </div>
          <div>
            <label className="block mb-1 font-medium text-sm">排序</label>
            <Input
              type="number"
              value={previewEditSortOrder}
              onChange={(e) =>
                setPreviewEditSortOrder(Number(e.target.value) || 0)
              }
            />
          </div>
        </div>
      </Modal>
    </div>
  );
}
