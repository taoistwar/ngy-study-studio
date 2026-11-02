"""转换产物写文件：把逐句译文写成字幕(.srt)/歌词(.lrc) 并入库。

转换主流程和详情页「按编辑结果重新导出」共用这两个函数，避免各写一份。
"""

import tempfile
from pathlib import Path
from typing import List

from api.db.file_manager import FileRecord


def write_cues_file(
    out_path: Path, cues: List[dict], translated: List[str], ext: str, bilingual: bool
) -> None:
    """按 SRT/LRC 写出转换结果；双语时 SRT 两行一条，LRC 用「 / 」拼在一行。"""
    from api.router.asr import format_lrc_timestamp, format_timestamp

    def _text(original: str, target: str) -> str:
        if not bilingual:
            return target or original
        if original and target:
            return f"{original}\n{target}" if ext == ".srt" else f"{original} / {target}"
        return original or target

    with open(out_path, "w", encoding="utf-8") as f:
        if ext == ".srt":
            for idx, (cue, target) in enumerate(zip(cues, translated), 1):
                f.write(f"{idx}\n")
                f.write(f"{format_timestamp(cue['start'])} --> {format_timestamp(cue['end'])}\n")
                f.write(f"{_text(cue['text'], target)}\n\n")
        else:
            for cue, target in zip(cues, translated):
                f.write(f"[{format_lrc_timestamp(cue['start'])}]{_text(cue['text'], target)}\n")


def write_converted_file(
    db, media, cues: List[dict], translated: List[str], lang_code: str, bilingual: bool
) -> FileRecord:
    """把译文写成字幕(.srt)/歌词(.lrc) 文件并入文件库，返回文件记录。"""
    is_video = media.file_type == "video"
    ext = ".srt" if is_video else ".lrc"
    stem = Path(media.original_filename).stem
    filename = f"{stem}_{lang_code}{'_bilingual' if bilingual else ''}{ext}"

    with tempfile.TemporaryDirectory() as temp_dir:
        out_path = Path(temp_dir) / filename
        write_cues_file(out_path, cues, translated, ext, bilingual)
        return db.add_file(
            source_path=str(out_path),
            original_filename=filename,
            file_type="subtitles" if is_video else "lyrics",
            file_category="convert",
            ref_id=media.id,
            folder_id=media.folder_id,  # 跟随媒体所在目录（课程目录）
            # 打标后再次转换不会把译文当成原文
            metadata={"converted": True, "language": lang_code, "bilingual": bilingual},
        )
