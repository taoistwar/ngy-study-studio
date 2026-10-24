"""
Parse SRT and LRC subtitle/lyrics content into list of {time, text}.
Also supports bilingual SRT (two text lines: original, translated per cue).
"""

import re
from pathlib import Path
from typing import List, Dict, Any, Optional

# hh:mm:ss,ms or hh:mm:ss.ms
_SRT_TIME = re.compile(
    r"^(\d{1,2}):(\d{2}):(\d{2})[.,](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[.,](\d{3})"
)


def _time_to_sec(h: int, m: int, s: int, ms: int) -> float:
    return h * 3600 + m * 60 + s + ms / 1000.0


def parse_srt_bilingual_content(content: str) -> List[Dict[str, Any]]:
    """
    解析与 write_bilingual_srt 同格式的双臂 SRT。

    每个 cue 期望：序号行、时间行、原文行、译文行、空行。至少两行正文，否则不收录该块。

    Returns:
        每项含: start, end, text(原文), translated(译文)（秒、字符串）
    """
    results: List[Dict[str, Any]] = []
    if not (content and content.strip()):
        return results

    blocks = re.split(r"\n\s*\n", content.strip())
    for block in blocks:
        lines = [ln.strip() for ln in block.strip().splitlines() if ln is not None]
        if not lines:
            continue
        time_idx = -1
        for i, ln in enumerate(lines):
            if " --> " in ln:
                time_idx = i
                break
        if time_idx < 0:
            continue
        m = _SRT_TIME.match(lines[time_idx].replace("\t", " ").strip())
        if not m:
            continue
        g = m.groups()
        start = _time_to_sec(int(g[0]), int(g[1]), int(g[2]), int(g[3]))
        end = _time_to_sec(int(g[4]), int(g[5]), int(g[6]), int(g[7]))
        body = lines[time_idx + 1 :]
        if not body:
            continue
        if start >= end:
            continue
        if len(body) < 2:
            continue
        text_a = body[0].strip()
        text_b = body[1].strip()
        if not text_a or not text_b:
            continue
        text_join_rest = " ".join(body[2:]).strip()
        if text_join_rest:
            text_b = f"{text_b} {text_join_rest}"
        results.append(
            {
                "start": float(start),
                "end": float(end),
                "text": text_a,
                "translated": text_b,
            }
        )
    return sorted(results, key=lambda x: (x["start"], x["end"]))


def validate_srt_bilingual_cues(segments: List[Dict[str, Any]]) -> None:
    """在 parse 后做结构与时序校验。失败抛出 ValueError（不含与视频时长的比较）。"""
    if not segments:
        raise ValueError("SRT 未解析到任何带双语文本的字幕块。请检查格式是否为：每块含原文行+译文行。")
    for i, seg in enumerate(segments):
        if "start" not in seg or "end" not in seg:
            raise ValueError(f"第 {i+1} 条缺 start/end 字段。")
        if float(seg["end"]) <= float(seg["start"]):
            raise ValueError(
                f"第 {i+1} 条时间无效：end 必须大于 start " f"（{seg['start']} – {seg['end']}）"
            )
        t = (seg.get("text") or "").strip()
        u = (seg.get("translated") or "").strip()
        if not t or not u:
            raise ValueError(f"第 {i+1} 条要求同时有「原文」和「译文」两行正文。")


def srt_duration_mismatch_message(
    segments: List[Dict[str, Any]], video_duration_sec: float, *, margin_sec: float = 2.0
) -> Optional[str]:
    """
    若最后一条 end 比视频结束时间晚很多，返回可展示的警告中文句；否则 None。
    不阻止流程，由调用方打印 _log 即可。
    """
    if not segments or video_duration_sec is None or video_duration_sec <= 0:
        return None
    over = float(segments[-1]["end"]) - float(video_duration_sec)
    if over > margin_sec:
        return (
            f"预检：最后一条字幕结束为 {float(segments[-1]['end']):.1f}s，"
            f"视频时长 {video_duration_sec:.1f}s，超约 {over:.1f}s；请确认该 SRT 与此视频为同一源。"
        )
    return None


def read_and_validate_srt_bilingual(path: str | Path) -> List[Dict[str, Any]]:
    """
    读取并校验双臂 SRT 文件；返回与 parse_srt_bilingual_content 相同结构。

    :raises FileNotFoundError: 路径非文件
    :raises OSError/UnicodeError: 无法读文件
    :raises ValueError: 内容无效
    """
    p = Path(path)
    if not p.is_file():
        raise FileNotFoundError(f"字幕文件不存在: {p}")

    try:
        raw = p.read_text(encoding="utf-8")
    except UnicodeDecodeError as e:
        raise ValueError("字幕文件须为 UTF-8 编码，当前解码失败。") from e

    segments = parse_srt_bilingual_content(raw)
    if not segments:
        raise ValueError("未能从文件中解析到有效的双语字幕块（每块需含「时间行 + 原文行 + 译文行」）。")

    validate_srt_bilingual_cues(segments)
    return segments


def parse_srt(content: str) -> List[Dict[str, Any]]:
    """
    Parse SRT content. Returns list of {"time": float (seconds), "text": str}, sorted by time.
    """
    lines: List[Dict[str, Any]] = []
    blocks = content.strip().split("\n\n")
    for block in blocks:
        part = block.strip().split("\n")
        if len(part) < 2:
            continue
        time_line = None
        for line in part:
            if " --> " in line:
                time_line = line
                break
        if not time_line:
            continue
        m = re.search(r"(\d{2}):(\d{2}):(\d{2}),(\d{3})", time_line)
        if not m:
            continue
        h, mi, s, ms = int(m.group(1)), int(m.group(2)), int(m.group(3)), int(m.group(4))
        time_sec = h * 3600 + mi * 60 + s + ms / 1000.0
        idx = part.index(time_line)
        text = " ".join(part[idx + 1 :]).strip()
        if text:
            lines.append({"time": time_sec, "text": text})
    lines.sort(key=lambda x: x["time"])
    return lines


def parse_srt_cues(content: str) -> List[Dict[str, Any]]:
    """
    Parse SRT keeping cue end times. Returns list of {"start", "end", "text"} (seconds).

    与 parse_srt 的区别：这里保留原始的结束时间，多行正文用空格拼成一句，
    供「按原文时间轴重写译文」的场景使用（如课节转换）。
    """
    cues: List[Dict[str, Any]] = []
    if not (content and content.strip()):
        return cues
    for block in content.strip().split("\n\n"):
        lines = [ln.strip() for ln in block.strip().splitlines() if ln.strip()]
        time_idx = next((i for i, ln in enumerate(lines) if " --> " in ln), -1)
        if time_idx < 0:
            continue
        m = _SRT_TIME.match(lines[time_idx].replace("\t", " "))
        if not m:
            continue
        g = m.groups()
        start = _time_to_sec(int(g[0]), int(g[1]), int(g[2]), int(g[3]))
        end = _time_to_sec(int(g[4]), int(g[5]), int(g[6]), int(g[7]))
        text = " ".join(lines[time_idx + 1 :]).strip()
        if not text or end <= start:
            continue
        cues.append({"start": float(start), "end": float(end), "text": text})
    cues.sort(key=lambda x: x["start"])
    return cues


def parse_lrc(content: str) -> List[Dict[str, Any]]:
    """
    Parse LRC content. Returns list of {"time": float (seconds), "text": str}, sorted by time.
    """
    lines: List[Dict[str, Any]] = []
    time_re = re.compile(r"\[(\d{2}):(\d{2})\.(\d{2,3})\]")
    for line in content.split("\n"):
        match = time_re.search(line)
        if match:
            minutes = int(match.group(1))
            seconds = int(match.group(2))
            ms = match.group(3).ljust(3, "0")[:3]
            milliseconds = int(ms)
            time_sec = minutes * 60 + seconds + milliseconds / 1000.0
            text = time_re.sub("", line).strip()
            if text:
                lines.append({"time": time_sec, "text": text})
    lines.sort(key=lambda x: x["time"])
    return lines
