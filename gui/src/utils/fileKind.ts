import type { FileRecord } from "@/types";

/** 是否为视频文件（按 MIME 或 file_type 判断）。 */
export const isVideoFile = (mimeType?: string, fileType?: string): boolean => {
  if (mimeType && mimeType.startsWith("video/")) return true;
  if (fileType === "video") return true;
  return false;
};

/** 是否为可播放的音频/视频文件（排除歌词、字幕等文本类文件）。 */
export const isPlayableMediaFile = (record: FileRecord): boolean => {
  if (record.file_type === "audio" || record.file_type === "video") return true;
  if (record.mime_type?.startsWith("audio/") || record.mime_type?.startsWith("video/")) return true;
  return false;
};

/** 是否为字幕或歌词文件。 */
export const isSubtitleOrLyricsFile = (record: FileRecord): boolean =>
  record.file_type === "lyrics" || record.file_type === "subtitles";
