"""课节转换的离线任务主体：复用/识别原文字幕 → 翻译 → 写目标语言版本（可含配音）。"""

import logging
from typing import List

from fastapi import HTTPException

from api.convert_files import write_converted_file
from api.convert_project import (
    inherit_from_previous,
    media_entry,
    record_media,
    save_media_done,
    save_translations,
)
from api.convert_translate import RateLimitBackoff, translate_cues, translation_usable
from api.db.file_manager import get_db
from api.languages import CONVERTIBLE_CODES, label as language_label, normalize_code
from api.offline_task_manager import TaskCancelled

from .convert_common import (
    build_media_dub,
    check_cancelled,
    pick_source_file,
    read_source_cues,
    recognize_media,
    resolve_translate_model,
    resume_translations,
    reuse_finished_media,
)
from .records import version_to_item

logger = logging.getLogger(__name__)


def should_attach_version(errors: List[str], converted: dict) -> bool:
    """只有所有媒体都成功且确实有产物时，才覆盖式写入语言版本。

    版本写入用的是 ``replace=True``，部分失败时的产物集合是残缺的，
    写进去会冲掉同语言原本完整的版本，而任务还会显示成功。
    """
    if errors:
        return False
    return any(converted.get(key) for key in ("subtitle", "lyrics", "dub"))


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
        provider, model_id = resolve_translate_model(
            db, payload.get("provider_id"), payload.get("model_id")
        )
    except HTTPException as e:
        state["status"] = "failed"
        state["error"] = str(e.detail)
        return

    state["status"] = "processing"
    state["total"] = len(media_files)
    # 重复提交会换新 task_id：继承同课节同语言上次的工程，续上已译句子与已完成媒体
    if task_id:
        try:
            if inherit_from_previous(task_id, lesson_id, lang_code):
                state["message"] = "已沿用上次转换的进度"
        except Exception:
            logger.exception("继承上次转换工程失败")
    # 识别产出的原文字幕/歌词要挂回课节的原文版本；转换产物只进目标语言版本
    original_generated: dict = {"subtitle": [], "lyrics": []}
    converted: dict = {"subtitle": [], "lyrics": [], "dub": []}
    # 配音时检测到的「疑似换人/两人重叠」句子，给人工复核用
    dub_suspects: List[str] = []
    errors: List[str] = []

    def _attach() -> None:
        """写入语言版本；部分媒体失败时保留已完成产物，但不覆盖语言版本。

        重试会沿用已完成媒体的产物，补齐全后一次性写入完整版本。
        """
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
        if should_attach_version(errors, converted):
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
            "version_incomplete": bool(errors),
            "errors": errors,
        }

    def _on_limit_wait(attempt: int, maximum: int, seconds: float) -> None:
        state["message"] = (
            f"大模型限流，休眠 {int(seconds)} 秒后自动重试（第 {attempt}/{maximum} 次）…"
        )

    # 限流退避按任务计数：整条任务最多歇 3 次，每次 1 分钟，用完才失败
    limit_backoff = RateLimitBackoff(
        on_wait=_on_limit_wait,
        check_cancelled=lambda: check_cancelled(state),
    )

    try:
        for idx, media in enumerate(media_files):
            check_cancelled(state)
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
                    and reuse_finished_media(db, converted, is_video, previous.get("outputs") or {})
                ):
                    state["message"] = f"沿用上次已完成的{label}…（{media.original_filename}）"
                    continue

                # 课节已有原文字幕/歌词时直接翻译，省掉一次分钟级的识别
                original_ids = (
                    lesson.subtitle_file_ids if is_video else lesson.lyrics_file_ids
                )
                source_id = pick_source_file(db, original_ids, media.id)
                cues = read_source_cues(db, source_id) if source_id else []
                if not cues:
                    state.set_stage("recognize", "语音识别")
                    state["message"] = f"正在识别{label}…（{media.original_filename}）"
                    cues, original_id = recognize_media(state, media, is_video)
                    check_cancelled(state)
                    if original_id:
                        original_generated["subtitle" if is_video else "lyrics"].append(original_id)
                if not cues:
                    errors.append(f"{media.original_filename}: 没有可翻译的字幕/歌词内容")
                    continue

                state.set_stage("translate", "字幕翻译")
                state["message"] = f"开始翻译{label}…（{media.original_filename}）"
                name = media.original_filename
                # 断点续跑：上次译到哪就从哪里接着翻
                initial = resume_translations(
                    task_id, lesson_id, lang_code, bilingual, media, cues
                )
                done_before = sum(1 for text in initial if text.strip())
                if done_before:
                    state["message"] = (
                        f"接着翻译{label}…（已译 {done_before}/{len(cues)} 句，"
                        f"{media.original_filename}）"
                    )

                def _on_batch(
                    batch_no: int,
                    start: int,
                    texts: List[str],
                    total: int,
                    total_batches: int,
                    _label=label,
                    _name=name,
                    _media=media,
                ) -> None:
                    # 按分片报进度：一批字幕（几十句）一次请求，一条记录便于回看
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
                    check_cancelled=lambda: check_cancelled(state),
                    initial=initial,
                    limit_backoff=limit_backoff,
                )
                if not translation_usable(translated, [c.get("text") or "" for c in cues]):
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
                    dub_ids, dub_findings, dub_speakers = build_media_dub(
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
    if errors:
        # 部分失败也算失败：产物已落盘并可续跑，但不能让用户以为版本已经完整
        state["status"] = "failed"
        state["error"] = "；".join(errors)
        state["message"] = (
            f"{len(errors)} 个媒体转换失败，已完成部分已保存但未写入语言版本，请重试补齐"
        )
    elif converted["subtitle"] or converted["lyrics"] or converted["dub"]:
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
