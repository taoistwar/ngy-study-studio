import type { ReactNode } from "react";
import { AudioOutlined, FileOutlined, VideoCameraOutlined } from "@ant-design/icons";

export interface AudioState {
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  isLoading: boolean;
  error: string | null;
}

export interface LyricLine {
  time: number;
  text: string;
}

export function formatFileSize(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}

export function formatDuration(seconds: number | null): string {
  if (!seconds) return "-";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function getFileTypeIcon(mimeType: string | undefined): ReactNode {
  if (!mimeType) return <FileOutlined />;
  if (mimeType.startsWith("audio/")) return <AudioOutlined />;
  if (mimeType.startsWith("video/")) return <VideoCameraOutlined />;
  return <FileOutlined />;
}

export function getFileCategory(mimeType: string | undefined): "audio" | "video" | "other" {
  if (!mimeType) return "other";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("video/")) return "video";
  return "other";
}

export function parseLRC(lrcContent: string): LyricLine[] {
  const lines: LyricLine[] = [];
  const timeRegex = /\[(\d{2}):(\d{2})\.(\d{2,3})\]/;

  for (const line of lrcContent.split("\n")) {
    const match = line.match(timeRegex);
    if (!match) continue;
    const minutes = parseInt(match[1], 10);
    const seconds = parseInt(match[2], 10);
    const milliseconds = parseInt(match[3].padEnd(3, "0"), 10);
    const text = line.replace(timeRegex, "").trim();
    if (text) lines.push({ time: minutes * 60 + seconds + milliseconds / 1000, text });
  }

  return lines.sort((a, b) => a.time - b.time);
}

export function parseSRT(srtContent: string): LyricLine[] {
  const lines: LyricLine[] = [];
  const blocks = srtContent.trim().split(/\n\s*\n/);

  for (const block of blocks) {
    const blockLines = block.trim().split("\n");
    if (blockLines.length < 2) continue;

    // 时间行格式：00:00:00,000 --> 00:00:00,000
    const timeLine = blockLines.find((line) => line.includes("-->"));
    if (!timeLine) continue;

    const timeMatch = timeLine.match(/(\d{2}):(\d{2}):(\d{2}),(\d{3})/);
    if (!timeMatch) continue;

    const hours = parseInt(timeMatch[1], 10);
    const minutes = parseInt(timeMatch[2], 10);
    const seconds = parseInt(timeMatch[3], 10);
    const milliseconds = parseInt(timeMatch[4], 10);

    // 字幕文本是时间行之后的所有行
    const timeLineIndex = blockLines.indexOf(timeLine);
    const text = blockLines.slice(timeLineIndex + 1).join(" ").trim();
    if (text) {
      lines.push({ time: hours * 3600 + minutes * 60 + seconds + milliseconds / 1000, text });
    }
  }

  return lines.sort((a, b) => a.time - b.time);
}

export function formatLrcTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 100);
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}.${ms.toString().padStart(2, "0")}`;
}

export function formatSrtTime(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 1000);
  return `${hours.toString().padStart(2, "0")}:${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")},${ms.toString().padStart(3, "0")}`;
}
