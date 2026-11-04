import { useEffect } from "react";
import { Card, Empty, Select, Space, Typography } from "antd";
import { fileApi, type InterpretationSentence } from "@/services/api";
import { useI18n } from "@/i18n";

const { Text } = Typography;

type MediaElement = HTMLVideoElement | HTMLAudioElement;

export interface SelectOption {
  value: string;
  label: string;
}

interface StudyMediaPanelProps {
  /** 媒体元素引用，由页面持有以便键盘控制和播放进度同步 */
  mediaRef: React.MutableRefObject<MediaElement | null>;
  /** 媒体元素挂载/卸载回调，页面据此重新绑定 timeupdate */
  onMediaMounted: (el: MediaElement | null) => void;
  mediaId: string;
  isVideo: boolean;
  onLoadedMetadata: () => void;
  audioOptions: SelectOption[];
  audioVersion: string;
  onAudioVersionChange: (language: string) => void;
  versionOptions: SelectOption[];
  subtitleVersion: string;
  onSubtitleVersionChange: (language: string) => void;
  sentences: InterpretationSentence[];
  currentIndex: number;
  onSeek: (time: number) => void;
  listRef: React.MutableRefObject<HTMLDivElement | null>;
  rowRefs: React.MutableRefObject<(HTMLDivElement | null)[]>;
}

/** 课节学习页左侧：媒体播放器 + 可点击跳转的字幕列表。 */
export function StudyMediaPanel({
  mediaRef,
  onMediaMounted,
  mediaId,
  isVideo,
  onLoadedMetadata,
  audioOptions,
  audioVersion,
  onAudioVersionChange,
  versionOptions,
  subtitleVersion,
  onSubtitleVersionChange,
  sentences,
  currentIndex,
  onSeek,
  listRef,
  rowRefs,
}: StudyMediaPanelProps) {
  const { t } = useI18n();

  // 根据播放进度自动滚动字幕列表：只滚动列表容器，当前句上方最多保留 3 行
  useEffect(() => {
    const container = listRef.current;
    const anchor = rowRefs.current[Math.max(0, currentIndex - 3)];
    if (!container || !anchor) return;
    const delta = anchor.getBoundingClientRect().top - container.getBoundingClientRect().top;
    container.scrollTo({ top: container.scrollTop + delta, behavior: "smooth" });
  }, [currentIndex, listRef, rowRefs]);

  return (
    <Card
      title={t("study.mediaAndSubtitles")}
      size="small"
      className="h-full flex flex-col"
      extra={
        audioOptions.length > 1 || versionOptions.length > 1 ? (
          <Space size={6} align="center">
            {audioOptions.length > 1 && (
              <Space size={2}>
                <Text type="secondary" className="text-xs">
                  {t("study.audioTrack")}
                </Text>
                <Select
                  size="small"
                  value={audioVersion}
                  onChange={onAudioVersionChange}
                  options={audioOptions}
                  style={{ minWidth: 118 }}
                />
              </Space>
            )}
            {versionOptions.length > 1 && (
              <Space size={2}>
                <Text type="secondary" className="text-xs">
                  {t("study.subtitleTrack")}
                </Text>
                <Select
                  size="small"
                  value={subtitleVersion}
                  onChange={onSubtitleVersionChange}
                  options={versionOptions}
                  style={{ minWidth: 118 }}
                />
              </Space>
            )}
          </Space>
        ) : null
      }
      bodyStyle={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        minHeight: 0,
        overflow: "hidden",
      }}
    >
      <div className="flex-shrink-0 mb-2">
        {isVideo ? (
          <video
            key={mediaId}
            ref={(el) => {
              mediaRef.current = el;
              onMediaMounted(el);
            }}
            src={fileApi.getStreamUrl(mediaId)}
            controls
            onLoadedMetadata={onLoadedMetadata}
            className="w-full rounded"
          />
        ) : (
          <audio
            key={mediaId}
            ref={(el) => {
              mediaRef.current = el;
              onMediaMounted(el);
            }}
            src={fileApi.getStreamUrl(mediaId)}
            controls
            onLoadedMetadata={onLoadedMetadata}
            className="w-full"
          />
        )}
      </div>
      <div
        ref={listRef}
        style={{ maxHeight: "calc(100vh - 180px)" }}
        className="flex-1 min-h-0 overflow-y-auto border rounded p-2 bg-gray-50"
      >
        {sentences.map((s, i) => (
          <div
            key={i}
            ref={(el) => {
              rowRefs.current[i] = el;
            }}
            role="button"
            tabIndex={0}
            className={`py-1 px-2 rounded cursor-pointer hover:bg-blue-50 transition-colors ${
              i === currentIndex ? "bg-blue-100" : ""
            }`}
            onClick={() => onSeek(s.time)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              onSeek(s.time);
            }}
          >
            <Text type="secondary" className="text-xs">
              {Math.floor(s.time / 60)}:{(s.time % 60).toFixed(1)}
            </Text>{" "}
            {s.text}
          </div>
        ))}
        {sentences.length === 0 && <Empty description={t("study.noSubtitles")} />}
      </div>
    </Card>
  );
}
