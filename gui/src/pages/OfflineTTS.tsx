import { useEffect, useRef, useState } from "react";
import { Tabs, Typography } from "antd";
import { fileApi, ttsApi, type TTSVoice } from "@/services/api";
import DubTtsCard from "@/components/tts/DubTtsCard";
import SingleTtsCard from "@/components/tts/SingleTtsCard";
import { DEFAULT_VOICES } from "@/components/tts/ttsOptions";

const { Title, Paragraph } = Typography;

// 默认保存目录：根目录下的 TTS 目录，不存在时由后端创建
const DEFAULT_SAVE_FOLDER = "TTS";

/** 离线 TTS 页：单句合成与字幕/歌词配音共用音色、语言、语速与保存目录 */
export default function OfflineTTS() {
  const [activeTab, setActiveTab] = useState("single");
  const [voices, setVoices] = useState<TTSVoice[]>(DEFAULT_VOICES);
  const [voiceId, setVoiceId] = useState("Vivian");
  const [language, setLanguage] = useState("zh");
  const [speed, setSpeed] = useState(1.0);
  const [folderId, setFolderId] = useState<string | null>(null);
  // 用户已经手动选过目录后，默认目录返回时不要覆盖用户的选择
  const folderTouchedRef = useRef(false);

  useEffect(() => {
    ttsApi
      .getVoices()
      .then((res) => setVoices(res.voices))
      .catch(() => {});
  }, []);

  // 保存目录默认落到 根目录/TTS（重名时后端直接返回已有目录），失败则回退根目录
  useEffect(() => {
    let cancelled = false;
    fileApi
      .createFolder(DEFAULT_SAVE_FOLDER, null)
      .then((folder) => {
        if (!cancelled && !folderTouchedRef.current) setFolderId(folder.id);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // 音色列表变化后（例如克隆音色被删）回退到第一个可用音色
  useEffect(() => {
    if (voices.length === 0) return;
    if (!voices.some((voice) => voice.id === voiceId)) setVoiceId(voices[0].id);
  }, [voices, voiceId]);

  const sharedProps = {
    voices,
    voiceId,
    onVoiceChange: setVoiceId,
    language,
    onLanguageChange: setLanguage,
    speed,
    onSpeedChange: setSpeed,
    folderId,
    onFolderChange: (next: string | null) => {
      folderTouchedRef.current = true;
      setFolderId(next);
    },
  };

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
          { key: "single", label: "单句 TTS", children: <SingleTtsCard {...sharedProps} /> },
          { key: "dub", label: "字幕/歌词配音", children: <DubTtsCard {...sharedProps} /> },
        ]}
      />
    </div>
  );
}
