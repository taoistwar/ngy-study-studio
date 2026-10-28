import { useState, useEffect, type ReactNode } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  Card,
  Button,
  Typography,
  Select,
  Slider,
  Alert,
  Spin,
  Modal,
  Tree,
  message,
} from "antd";
import { ArrowLeftOutlined, CustomerServiceOutlined, CloseCircleOutlined, FolderOutlined, FolderOpenOutlined } from "@ant-design/icons";
import { fileApi, ttsApi, ttsRecordApi, type Folder, type TTSVoice } from "@/services/api";
import { languageLabel, useLanguages } from "@/services/languages";
import type { FileRecord } from "@/types";

const { Title, Text } = Typography;

// TTS 模型支持的语言代码（Auto 是模型自己的语言探测哨兵值，原样透传），
// 展示文案由 /api/languages 提供
const TTS_LANGUAGE_CODES = ["zh", "en"];

// 语速倍率范围，与后端 api/tts/model.py 的 SPEED_MIN/SPEED_MAX 保持一致
const SPEED_MIN = 0.5;
const SPEED_MAX = 2.0;
const SPEED_STEP = 0.05;

type FolderTreeNode = { key: string; title: ReactNode; children?: FolderTreeNode[] };

function buildFolderTreeData(folderList: Folder[]): FolderTreeNode[] {
  return folderList.map((folder) => ({
    key: folder.id,
    title: (
      <span className="flex items-center gap-1">
        <FolderOutlined className="text-yellow-500" />
        {folder.name}
      </span>
    ),
    children: folder.children?.length ? buildFolderTreeData(folder.children) : undefined,
  }));
}

export default function DubFromFile() {
  const { fileId } = useParams<{ fileId: string }>();
  const navigate = useNavigate();
  const languages = useLanguages();
  const languageOptions = [
    ...TTS_LANGUAGE_CODES.map((code) => ({
      value: code,
      label: languageLabel(languages, code) || code,
    })),
    { value: "Auto", label: "自动检测" },
  ];
  const [file, setFile] = useState<FileRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [voices, setVoices] = useState<TTSVoice[]>([]);
  const [voiceId, setVoiceId] = useState("");
  const [language, setLanguage] = useState("zh");
  const [speed, setSpeed] = useState(1.0);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [folderModalVisible, setFolderModalVisible] = useState(false);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [folderTreeExpandedKeys, setFolderTreeExpandedKeys] = useState<string[]>(["root"]);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [dubbing, setDubbing] = useState(false);
  const [dubError, setDubError] = useState("");

  useEffect(() => {
    if (!fileId) return;
    (async () => {
      setLoading(true);
      setError("");
      try {
        const [fileRes, voicesRes] = await Promise.all([
          fileApi.get(fileId),
          ttsApi.getVoices(),
        ]);
        setFile(fileRes);
        setVoices(voicesRes.voices ?? []);
        if (voicesRes.voices?.length) {
          setVoiceId(voicesRes.voices[0].id);
        }
        if (fileRes.file_type !== "lyrics" && fileRes.file_type !== "subtitles") {
          setError("该文件不是歌词或字幕类型，无法配音");
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "加载失败");
      } finally {
        setLoading(false);
      }
    })();
  }, [fileId]);

  useEffect(() => {
    if (voices.length > 0 && !voiceId) setVoiceId(voices[0].id);
  }, [voices]);

  useEffect(() => {
    if (folderModalVisible) {
      fileApi.getFolderTree().then((res) => setFolders(res.folders)).catch(() => {});
      setSelectedFolderId(folderId);
    }
  }, [folderModalVisible, folderId]);

  const folderTreeData: FolderTreeNode[] = [
    {
      key: "root",
      title: (
        <span className="flex items-center gap-1">
          <FolderOpenOutlined className="text-yellow-500" />
          根目录
        </span>
      ),
      children: buildFolderTreeData(folders),
    },
  ];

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

  const handleConfirmFolder = () => {
    setFolderId(selectedFolderId === "root" ? null : selectedFolderId);
    setFolderModalVisible(false);
  };

  const handleDub = async () => {
    if (!fileId || !file) return;
    const name = (file.original_filename ?? "").toLowerCase();
    const isSrt = name.endsWith(".srt");
    const isLrc = name.endsWith(".lrc");
    if (!isSrt && !isLrc) {
      setDubError("请选择 .srt 字幕文件或 .lrc 歌词文件");
      return;
    }
    setDubbing(true);
    setDubError("");
    try {
      // 与离线合成一致：先建配音记录 + 每行一个片段任务，再进记录详情看进度
      const record = await ttsRecordApi.createDub({
        subtitle_file_id: isSrt ? fileId : undefined,
        lyrics_file_id: isLrc ? fileId : undefined,
        title: `${(file.original_filename ?? "字幕").replace(/\.[^.]+$/, "")} 配音`,
        voice_id: voiceId,
        language,
        speed,
        folder_id: folderId || undefined,
      });
      message.success(`已提交配音任务（共 ${record.total} 行），各行会排队合成`);
      navigate(`/tts-records/${record.id}`);
    } catch (err) {
      setDubError(err instanceof Error ? err.message : "提交配音任务失败");
    } finally {
      setDubbing(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-2xl mx-auto p-4">
        <Spin tip="加载中..." />
      </div>
    );
  }

  if (error || !file) {
    return (
      <div className="max-w-2xl mx-auto p-4">
        <Button type="text" icon={<ArrowLeftOutlined />} onClick={() => navigate("/files")}>
          返回文件管理
        </Button>
        <Alert message={error || "文件不存在"} type="error" className="mt-4" />
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto p-4">
      <Button type="text" icon={<ArrowLeftOutlined />} onClick={() => navigate("/files")}>
        返回文件管理
      </Button>
      <Title level={3} className="mt-2">
        歌词/字幕配音
      </Title>
      <Text type="secondary" className="block mb-4">
        将当前歌词或字幕按时间轴生成配音，生成文件会加入文件管理。
      </Text>

      <Card className="mb-4">
        <div className="mb-4">
          <label className="block mb-2 font-medium">当前文件</label>
          <Text>{file.original_filename}</Text>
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
        <div className="flex gap-2">
          <Button
            type="primary"
            size="large"
            icon={<CustomerServiceOutlined />}
            loading={dubbing}
            onClick={handleDub}
            disabled={dubbing}
          >
            生成配音
          </Button>
        </div>
        {dubError && (
          <Alert
            message={dubError}
            type="error"
            showIcon
            icon={<CloseCircleOutlined />}
            className="mt-4"
          />
        )}
      </Card>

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
    </div>
  );
}
