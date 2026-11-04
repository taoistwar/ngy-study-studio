"""课节转换的共用工具：任务查找、模型解析、读源字幕、识别、配音与断点续跑。"""

import json
import logging
from typing import List, Optional

from fastapi import HTTPException

from api.convert_project import (
    ensure_media,
    media_cache_dir,
    media_entry,
    translated_so_far,
)
from api.db.file_manager import get_db
from api.utils.subtitle_parser import parse_lrc, parse_srt_cues

logger = logging.getLogger(__name__)


def check_cancelled(state) -> None:
    checker = getattr(state, "check_cancelled", None)
    if callable(checker):
        checker()


def resolve_translate_model(db, provider_id: Optional[str], model_id: Optional[str]):
    """定位翻译用的大模型；未指定时取第一个提供方的第一个模型。"""
    if provider_id:
        provider = db.get_llm_provider(provider_id)
        if not provider:
            raise HTTPException(status_code=404, detail="大模型提供方不存在")
    else:
        providers = db.list_llm_providers()
        if not providers:
            raise HTTPException(status_code=400, detail="未配置大模型提供方，请先在设置中添加")
        provider = providers[0]

    try:
        models = json.loads(provider.models_json) if provider.models_json else []
    except (TypeError, ValueError):
        models = []
    model_ids = [m.get("id") for m in models if isinstance(m, dict) and m.get("id")]
    if model_id:
        if model_id not in model_ids:
            raise HTTPException(status_code=400, detail=f"大模型中没有该模型: {model_id}")
        return provider, model_id
    if not model_ids:
        raise HTTPException(status_code=400, detail="该大模型没有可用模型，请先拉取模型列表")
    return provider, model_ids[0]


def find_active_convert_task(db, lesson_id: str) -> Optional[dict]:
    """找该课节正在排队/执行的转换任务，避免同一课节并发转换。"""
    matches = [
        task
        for task in db.list_offline_tasks(
            statuses=["pending", "processing"], task_type="lesson_convert"
        )
        if (task.get("payload") or {}).get("lesson_id") == lesson_id
    ]
    if not matches:
        return None
    # 排队中的任务优先返回，便于同语言重复提交时复用同一个 task_id
    return next((task for task in matches if task.get("status") == "pending"), matches[0])


def read_source_cues(db, file_id: str) -> List[dict]:
    """把已关联的字幕/歌词读成 [{start, end, text}]，读不到时返回空列表。"""
    file = db.get_file(file_id)
    if not file:
        return []
    path = db.get_full_file_path(file.file_path)
    if not path.exists():
        return []
    content = path.read_text(encoding="utf-8", errors="replace")

    if path.suffix.lower() == ".srt":
        return [
            {"start": c["start"], "end": c["end"], "text": c["text"]}
            for c in parse_srt_cues(content)
            if c["text"]
        ]

    # LRC 只有行首时间，结束时间按下一行推算
    lines = parse_lrc(content)
    cues: List[dict] = []
    for idx, item in enumerate(lines):
        start = float(item.get("time") or 0.0)
        if idx + 1 < len(lines):
            end = max(start + 0.01, float(lines[idx + 1].get("time") or start) - 0.001)
        else:
            end = start + 5.0
        text = (item.get("text") or "").strip()
        if text:
            cues.append({"start": start, "end": end, "text": text})
    return cues


def pick_source_file(db, file_ids: Optional[List[str]], media_id: str) -> Optional[str]:
    """挑这次转换的原文文件：跳过转换产物，优先与当前媒体对应，其次课节唯一的那份。"""
    sources = []
    for fid in file_ids or []:
        record = db.get_file(fid)
        if not record or (record.metadata or {}).get("converted"):
            continue
        sources.append(record)
    for record in sources:
        if record.ref_id == media_id:
            return record.id
    return sources[0].id if len(sources) == 1 else None


def segments_to_cues(segments: Optional[List[dict]]) -> List[dict]:
    """识别结果段落转成待翻译的 cue。"""
    cues: List[dict] = []
    for seg in segments or []:
        text = (seg.get("text") or "").strip()
        if not text:
            continue
        start = float(seg.get("start") or 0.0)
        end = float(seg.get("end") or start)
        cues.append({"start": start, "end": max(end, start + 0.01), "text": text})
    return cues


def recognize_media(state, media, is_video: bool):
    """媒体没有原文字幕/歌词时先跑一次识别，返回 (cues, 新生成的原文文件 id)。"""
    from api.offline_task_manager import ChildState
    from api.router.asr import RecognizeRequest, _run_offline_job

    local = ChildState(state, message_prefix=f"识别 {media.original_filename}：")
    _run_offline_job(
        local,
        media.id,
        RecognizeRequest(generate_subtitle=is_video, generate_lyrics=not is_video),
        is_video,
    )
    if local.get("status") != "completed":
        raise RuntimeError(local.get("error") or "识别失败")
    result = local.get("result") or {}
    cues = segments_to_cues(result.get("segments"))
    original_id = result.get("subtitle_file_id" if is_video else "lyrics_file_id")
    return cues, original_id


def build_media_dub(
    state,
    db,
    media,
    cues: List[dict],
    translated: List[str],
    lang_code: str,
    keep_background: bool = True,
    task_id: str = "",
) -> tuple:
    """给一个媒体生成目标语言配音，返回 (产出文件 id 列表, 疑似换人句子, 说话人)。"""
    from api.tts.course_dub import build_dub_audio, build_dubbed_media

    name = media.original_filename

    def _progress(text: str) -> None:
        state["message"] = f"{text}（{name}）"

    audio_file, suspects, speakers = build_dub_audio(
        db,
        media,
        cues,
        translated,
        lang_code,
        on_progress=_progress,
        check_cancelled=lambda: check_cancelled(state),
        # 逐句合成结果缓存起来：任务失败重试时只补没合成的句子
        cache_dir=media_cache_dir(task_id, media.id) if task_id else None,
    )
    if not audio_file:
        return [], [], []

    state["message"] = f"正在合成配音视频（保留背景音）…（{name}）"
    mixed = build_dubbed_media(
        db, media, audio_file, lang_code, keep_background=keep_background
    )
    # 混音版放前面：播放时优先用它（纯配音音轨也留着，方便单独取用）
    ids = [mixed.id] if mixed else []
    ids.append(audio_file.id)
    return ids, suspects, speakers


def reuse_finished_media(db, converted: dict, is_video: bool, outputs: dict) -> bool:
    """上次已经做完的媒体：产物还在就直接沿用，不再重跑识别/翻译/配音。"""
    key = "subtitle" if is_video else "lyrics"
    main_id = outputs.get(key)
    if not main_id or not db.get_file(main_id):
        return False
    converted[key].append(main_id)
    for fid in outputs.get("dub") or []:
        if db.get_file(fid):
            converted["dub"].append(fid)
    return True


def resume_translations(
    task_id: str, lesson_id: str, lang_code: str, bilingual: bool, media, cues: List[dict]
) -> List[str]:
    """落 cue 骨架并取回上次已译的句子；工程读写失败就当没有进度。"""
    blank = [""] * len(cues)
    if not task_id:
        return blank
    try:
        ensure_media(task_id, lesson_id, lang_code, bilingual, media, cues)
        return translated_so_far(task_id, media.id, cues, lang_code)
    except Exception:
        logger.exception("读取转换进度失败：%s", media.original_filename)
        return blank


__all__ = [
    "check_cancelled",
    "resolve_translate_model",
    "find_active_convert_task",
    "read_source_cues",
    "pick_source_file",
    "segments_to_cues",
    "recognize_media",
    "build_media_dub",
    "reuse_finished_media",
    "resume_translations",
]
