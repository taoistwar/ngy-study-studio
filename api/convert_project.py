"""课节转换工程：把每句的原文、译文、说话人落盘，支持人工编辑后重新导出。

最终产物（字幕文件、配音音轨、换轨视频）是结果，这里记录的是「过程」：
哪一句、什么时间、原文是什么、译文是什么、属于哪个说话人。页面里改完译文
或说话人后，可以重新导出字幕，不必整条任务重跑。

工程文件放在 data/convert/<task_id>.json（data/ 不入库）。翻译每完成一批就
回填一次，任务失败后重试能从已译的句子接着翻，不必从第一句重来。
"""

import json
import logging
import shutil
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


def media_cache_dir(task_id: str, media_id: str) -> Path:
    """逐句配音片段缓存目录：重试配音时只补没合成过的句子。"""
    return PROJECT_DIR / task_id / media_id


def load(task_id: str) -> Optional[dict]:
    if not task_id:
        return None
    path = project_path(task_id)
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        logger.exception("读取转换工程失败：%s", task_id)
        return None


def _write_atomic(task_id: str, data: dict) -> None:
    """调用方已持有 _lock：写临时文件再原子替换，读者不会看到半个文件。"""
    data["updated_at"] = datetime.now(timezone.utc).isoformat()
    PROJECT_DIR.mkdir(parents=True, exist_ok=True)
    tmp = project_path(task_id).with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    tmp.replace(project_path(task_id))


def save(task_id: str, data: dict) -> None:
    if not task_id:
        # 没有任务 id 就写不出可区分的文件名，宁可不落盘也不要互相覆盖
        logger.warning("转换工程缺少任务 id，跳过落盘")
        return
    with _lock:
        _write_atomic(task_id, data)


def _mutate(task_id: str, mutator, default_factory=None):
    """load → 修改 → 原子写全程持锁。

    ``mutator`` 返回 ``(是否写入, 结果值)``。worker 逐批回填译文、页面人工
    改句子、配音写完成状态并发时，不再出现「后写的整份工程覆盖先写的一批」。
    """
    if not task_id:
        return None
    with _lock:
        project = load(task_id)
        if project is None and default_factory is not None:
            project = default_factory()
        if project is None:
            return None
        should_save, value = mutator(project)
        if should_save:
            _write_atomic(task_id, project)
        return value


def _copy_media_cache(source_task_id: str, target_task_id: str) -> None:
    """逐句配音片段缓存也按 task_id 分目录，继承工程时一并复制。"""
    if not source_task_id or not target_task_id:
        return
    src = PROJECT_DIR / source_task_id
    if not src.is_dir():
        return
    try:
        shutil.copytree(src, PROJECT_DIR / target_task_id, dirs_exist_ok=True)
    except Exception:
        logger.exception("复制配音片段缓存失败：%s -> %s", source_task_id, target_task_id)


def inherit_from_previous(task_id: str, lesson_id: str, language: str) -> bool:
    """新任务复用同课节同语言最近一次的工程，返回是否继承到。

    重复提交会生成新的 task_id；不继承的话，上次失败前已译好的句子、已完成的
    媒体都还躺在旧工程里，用户点一次重试等于从第一句重新识别翻译。
    """
    if not task_id or not lesson_id or project_path(task_id).exists():
        return False

    best_path = None
    best_updated = ""
    for path in PROJECT_DIR.glob("*.json"):
        if path.stem == task_id:
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
        if data.get("lesson_id") != lesson_id:
            continue
        if language and data.get("language") and data.get("language") != language:
            continue
        updated = data.get("updated_at") or ""
        if best_path is None or updated > best_updated:
            best_path, best_updated = path, updated
    if best_path is None:
        return False

    try:
        data = json.loads(best_path.read_text(encoding="utf-8"))
    except Exception:
        logger.exception("继承转换工程失败：%s", best_path)
        return False

    previous_task_id = data.get("task_id") or best_path.stem
    data["task_id"] = task_id
    data["inherited_from"] = previous_task_id
    with _lock:
        _write_atomic(task_id, data)
    _copy_media_cache(previous_task_id, task_id)
    logger.info("转换工程继承 %s -> %s（课节 %s）", previous_task_id, task_id, lesson_id)
    return True


def purge(task_id: str) -> None:
    """删任务时一并清掉工程记录和逐句配音缓存。"""
    if not task_id:
        return
    path = project_path(task_id)
    if path.exists():
        path.unlink()
    folder = PROJECT_DIR / task_id
    if folder.exists():
        shutil.rmtree(folder, ignore_errors=True)


def _new_project(task_id: str, lesson_id: str, language: str, bilingual: bool) -> dict:
    return {
        "task_id": task_id,
        "lesson_id": lesson_id,
        "language": language,
        "bilingual": bilingual,
        "media": [],
        "updated_at": "",
    }


def _find_media(project: dict, media_id: str) -> Optional[dict]:
    for item in project.get("media", []):
        if item.get("media_id") == media_id:
            return item
    return None


def _merge_rows(
    old_rows: List[dict],
    cues: List[dict],
    translated: Optional[List[str]] = None,
    speakers: Optional[List[Optional[int]]] = None,
) -> List[dict]:
    """按 index + 原文对齐旧行：原文没变就沿用旧译文/说话人，变了就清空重来。"""
    previous = {int(row.get("index", -1)): row for row in old_rows}
    rows: List[dict] = []
    for index, cue in enumerate(cues):
        text = (cue.get("text") or "").strip()
        old = previous.get(index) or {}
        same_text = (old.get("original") or "") == text
        if translated is not None and index < len(translated):
            target = (translated[index] or "").strip()
        else:
            target = (old.get("translated") or "") if same_text else ""
        if speakers is not None and index < len(speakers):
            speaker = speakers[index]
        else:
            speaker = old.get("speaker") if same_text else None
        rows.append(
            {
                "index": index,
                "start": float(cue.get("start") or 0.0),
                "end": float(cue.get("end") or 0.0),
                "original": text,
                "translated": target,
                "speaker": speaker,
            }
        )
    return rows


def record_media(
    task_id: str,
    lesson_id: str,
    language: str,
    bilingual: bool,
    media,
    cues: List[dict],
    translated: Optional[List[str]] = None,
    speakers: Optional[List[Optional[int]]] = None,
) -> dict:
    """写入一个媒体的逐句工程数据（同一媒体重复调用会覆盖，已译的句子按原文保留）。"""

    def apply(project):
        project["lesson_id"] = lesson_id or project.get("lesson_id", "")
        project["language"] = language or project.get("language", "")
        project["bilingual"] = bool(bilingual)

        previous = _find_media(project, media.id) or {}
        entry = {
            "media_id": media.id,
            "name": media.original_filename,
            "file_type": media.file_type,
            "cues": _merge_rows(previous.get("cues") or [], cues, translated, speakers),
            "done": bool(previous.get("done")),
            "outputs": previous.get("outputs") or {},
        }
        project["media"] = [
            item for item in project.get("media", []) if item.get("media_id") != media.id
        ]
        project["media"].append(entry)
        return True, project

    return _mutate(
        task_id,
        apply,
        default_factory=lambda: _new_project(task_id, lesson_id, language, bilingual),
    )


def ensure_media(
    task_id: str, lesson_id: str, language: str, bilingual: bool, media, cues: List[dict]
) -> dict:
    """先把 cue 骨架落盘：译文中途逐批回填，重试时据此续跑。"""
    return record_media(task_id, lesson_id, language, bilingual, media, cues)


def save_translations(task_id: str, media_id: str, start_index: int, texts: List[str]) -> int:
    """把一批译文写进工程（翻译中途也留进度），返回实际写入的句数。"""

    def apply(project):
        entry = _find_media(project, media_id)
        if not entry:
            return False, 0
        rows = {int(row.get("index", -1)): row for row in entry.get("cues") or []}
        updated = 0
        for offset, text in enumerate(texts):
            row = rows.get(start_index + offset)
            if not row:
                continue
            row["translated"] = (text or "").strip()
            updated += 1
        return updated > 0, updated

    return _mutate(task_id, apply) or 0


def translated_so_far(
    task_id: str, media_id: str, cues: List[dict], language: str = ""
) -> List[str]:
    """取上次已翻译的句子，返回与 cues 等长的列表（没译的为空串）。

    语言对不上、或原文变了的句子不算数，避免拿旧译文糊到新内容上。
    """
    result = [""] * len(cues)
    project = load(task_id)
    if not project:
        return result
    if language and project.get("language") and project["language"] != language:
        return result
    entry = _find_media(project, media_id)
    if not entry:
        return result
    rows = {int(row.get("index", -1)): row for row in entry.get("cues") or []}
    for index, cue in enumerate(cues):
        row = rows.get(index)
        if not row or (row.get("original") or "") != (cue.get("text") or "").strip():
            continue
        result[index] = row.get("translated") or ""
    return result


def media_entry(task_id: str, media_id: str) -> Optional[dict]:
    """某个媒体在工程里的记录；没有就返回 None。"""
    project = load(task_id)
    return _find_media(project, media_id) if project else None


def save_media_done(task_id: str, media_id: str, outputs: dict) -> None:
    """标记媒体已完成并记下产物 id，重试时直接沿用、不再重跑。"""

    def apply(project):
        entry = _find_media(project, media_id)
        if not entry:
            return False, None
        entry["done"] = True
        entry["outputs"] = outputs or {}
        entry["finished_at"] = datetime.now(timezone.utc).isoformat()
        return True, None

    _mutate(task_id, apply)


def update_segment(task_id: str, media_id: str, index: int, translated: str) -> Optional[dict]:
    """改一句译文，返回更新后的工程；找不到任务/媒体/句子时返回 None。"""

    def apply(project):
        for item in project.get("media", []):
            if item.get("media_id") != media_id:
                continue
            for cue in item.get("cues", []):
                if int(cue.get("index", -1)) == int(index):
                    cue["translated"] = translated or ""
                    return True, project
            return False, None
        return False, None

    return _mutate(task_id, apply)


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
