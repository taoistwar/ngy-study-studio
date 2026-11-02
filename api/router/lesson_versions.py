"""
课节语言版本：删除某个转换版本，以及「转换语言」的离线任务与接口。

课节 CRUD 在 ``courses.py``；这里只放与语言版本强相关的部分：
把课节媒体翻译成目标语言（可选配音）后写入对应语言版本。
"""

import json
import logging
from typing import List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.convert_files import write_converted_file
from api.convert_project import (
    ensure_media,
    media_cache_dir,
    media_entry,
    record_media,
    save_media_done,
    save_translations,
    translated_so_far,
)
from api.convert_translate import RateLimitBackoff, translate_cues, translation_usable
from api.db.file_manager import get_db
from api.languages import CONVERTIBLE_CODES, label as language_label, normalize_code
from api.llm import translate
from api.offline_task_manager import ChildState, TaskCancelled, enqueue_task
from api.utils.subtitle_parser import parse_lrc, parse_srt_cues

router = APIRouter(prefix="/api/courses", tags=["courses"])

logger = logging.getLogger(__name__)


def version_to_item(v) -> dict:
    """语言版本记录转接口返回结构（课节列表也复用）。"""
    return {
        "id": v.id,
        "lesson_id": v.lesson_id,
        "language": v.language,
        "subtitle_file_ids": v.subtitle_file_ids,
        "lyrics_file_ids": v.lyrics_file_ids,
        "dub_file_ids": v.dub_file_ids,
        "created_at": v.created_at,
    }


@router.delete("/lessons/{lesson_id}/versions/{language}")
async def delete_lesson_version(lesson_id: str, language: str):
    """删除课节的一个转换语言版本，连同该版本生成的字幕/歌词/配音文件与解读。

    原始版本（课节语言，缺省取课程默认语言）不允许删除：它对应课节自己的
    字幕/歌词，要清空请改课节内容或直接删课节。
    """
    db = get_db()
    lesson = db.get_course_lesson(lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="课节不存在")

    code = normalize_code(language) or ""
    course = db.get_course(lesson.course_id)
    original_language = normalize_code(lesson.language) or normalize_code(
        course.language if course else None
    )
    if original_language and code == original_language:
        raise HTTPException(status_code=400, detail="原始语言版本不能删除")

    active = _find_active_convert_task(db, lesson_id)
    if active and normalize_code((active.get("payload") or {}).get("target_language")) == code:
        raise HTTPException(
            status_code=409, detail="该语言版本正在转换中，请等任务结束后再删除"
        )

    version = db.delete_lesson_version(lesson_id, code)
    if not version:
        raise HTTPException(status_code=404, detail="语言版本不存在")

    # 只清理转换产物，用户自己上传到该版本的原文件不动
    deleted_files = 0
    for fid in [*version.subtitle_file_ids, *version.lyrics_file_ids, *version.dub_file_ids]:
        record = db.get_file(fid)
        if not record or not (record.metadata or {}).get("converted"):
            continue
        if db.delete_file(fid)[0]:
            deleted_files += 1

    deleted_items = db.delete_interpretation_items_by_language(lesson_id, code)
    logger.info(
        f"已删除课节语言版本：课节 {lesson_id} 语言 {code}，"
        f"清理文件 {deleted_files} 个、解读 {deleted_items} 条"
    )
    return {
        "ok": True,
        "language": code,
        "deleted_files": deleted_files,
        "deleted_interpretation_items": deleted_items,
    }


# ============== 课节转换：翻译成目标语言并生成字幕/歌词 ==============


class ConvertLessonRequest(BaseModel):
    target_language: str
    provider_id: Optional[str] = None
    model_id: Optional[str] = None
    bilingual: bool = True  # 生成「原文 + 译文」的双语文件
    dubbed: bool = False  # 同时生成目标语言配音：按说话人克隆原音色逐句合成
    keep_background: bool = True  # 配音时保留背景音乐/音效（demucs 分离人声后再混音）


def _check_cancelled(state) -> None:
    checker = getattr(state, "check_cancelled", None)
    if callable(checker):
        checker()


def _resolve_translate_model(db, provider_id: Optional[str], model_id: Optional[str]):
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


def _find_active_convert_task(db, lesson_id: str) -> Optional[dict]:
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


def _read_source_cues(db, file_id: str) -> List[dict]:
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


def _pick_source_file(db, file_ids: Optional[List[str]], media_id: str) -> Optional[str]:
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


def _segments_to_cues(segments: Optional[List[dict]]) -> List[dict]:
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


def _recognize_media(state, media, is_video: bool):
    """媒体没有原文字幕/歌词时先跑一次识别，返回 (cues, 新生成的原文文件 id)。"""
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
    cues = _segments_to_cues(result.get("segments"))
    original_id = result.get("subtitle_file_id" if is_video else "lyrics_file_id")
    return cues, original_id


def _build_media_dub(
    state,
    db,
    media,
    cues: List[dict],
    translated: List[str],
    lang_code: str,
    keep_background: bool = True,
    task_id: str = "",
) -> List[str]:
    """给一个媒体生成目标语言配音，返回产出文件 id（混音版在前）。"""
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
        check_cancelled=lambda: _check_cancelled(state),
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


def _reuse_finished_media(db, converted: dict, is_video: bool, outputs: dict) -> bool:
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


def _resume_translations(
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


def _run_convert_job(state: dict, payload: dict) -> None:
    """课节转换：复用原文字幕/歌词（或先识别）→ 翻译 → 写入目标语言版本。"""
    db = get_db()
    # 任务 id 用来定位转换工程（译文断点、逐句配音缓存都在 data/convert/<task_id>）
    task_id = getattr(state, "_task_id", "") or ""
    lesson_id = payload["lesson_id"]
    target_language = normalize_code(payload.get("target_language")) or ""
    if target_language not in CONVERTIBLE_CODES:
        state["status"] = "failed"
        state["error"] = f"不支持的目标语言: {target_language}"
        return
    lang_code = target_language
    bilingual = bool(payload.get("bilingual", True))
    # 配音要逐句克隆合成，比字幕慢一个量级，只有明确要求时才做
    dubbed = bool(payload.get("dubbed", False))
    # 保留原媒体的背景音乐/音效（人声分离后只替换人声）
    keep_background = bool(payload.get("keep_background", True))

    lesson = db.get_course_lesson(lesson_id)
    if not lesson:
        state["status"] = "failed"
        state["error"] = "课节不存在"
        return
    media_files = [f for f in (db.get_file(fid) for fid in (lesson.media_file_ids or [])) if f]
    if not media_files:
        state["status"] = "failed"
        state["error"] = "课节没有媒体文件，无法转换"
        return

    try:
        provider, model_id = _resolve_translate_model(
            db, payload.get("provider_id"), payload.get("model_id")
        )
    except HTTPException as e:
        state["status"] = "failed"
        state["error"] = str(e.detail)
        return

    state["status"] = "processing"
    state["total"] = len(media_files)
    # 识别产出的原文字幕/歌词要挂回课节的原文版本；转换产物只进目标语言版本
    original_generated: dict = {"subtitle": [], "lyrics": []}
    converted: dict = {"subtitle": [], "lyrics": [], "dub": []}
    # 配音时检测到的「疑似换人/两人重叠」句子，给人工复核用
    dub_suspects: List[str] = []
    errors: List[str] = []

    def _attach() -> None:
        """写入语言版本；中途失败也保留已完成的部分。"""
        if original_generated["subtitle"] or original_generated["lyrics"]:
            current = db.get_course_lesson(lesson_id)
            if current:
                subs = list(
                    dict.fromkeys(
                        [*(current.subtitle_file_ids or []), *original_generated["subtitle"]]
                    )
                )
                lyrs = list(
                    dict.fromkeys([*(current.lyrics_file_ids or []), *original_generated["lyrics"]])
                )
                db.update_course_lesson(
                    lesson_id, subtitle_file_ids=subs, lyrics_file_ids=lyrs
                )
        version = None
        if converted["subtitle"] or converted["lyrics"] or converted["dub"]:
            # 同语言再转换就覆盖那一行，不重复堆积文件
            version = db.upsert_lesson_version(
                lesson_id,
                target_language,
                subtitle_file_ids=converted["subtitle"],
                lyrics_file_ids=converted["lyrics"],
                dub_file_ids=converted["dub"],
                replace=True,
            )
        state["result"] = {
            "subtitle_file_ids": converted["subtitle"],
            "lyrics_file_ids": converted["lyrics"],
            "dub_file_ids": converted["dub"],
            "dub_suspects": dub_suspects,
            "original_subtitle_file_ids": original_generated["subtitle"],
            "original_lyrics_file_ids": original_generated["lyrics"],
            "version": version_to_item(version) if version else None,
            "errors": errors,
        }

    def _on_limit_wait(attempt: int, maximum: int, seconds: float) -> None:
        state["message"] = (
            f"大模型限流，休眠 {int(seconds)} 秒后自动重试（第 {attempt}/{maximum} 次）…"
        )

    # 限流退避按任务计数：整条任务最多歇 3 次，每次 1 分钟，用完才失败
    limit_backoff = RateLimitBackoff(
        on_wait=_on_limit_wait,
        check_cancelled=lambda: _check_cancelled(state),
    )

    try:
        for idx, media in enumerate(media_files):
            _check_cancelled(state)
            is_video = media.file_type == "video"
            label = f"第 {idx + 1}/{len(media_files)} 个媒体"
            state["done"] = idx
            state["progress"] = round(idx / len(media_files) * 100, 1)
            try:
                # 上次已经整体做完的媒体（重试场景）直接沿用产物，跳过识别/翻译/配音
                previous = media_entry(task_id, media.id) if task_id else None
                if (
                    previous
                    and previous.get("done")
                    and _reuse_finished_media(db, converted, is_video, previous.get("outputs") or {})
                ):
                    state["message"] = f"沿用上次已完成的{label}…（{media.original_filename}）"
                    continue

                # 课节已有原文字幕/歌词时直接翻译，省掉一次分钟级的识别
                original_ids = (
                    lesson.subtitle_file_ids if is_video else lesson.lyrics_file_ids
                )
                source_id = _pick_source_file(db, original_ids, media.id)
                cues = _read_source_cues(db, source_id) if source_id else []
                if not cues:
                    state.set_stage("recognize", "语音识别")
                    state["message"] = f"正在识别{label}…（{media.original_filename}）"
                    cues, original_id = _recognize_media(state, media, is_video)
                    _check_cancelled(state)
                    if original_id:
                        original_generated["subtitle" if is_video else "lyrics"].append(original_id)
                if not cues:
                    errors.append(f"{media.original_filename}: 没有可翻译的字幕/歌词内容")
                    continue

                state.set_stage("translate", "字幕翻译")
                state["message"] = f"开始翻译{label}…（{media.original_filename}）"
                name = media.original_filename
                batch_size = translate.TRANSLATE_BATCH_SIZE
                total_batches = max((len(cues) + batch_size - 1) // batch_size, 1)
                # 断点续跑：上次译到哪就从哪里接着翻
                initial = _resume_translations(
                    task_id, lesson_id, lang_code, bilingual, media, cues
                )
                done_before = sum(1 for text in initial if text.strip())
                if done_before:
                    state["message"] = (
                        f"接着翻译{label}…（已译 {done_before}/{len(cues)} 句，"
                        f"{media.original_filename}）"
                    )

                def _on_batch(
                    start: int,
                    texts: List[str],
                    total: int,
                    _label=label,
                    _name=name,
                    _media=media,
                ) -> None:
                    # 按分片报进度：每批（默认 12 句）一条记录，便于回看翻译过程
                    batch_no = min(start // batch_size + 1, total_batches)
                    state["message"] = (
                        f"字幕翻译 分片 {batch_no}/{total_batches}"
                        f"（第 {start + 1}-{min(start + len(texts), total)}/{total} 句）"
                        f"…（{_label}｜{_name}）"
                    )
                    if not task_id:
                        return
                    try:
                        save_translations(task_id, _media.id, start, texts)
                    except Exception:
                        logger.exception("保存翻译进度失败：%s", _name)

                translated = translate_cues(
                    provider,
                    model_id,
                    lang_code,
                    cues,
                    _on_batch,
                    check_cancelled=lambda: _check_cancelled(state),
                    initial=initial,
                    limit_backoff=limit_backoff,
                )
                if not translation_usable(translated):
                    empty = sum(1 for t in translated if not t.strip())
                    raise RuntimeError(
                        f"翻译结果异常：{empty}/{len(translated)} 句为空，未写入该语言版本"
                    )
                record = write_converted_file(
                    db, media, cues, translated, lang_code, bilingual
                )
                converted["subtitle" if is_video else "lyrics"].append(record.id)
                # 逐句工程落盘：详情页可编辑译文、重新导出。
                # 这是辅助记录，写失败不能影响转换本身。
                try:
                    record_media(
                        task_id,
                        lesson_id,
                        lang_code,
                        bilingual,
                        media,
                        cues,
                        translated,
                    )
                except Exception:
                    logger.exception("写入转换工程失败：%s", media.original_filename)

                dub_outputs: List[str] = []
                if dubbed:
                    state.set_stage("dub", "语音生成")
                    state["message"] = (
                        f"开始生成配音{label}…（{media.original_filename}）"
                    )
                    dub_ids, dub_findings, dub_speakers = _build_media_dub(
                        state,
                        db,
                        media,
                        cues,
                        translated,
                        lang_code,
                        keep_background=keep_background,
                        task_id=task_id,
                    )
                    converted["dub"].extend(dub_ids)
                    dub_outputs = list(dub_ids)
                    dub_suspects.extend(dub_findings)
                    # 配音后补上每句的说话人，详情页可据此改判
                    try:
                        record_media(
                            task_id,
                            lesson_id,
                            lang_code,
                            bilingual,
                            media,
                            cues,
                            translated,
                            speakers=dub_speakers,
                        )
                    except Exception:
                        logger.exception("更新转换工程说话人失败：%s", media.original_filename)

                # 这个媒体彻底做完了：记下产物，重试时整段跳过
                if task_id:
                    try:
                        save_media_done(
                            task_id,
                            media.id,
                            {
                                "subtitle" if is_video else "lyrics": record.id,
                                "dub": dub_outputs,
                            },
                        )
                    except Exception:
                        logger.exception("记录媒体完成状态失败：%s", media.original_filename)
            except TaskCancelled:
                raise
            except Exception as e:
                logger.exception(f"课节转换失败：媒体 {media.id}")
                errors.append(f"{media.original_filename}: {str(e) or e.__class__.__name__}")
    except TaskCancelled:
        raise
    finally:
        _attach()

    state["done"] = len(media_files)
    state["progress"] = 100.0
    if converted["subtitle"] or converted["lyrics"] or converted["dub"]:
        parts = []
        if converted["subtitle"]:
            parts.append(f"{len(converted['subtitle'])} 条字幕")
        if converted["lyrics"]:
            parts.append(f"{len(converted['lyrics'])} 条歌词")
        if converted["dub"]:
            parts.append(f"{len(converted['dub'])} 个配音")
        state["status"] = "completed"
        state["message"] = f"已生成 {language_label(target_language)} 版本的 {'、'.join(parts)}"
        if errors:
            state["message"] += f"（{len(errors)} 个失败）"
    else:
        state["status"] = "failed"
        state["error"] = "；".join(errors) or "未能生成目标语言字幕/歌词"
        state["message"] = "转换失败"


@router.post("/lessons/{lesson_id}/convert")
async def convert_lesson(lesson_id: str, req: ConvertLessonRequest):
    """把课节媒体翻译成目标语言，生成字幕(.srt)或歌词(.lrc)并写入语言版本。

    识别与翻译都是分钟级，接口只登记离线任务并立即返回 task_id，
    进度用 GET /api/offline-tasks/{task_id} 轮询。同一课节同时只允许一个转换任务：
    同语言重复提交会直接返回排队中的 task_id，换语言则 409。
    """
    db = get_db()
    lesson = db.get_course_lesson(lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="课节不存在")
    # 兼容旧的「语言名」请求（Chinese），统一成语言代码
    target_language = normalize_code(req.target_language) or ""
    if target_language not in CONVERTIBLE_CODES:
        raise HTTPException(status_code=400, detail=f"不支持的目标语言: {req.target_language}")
    if not (lesson.media_file_ids or []):
        raise HTTPException(status_code=400, detail="课节没有媒体文件，无法转换")

    source_language = normalize_code(lesson.language)
    if not source_language:
        course = db.get_course(lesson.course_id)
        source_language = normalize_code(course.language) if course else None
    if source_language and source_language == target_language:
        raise HTTPException(
            status_code=400, detail="目标语言与课节原始语言相同，请选择其他语言"
        )

    # 同一课节同时只跑一个转换任务：识别与写版本都按整节课做，并发会互相覆盖
    active = _find_active_convert_task(db, lesson_id)
    if active:
        if normalize_code((active.get("payload") or {}).get("target_language")) == target_language:
            # 同语言重复提交就直接复用排队中的任务，前端继续轮询同一个 task_id
            return {
                "task_id": active["id"],
                "status": active["status"],
                "lesson_id": lesson_id,
                "reused": True,
            }
        raise HTTPException(
            status_code=409,
            detail="该课节已有转换任务在进行中，请等它完成后再转换其他语言",
        )

    # 入队前先确认大模型可用，避免任务排到后台才失败
    provider, model_id = _resolve_translate_model(db, req.provider_id, req.model_id)

    task = enqueue_task(
        "lesson_convert",
        f"课节转换 · {lesson.name} → {language_label(target_language)}",
        payload={
            "lesson_id": lesson_id,
            "target_language": target_language,
            "provider_id": provider.id,
            "model_id": model_id,
            "bilingual": req.bilingual,
            "dubbed": req.dubbed,
            "keep_background": req.keep_background,
        },
    )
    return {"task_id": task["id"], "status": "pending", "lesson_id": lesson_id}
