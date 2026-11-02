"""课节转换工程：把每句的原文、译文、说话人落盘，支持人工编辑后重新导出。

最终产物（字幕文件、配音音轨、换轨视频）是结果，这里记录的是「过程」：
哪一句、什么时间、原文是什么、译文是什么、属于哪个说话人。页面里改完译文
或说话人后，可以重新导出字幕，不必整条任务重跑。

工程文件放在 data/convert/<task_id>.json（data/ 不入库）。
"""

import json
import logging
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional

from api.db.file_manager import DATA_DIR

logger = logging.getLogger(__name__)

PROJECT_DIR = DATA_DIR / "convert"
_lock = threading.Lock()


def project_path(task_id: str) -> Path:
    return PROJECT_DIR / f"{task_id}.json"


def load(task_id: str) -> Optional[dict]:
    path = project_path(task_id)
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        logger.exception("读取转换工程失败：%s", task_id)
        return None


def save(task_id: str, data: dict) -> None:
    if not task_id:
        # 没有任务 id 就写不出可区分的文件名，宁可不落盘也不要互相覆盖
        logger.warning("转换工程缺少任务 id，跳过落盘")
        return
    data["updated_at"] = datetime.now(timezone.utc).isoformat()
    with _lock:
        PROJECT_DIR.mkdir(parents=True, exist_ok=True)
        tmp = project_path(task_id).with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        tmp.replace(project_path(task_id))


def _new_project(task_id: str, lesson_id: str, language: str, bilingual: bool) -> dict:
    return {
        "task_id": task_id,
        "lesson_id": lesson_id,
        "language": language,
        "bilingual": bilingual,
        "media": [],
        "updated_at": "",
    }


def record_media(
    task_id: str,
    lesson_id: str,
    language: str,
    bilingual: bool,
    media,
    cues: List[dict],
    translated: List[str],
    speakers: Optional[List[int]] = None,
) -> dict:
    """写入一个媒体的逐句工程数据（同一媒体重复调用会覆盖）。"""
    project = load(task_id) or _new_project(task_id, lesson_id, language, bilingual)
    project["lesson_id"] = lesson_id or project.get("lesson_id", "")
    project["language"] = language or project.get("language", "")
    project["bilingual"] = bool(bilingual)

    rows = []
    for index, cue in enumerate(cues):
        rows.append(
            {
                "index": index,
                "start": float(cue.get("start") or 0.0),
                "end": float(cue.get("end") or 0.0),
                "original": (cue.get("text") or "").strip(),
                "translated": (translated[index] if index < len(translated) else "").strip(),
                "speaker": (speakers[index] if speakers and index < len(speakers) else None),
            }
        )

    entry = {
        "media_id": media.id,
        "name": media.original_filename,
        "file_type": media.file_type,
        "cues": rows,
    }
    project["media"] = [item for item in project.get("media", []) if item.get("media_id") != media.id]
    project["media"].append(entry)
    save(task_id, project)
    return project


def update_segment(task_id: str, media_id: str, index: int, translated: str) -> Optional[dict]:
    """改一句译文，返回更新后的工程；找不到任务/媒体/句子时返回 None。"""
    project = load(task_id)
    if not project:
        return None
    for item in project.get("media", []):
        if item.get("media_id") != media_id:
            continue
        for cue in item.get("cues", []):
            if int(cue.get("index", -1)) == int(index):
                cue["translated"] = translated or ""
                save(task_id, project)
                return project
        return None
    return None


def media_cues(project: dict, media_id: str) -> Optional[tuple]:
    """取出某个媒体的 (cues, translated)，供导出复用原有写文件逻辑。"""
    for item in project.get("media", []):
        if item.get("media_id") != media_id:
            continue
        rows = item.get("cues", [])
        cues = [
            {
                "start": float(row.get("start") or 0.0),
                "end": float(row.get("end") or 0.0),
                "text": row.get("original") or "",
            }
            for row in rows
        ]
        translated = [row.get("translated") or "" for row in rows]
        return cues, translated
    return None


def speaker_map(project: dict) -> Dict[str, int]:
    """统计每个媒体里出现过的说话人，页面用来显示人数字段。"""
    result: Dict[str, int] = {}
    for item in project.get("media", []):
        speakers = {row.get("speaker") for row in item.get("cues", []) if row.get("speaker") is not None}
        result[item.get("media_id", "")] = len(speakers)
    return result
