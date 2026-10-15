import { useState, useEffect, type ReactNode } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  Card,
  Button,
  Typography,
  Select,
  Alert,
  Spin,
  Modal,
  Tree,
} from "antd";
import { ArrowLeftOutlined, CustomerServiceOutlined, CheckCircleOutlined, CloseCircleOutlined, FolderOutlined, FolderOpenOutlined } from "@ant-design/icons";
import { fileApi, ttsApi, type Folder, type TTSVoice } from "@/services/api";
import type { FileRecord } from "@/types";

const { Title, Text } = Typography;

const LANGUAGE_OPTIONS = [
  { value: "Chinese", label: "中文" },
  { value: "English", label: "English" },
  { value: "Auto", label: "自动检测" },
];

function formatDuration(seconds: number | null) {
  if (!seconds) return "-";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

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
  const [file, setFile] = useState<FileRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [voices, setVoices] = useState<TTSVoice[]>([]);
  const [voiceId, setVoiceId] = useState("");
  const [language, setLanguage] = useState("Chinese");
  const [folderId, setFolderId] = useState<string | null>(null);
  const [folderModalVisible, setFolderModalVisible] = useState(false);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [folderTreeExpandedKeys, setFolderTreeExpandedKeys] = useState<string[]>(["root"]);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [dubbing, setDubbing] = useState(false);
  const [result, setResult] = useState<FileRecord | null>(null);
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
    setResult(null);
    try {
      const fileRecord = await ttsApi.dub({
        subtitle_file_id: isSrt ? fileId : undefined,
        lyrics_file_id: isLrc ? fileId : undefined,
        voice_id: voiceId,
        language,
        folder_id: folderId || undefined,
      });
      setResult(fileRecord);
    } catch (err) {
      setDubError(err instanceof Error ? err.message : "配音合成失败");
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
            options={LANGUAGE_OPTIONS}
            className="w-full max-w-xs"
          />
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

      {result && (
        <Card title="生成结果">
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
              onClick={() => navigate(`/files/${result.id}`)}
            >
              查看文件详情
            </Button>
            <Button onClick={() => navigate("/files")}>
              返回文件管理
            </Button>
            <Button
              onClick={() => {
                window.open(fileApi.getStreamUrl(result.id) + "?download=true", "_blank");
              }}
            >
              下载
            </Button>
          </div>
        </Card>
      )}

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
