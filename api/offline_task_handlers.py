"""Execution handlers for offline task types."""

import logging
from typing import Callable, Dict

from api.db.file_manager import get_db
from api.languages import to_tts_name
from api.offline_task_manager import ChildState, TaskCancelled
from api.telemetry import get_tracer, record_exception

logger = logging.getLogger(__name__)


def _check_cancelled(state) -> None:
    checker = getattr(state, "check_cancelled", None)
    if callable(checker):
        checker()


def _handle_asr_offline(state: dict, payload: dict) -> None:
    from api.router.asr import RecognizeRequest, _run_offline_job

    request = RecognizeRequest(
        model_name=payload.get("model_name") or "Qwen3-ASR-1.7B",
        max_split_duration=payload.get("max_split_duration"),
        generate_lyrics=bool(payload.get("generate_lyrics")),
        generate_subtitle=bool(payload.get("generate_subtitle")),
        generate_text=bool(payload.get("generate_text")),
    )
    _run_offline_job(
        state,
        payload["file_id"],
        request,
        bool(payload.get("expect_video")),
    )


def _handle_asr_realtime(state: dict, payload: dict) -> None:
    from api.router.asr import run_realtime_recognition

    run_realtime_recognition(
        state,
        payload["file_id"],
        payload.get("model_name") or "Qwen3-ASR-1.7B",
    )


def _handle_tts_generate(state: dict, payload: dict) -> None:
    from api.router.tts import _run_generate_job

    _run_generate_job(
        state,
        payload["text"],
        payload["voice_id"],
        to_tts_name(payload.get("language")),
        float(payload.get("speed") or 1.0),
        payload.get("folder_id"),
        payload.get("parent_id"),
        payload.get("segment_index"),
    )


def _handle_tts_synthesis_segment(state: dict, payload: dict) -> None:
    """合成离线合成记录中的一个片段，并把进度写回记录。"""
    from api.router.tts import _run_synthesis_segment_job

    _run_synthesis_segment_job(state, payload)


def _handle_tts_preview(state: dict, payload: dict) -> None:
    from api.router.tts import _run_preview_job

    _run_preview_job(
        state,
        payload.get("mode") or "all",
        payload.get("voice_ids") or [],
        payload.get("preview_text_ids") or [],
        float(payload.get("speed") or 1.0),
        payload.get("language") or "Chinese",
    )


def _handle_tts_audition(state: dict, payload: dict) -> None:
    from api.router.tts.preview import _run_audition_job

    _run_audition_job(
        state,
        payload.get("voice_id"),
        payload.get("preview_text_id"),
        payload.get("language") or "Chinese",
        int(payload.get("n") or 3),
        int(payload.get("base_seed") or 0),
    )


def _handle_lesson_subtitle(state: dict, payload: dict) -> None:
    """Generate .srt for each video of a lesson and attach it to the lesson."""
    from api.router.asr import RecognizeRequest, _run_offline_job

    db = get_db()
    lesson_id = payload["lesson_id"]
    video_ids = payload.get("video_file_ids") or []
    state["total"] = len(video_ids)
    generated: list[str] = []
    errors: list[str] = []

    def _attach_generated() -> None:
        if not generated:
            return
        lesson = db.get_course_lesson(lesson_id)
        if lesson:
            merged = list(dict.fromkeys([*(lesson.subtitle_file_ids or []), *generated]))
            db.update_course_lesson(lesson_id, subtitle_file_ids=merged)
        state["subtitle_file_ids"] = generated
        state["errors"] = errors
        state["result"] = {"subtitle_file_ids": generated, "errors": errors}

    try:
        for idx, file_id in enumerate(video_ids):
            _check_cancelled(state)
            state["done"] = idx
            state["progress"] = round(idx / max(len(video_ids), 1) * 100, 1)
            file = db.get_file(file_id)
            name = file.original_filename if file else file_id
            state["message"] = f"正在为第 {idx + 1}/{len(video_ids)} 个视频生成字幕…（{name}）"

            local = ChildState(state, message_prefix=f"{name}：")
            _run_offline_job(
                local,
                file_id,
                RecognizeRequest(generate_subtitle=True),
                True,
            )
            subtitle_id = (local.get("result") or {}).get("subtitle_file_id")
            if local.get("status") == "completed" and subtitle_id:
                generated.append(subtitle_id)
            else:
                errors.append(f"{name}: {local.get('error') or '未生成字幕'}")
    finally:
        _attach_generated()

    state["done"] = len(video_ids)
    state["progress"] = 100.0

    if generated:
        state["status"] = "completed"
        if errors:
            state["message"] = f"已生成 {len(generated)} 个字幕，{len(errors)} 个视频失败"
        else:
            state["message"] = f"已生成 {len(generated)} 个字幕并关联到课节"
    else:
        state["subtitle_file_ids"] = generated
        state["errors"] = errors
        state["status"] = "failed"
        state["error"] = "；".join(errors) or "未能生成字幕"
        state["message"] = "字幕生成失败"


def _handle_lesson_convert(state: dict, payload: dict) -> None:
    """Translate a lesson's media into the target language and write the language version."""
    from api.router.lesson_versions import _run_convert_job

    with get_tracer(__name__).start_as_current_span("lesson.convert") as span:
        span.set_attribute("lesson.id", payload.get("lesson_id") or "")
        span.set_attribute("lesson.target_language", payload.get("target_language") or "")
        try:
            _run_convert_job(state, payload)
        except Exception as e:
            record_exception(e)
            raise
        finally:
            result = state.get("result") or {}
            span.set_attribute(
                "lesson.generated_file_count",
                len(result.get("subtitle_file_ids") or []) + len(result.get("lyrics_file_ids") or []),
            )
            span.set_attribute("lesson.error_count", len(result.get("errors") or []))


def _handle_file_translate(state: dict, payload: dict) -> None:
    """翻译某个字幕/歌词文件，按原时间轴写出目标语言文件。"""
    from api.router.files.translate_job import run_file_translate_job

    with get_tracer(__name__).start_as_current_span("file.translate") as span:
        span.set_attribute("file.id", payload.get("file_id") or "")
        try:
            run_file_translate_job(state, payload)
        except TaskCancelled:
            raise  # 取消是正常结束，不当异常记进 trace
        except Exception as exc:
            record_exception(exc)
            raise
        finally:
            result = state.get("result") or {}
            span.set_attribute("file.generated_file_count", len(result.get("files") or []))


def _handle_media_merge(state: dict, payload: dict) -> None:
    """把多个音视频文件合并成一个文件。"""
    from api.router.merge_job import run_media_merge_job

    with get_tracer(__name__).start_as_current_span("media.merge") as span:
        span.set_attribute("media.input_count", len(payload.get("file_ids") or []))
        try:
            run_media_merge_job(state, payload)
        except TaskCancelled:
            raise
        except Exception as exc:
            record_exception(exc)
            raise
        finally:
            result = state.get("result") or {}
            span.set_attribute("media.output_file_id", result.get("output_file_id") or "")


def _handle_media_replace_audio(state: dict, payload: dict) -> None:
    """把视频文件的音轨替换成指定音频。"""
    from api.router.merge_job import run_replace_audio_job

    with get_tracer(__name__).start_as_current_span("media.replace_audio") as span:
        span.set_attribute("media.video_file_id", payload.get("video_file_id") or "")
        try:
            run_replace_audio_job(state, payload)
        except TaskCancelled:
            raise
        except Exception as exc:
            record_exception(exc)
            raise
        finally:
            result = state.get("result") or {}
            span.set_attribute("media.output_file_id", result.get("new_file_id") or "")


def _handle_interpret(state: dict, payload: dict) -> None:
    from api.interpretation import run_interpret_job

    run_interpret_job(
        state,
        payload["lesson_id"],
        payload["provider_id"],
        payload["model_id"],
        int(payload["sentence_index"]),
        payload.get("language"),
        payload.get("user_id"),
    )


def _handle_interpret_qa(state: dict, payload: dict) -> None:
    from api.interpretation import run_interpret_qa_job

    run_interpret_qa_job(
        state,
        payload["lesson_id"],
        payload["provider_id"],
        payload["model_id"],
        payload["question"],
        payload.get("sentence_index"),
        payload.get("language"),
        payload.get("answer_language"),
        payload.get("user_id"),
    )


HANDLERS: Dict[str, Callable[[dict, dict], None]] = {
    "asr_offline": _handle_asr_offline,
    "asr_realtime": _handle_asr_realtime,
    "tts_generate": _handle_tts_generate,
    "tts_synthesis_segment": _handle_tts_synthesis_segment,
    "tts_preview": _handle_tts_preview,
    "tts_audition": _handle_tts_audition,
    "lesson_subtitle": _handle_lesson_subtitle,
    "lesson_convert": _handle_lesson_convert,
    "file_translate": _handle_file_translate,
    "media_merge": _handle_media_merge,
    "media_replace_audio": _handle_media_replace_audio,
    "interpret": _handle_interpret,
    "interpret_qa": _handle_interpret_qa,
}
