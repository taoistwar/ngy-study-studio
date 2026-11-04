import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Alert, Button, Spin, Typography } from "antd";
import { ArrowLeftOutlined } from "@ant-design/icons";
import {
  fileApi,
  interpretationApi,
  lessonApi,
  type InterpretationSentence,
  type Lesson,
} from "@/services/api";
import { useAuthStore } from "@/stores";
import { useI18n } from "@/i18n";
import { useLanguageName } from "@/i18n/languageName";
import type { FileRecord } from "@/types";
import { StudyMediaPanel } from "@/components/course/StudyMediaPanel";
import { StudyQaPanel } from "@/components/course/StudyQaPanel";

const { Title } = Typography;

export default function Study() {
  const { lessonId } = useParams<{ lessonId: string }>();
  const navigate = useNavigate();
  const { t } = useI18n();
  const languageName = useLanguageName();
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const subtitleListRef = useRef<HTMLDivElement | null>(null);
  const subtitleRowRefs = useRef<(HTMLDivElement | null)[]>([]);
  /** 媒体元素挂载后置为 true，确保 timeupdate 在 ref 就绪后再绑定 */
  const [mediaMounted, setMediaMounted] = useState(false);
  /** 当前播放的音轨：空表示原声，否则是某个语言版本的配音 */
  const [audioVersion, setAudioVersion] = useState("");
  /** 配音版本的文件详情（需要判断是换轨视频还是纯音轨） */
  const [dubFiles, setDubFiles] = useState<{ [key: string]: FileRecord }>({});
  /** 切换音轨时记录播放位置，重挂载媒体后恢复 */
  const resumeRef = useRef<{ time: number; playing: boolean } | null>(null);

  const permissions = useAuthStore((s) => s.user?.permissions ?? []);
  const currentUserId = useAuthStore((s) => s.user?.id);
  const can = (permission: string) => permissions.includes(permission);
  const canAsk = can("ask");
  const canInterpret = can("interpret");
  const canEdit = can("edit");

  const [lesson, setLesson] = useState<Lesson | null>(null);
  const [mediaFile, setMediaFile] = useState<FileRecord | null>(null);
  /** 当前所选语言版本的句子（空字符串表示原文） */
  const [sentences, setSentences] = useState<InterpretationSentence[]>([]);
  const [subtitleVersion, setSubtitleVersion] = useState("");
  const [currentTime, setCurrentTime] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // 音轨选项：只有存在配音产物的语言版本才列出来
  const audioOptions = [
    { value: "", label: t("study.originalAudio") },
    ...(lesson?.versions ?? [])
      .filter((v) => (v.dub_file_ids?.length ?? 0) > 0)
      .map((v) => ({
        value: v.language,
        label: t("study.dubbedAudio", { language: languageName(v.language) }),
      })),
  ];

  const dubVersion = (lesson?.versions ?? []).find(
    (v) => v.language === audioVersion && (v.dub_file_ids?.length ?? 0) > 0
  );
  const dubCandidates = (dubVersion?.dub_file_ids ?? [])
    .map((id) => dubFiles[id])
    .filter((file): file is FileRecord => Boolean(file));
  // 混音换轨视频优先（画面 + 背景音 + 配音），只有音轨时退回纯音频
  const dubPlayableFile =
    dubCandidates.find((file) => file.file_type === "video") ?? dubCandidates[0];
  const activeMedia = dubPlayableFile ?? mediaFile;
  const activeMediaId = activeMedia?.id ?? lesson?.media_file_id ?? "";
  const activeIsVideo =
    activeMedia?.file_type === "video" || (activeMedia?.mime_type || "").startsWith("video/");

  /** 当前解读/提问依据的语言版本；原文即课节自身语言 */
  const targetLanguage = subtitleVersion || lesson?.language || "";
  const targetLanguageLabel = languageName(targetLanguage) || t("study.original");

  useEffect(() => {
    if (!lessonId) return;
    (async () => {
      setLoading(true);
      setError("");
      setSubtitleVersion("");
      setAudioVersion("");
      try {
        const c = await lessonApi.get(lessonId);
        setLesson(c);
        setMediaFile(await fileApi.get(c.media_file_id));
        // 配音版本里可能有「混音换轨视频」和「纯配音音轨」两类文件，需要知道类型才能选播放源
        const dubIds = (c.versions ?? []).flatMap((v) => v.dub_file_ids ?? []);
        if (dubIds.length > 0) {
          const files = await Promise.all(dubIds.map((id) => fileApi.get(id).catch(() => null)));
          const map: { [key: string]: FileRecord } = {};
          files.forEach((file) => {
            if (file) map[file.id] = file;
          });
          setDubFiles(map);
        } else {
          setDubFiles({});
        }
        const sentRes = await interpretationApi.getSentences(lessonId);
        setSentences(sentRes.sentences ?? []);
      } catch (e) {
        setError(e instanceof Error ? e.message : t("study.loadFailed"));
      } finally {
        setLoading(false);
      }
    })();
    // 仅在课节变化时重新加载；文案随界面语言单独渲染
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lessonId]);

  // 随播放进度同步 currentTime，用于字幕/歌词自动切换（等媒体元素挂载后再绑定）
  useEffect(() => {
    const el = mediaRef.current;
    if (!el) return;
    const syncTime = () => setCurrentTime(el.currentTime);
    el.addEventListener("timeupdate", syncTime);
    el.addEventListener("seeked", syncTime);
    syncTime();
    return () => {
      el.removeEventListener("timeupdate", syncTime);
      el.removeEventListener("seeked", syncTime);
    };
  }, [mediaFile, lesson, mediaMounted, activeMediaId]);

  // 空格键播放/暂停：焦点在输入控件、按钮、弹窗、折叠面板或媒体原生控件上时不拦截。
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat) return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      const blocked =
        "input, textarea, select, button, [role='combobox'], [role='option'], a[href], video, audio, [contenteditable='true'], .ant-select, .ant-modal-root, .ant-collapse-header";
      if (target?.closest?.(blocked)) return;
      const el = mediaRef.current;
      if (!el) return;
      e.preventDefault();
      if (el.paused) el.play().catch(() => {});
      else el.pause();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const originalLanguage = lesson?.language ?? null;
  const versionOptions = [
    {
      value: "",
      label: originalLanguage
        ? t("study.originalWith", { language: languageName(originalLanguage) })
        : t("study.original"),
    },
    ...(lesson?.versions ?? [])
      .filter(
        (v) =>
          v.language !== originalLanguage &&
          (v.subtitle_file_ids.length > 0 || v.lyrics_file_ids.length > 0)
      )
      .map((v) => ({ value: v.language, label: languageName(v.language) })),
  ];

  const indexAt = (rows: InterpretationSentence[]) => {
    for (let i = rows.length - 1; i >= 0; i--) {
      if (currentTime >= rows[i].time) return i;
    }
    return 0;
  };
  const currentIndex = indexAt(sentences);
  const currentSentence = sentences[currentIndex];

  /** 切换语言版本：字幕与解读一起切，解读强制用该版本语言输出 */
  const handleVersionChange = async (language: string) => {
    if (!lessonId || !lesson) return;
    setSubtitleVersion(language);
    setError("");
    try {
      const sentRes = await interpretationApi.getSentences(lessonId, language || undefined);
      setSentences(sentRes.sentences ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("study.versionLoadFailed"));
      setSubtitleVersion("");
    }
  };

  const handleAudioVersionChange = (language: string) => {
    const el = mediaRef.current;
    if (el) {
      resumeRef.current = { time: el.currentTime, playing: !el.paused };
    }
    setAudioVersion(language);
  };

  /** 换轨后媒体元素会重新挂载，恢复到切换前的播放位置和状态 */
  const handleMediaLoadedMetadata = () => {
    const el = mediaRef.current;
    const resume = resumeRef.current;
    resumeRef.current = null;
    if (!el || !resume) return;
    el.currentTime = Math.min(resume.time, el.duration || resume.time);
    if (resume.playing) void el.play().catch(() => {});
  };

  const seekToSubtitle = (time: number) => {
    const el = mediaRef.current;
    if (!el) return;
    const wasPlaying = !el.paused;
    el.currentTime = time;
    if (wasPlaying) el.play().catch(() => {});
  };

  if (loading || !lesson) {
    return (
      <div className="flex justify-center items-center min-h-[400px]">
        <Spin size="large" />
      </div>
    );
  }

  return (
    <div className="flex flex-col min-h-[calc(100vh-8rem)] space-y-4">
      <div className="flex items-center gap-4 flex-shrink-0">
        <Button icon={<ArrowLeftOutlined />} onClick={() => navigate(`/courses/${lesson.course_id}`)}>
          {t("study.backToCourse")}
        </Button>
        <span
          className="flex-1 truncate text-center text-[15px] font-medium"
          title={lesson.course_name || undefined}
        >
          {lesson.course_name || ""}
        </span>
        <Title level={5} className="!mb-0 flex-shrink-0">
          {t("study.modeTitle")}
        </Title>
      </div>

      {error && (
        <Alert message={error} type="error" showIcon closable onClose={() => setError("")} />
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 flex-1 min-h-0">
        <StudyMediaPanel
          mediaRef={mediaRef}
          onMediaMounted={(el) => setMediaMounted(!!el)}
          mediaId={activeMediaId}
          isVideo={activeIsVideo}
          onLoadedMetadata={handleMediaLoadedMetadata}
          audioOptions={audioOptions}
          audioVersion={audioVersion}
          onAudioVersionChange={handleAudioVersionChange}
          versionOptions={versionOptions}
          subtitleVersion={subtitleVersion}
          onSubtitleVersionChange={handleVersionChange}
          sentences={sentences}
          currentIndex={currentIndex}
          onSeek={seekToSubtitle}
          listRef={subtitleListRef}
          rowRefs={subtitleRowRefs}
        />

        <StudyQaPanel
          lessonId={lessonId ?? ""}
          language={targetLanguage}
          languageLabel={targetLanguageLabel}
          sentenceIndex={currentIndex}
          sentenceText={currentSentence?.text}
          canAsk={canAsk}
          canInterpret={canInterpret}
          canEdit={canEdit}
          currentUserId={currentUserId}
        />
      </div>
    </div>
  );
}
