"""音色管理的回归测试：删除约束、预览参数一致性、批量预览队列优先级。

过去删除音色只查「已生成音频」，不查合成记录与排队任务，删完会让任务批量失败；
预览硬编码中文、批量预览又不降优先级，会让英文试听与正式结果不一致并堵住队列。
"""

import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from api.db.file_manager.manager import DatabaseManager
from api.router.tts import preview as preview_router
from api.router.tts import voices as voice_router


def _real_db(tmp_path):
    db = DatabaseManager(db_path=tmp_path / "voice.db")
    db.add_tts_voice_design(voice_id="design1", name="设计音色", instruct="温柔女声")
    return db


class _FakeDB:
    """只实现被测函数用到的方法，避免测试写真实音频文件。"""

    def __init__(self, **overrides):
        self.removed_files = []
        self.__dict__.update(overrides)

    def get_tts_voice(self, _voice_id):
        return SimpleNamespace(
            id="design1", name="设计音色", type="designed",
            ref_audio_file_id=None, ref_text=None, instruct="温柔女声",
            created_at="2026-01-01",
        )

    def count_files_by_tts_voice_id(self, _voice_id):
        return 0

    def count_synthesis_records_by_voice_id(self, _voice_id):
        return 0

    def list_offline_tasks(self, statuses=None):
        return []

    def list_preview_files_by_voice(self, _voice_id):
        return [("text1", "file1")]

    def list_all_preview_status(self):
        return [("other-voice", "text1", "file2")]

    def delete_auditions_by_voice(self, _voice_id, keep_file_id=None):
        return 0

    def delete_tts_voice(self, _voice_id):
        return True

    def delete_file(self, file_id, delete_children=True):
        self.removed_files.append(file_id)
        return (1, 0, 0)


class TestDeleteVoice:
    def test_rejects_when_synthesis_record_exists(self, tmp_path, monkeypatch):
        db = _real_db(tmp_path)
        db.add_tts_synthesis_record(text="一句话", segments=[], voice_id="design1")
        monkeypatch.setattr(voice_router, "get_db", lambda: db)
        with pytest.raises(HTTPException) as exc:
            asyncio.run(voice_router.delete_voice("design1"))
        assert "合成/配音记录" in exc.value.detail

    def test_rejects_when_task_is_pending(self, tmp_path, monkeypatch):
        db = _real_db(tmp_path)
        db.add_offline_task(
            "tts_synthesis_segment", "合成片段", payload={"voice_id": "design1"}
        )
        monkeypatch.setattr(voice_router, "get_db", lambda: db)
        with pytest.raises(HTTPException) as exc:
            asyncio.run(voice_router.delete_voice("design1"))
        assert "排队中的任务" in exc.value.detail

    def test_rejects_when_batch_preview_task_references_voice(self, tmp_path, monkeypatch):
        db = _real_db(tmp_path)
        db.add_offline_task(
            "tts_preview", "批量预览", payload={"voice_ids": ["design1", "Vivian"]}
        )
        monkeypatch.setattr(voice_router, "get_db", lambda: db)
        with pytest.raises(HTTPException) as exc:
            asyncio.run(voice_router.delete_voice("design1"))
        assert "排队中的任务" in exc.value.detail

    def test_deletes_and_removes_orphan_preview_files(self, monkeypatch):
        fake = _FakeDB()
        monkeypatch.setattr(voice_router, "get_db", lambda: fake)
        result = asyncio.run(voice_router.delete_voice("design1"))
        assert result == {"ok": True, "removed_previews": 1}
        assert fake.removed_files == ["file1"]

    def test_keeps_preview_file_still_used_by_another_voice(self, monkeypatch):
        fake = _FakeDB()
        fake.list_all_preview_status = lambda: [("other-voice", "text1", "file1")]
        monkeypatch.setattr(voice_router, "get_db", lambda: fake)
        result = asyncio.run(voice_router.delete_voice("design1"))
        assert result["removed_previews"] == 0
        assert fake.removed_files == []


class TestVoicePayload:
    def test_marks_cloned_voice_with_deleted_reference_audio(self):
        fake = _FakeDB()
        fake.get_file = lambda _file_id: None
        voice = SimpleNamespace(
            id="clone1", name="克隆音色", type="cloned",
            ref_audio_file_id="gone", ref_text="文本", instruct=None,
            created_at="2026-01-01",
        )
        assert voice_router._voice_payload(voice, fake)["ref_audio_missing"] is True

    def test_builtin_voice_is_always_available(self):
        fake = _FakeDB()
        voice = SimpleNamespace(
            id="Vivian", name="薇薇安", type="builtin",
            ref_audio_file_id=None, ref_text=None, instruct=None,
            created_at="2026-01-01",
        )
        assert voice_router._voice_payload(voice, fake)["ref_audio_missing"] is False


class _PreviewFakeDB(_FakeDB):
    def __init__(self):
        super().__init__()
        self.saved_metadata = None
        self.calls = []

    def get_tts_voice(self, _voice_id):
        return SimpleNamespace(id="design1", name="设计音色", type="designed")

    def get_preview_text(self, _text_id):
        return SimpleNamespace(id="text1", text="Hello world")

    def get_preview_file_id(self, _voice_id, _text_id):
        return None

    def add_file(self, **kwargs):
        self.saved_metadata = kwargs.get("metadata")
        return SimpleNamespace(id="preview-file")

    def set_preview_file(self, _voice_id, _text_id, _file_id):
        return None


class TestPreviewJob:
    def test_uses_requested_language_and_speed(self, monkeypatch):
        fake = _PreviewFakeDB()

        def fake_generate(db, voice, text, language, speed):
            fake.calls.append((language, speed))
            return b"RIFFfake", 24000

        monkeypatch.setattr(preview_router, "get_db", lambda: fake)
        monkeypatch.setattr(preview_router, "_generate_one_segment", fake_generate)
        state = {}
        preview_router._run_preview_job(
            state, "one", ["design1"], ["text1"], 1.25, "English"
        )
        assert fake.calls == [("English", 1.25)]
        assert state["status"] == "completed"
        assert fake.saved_metadata["tts_language"] == "English"
        assert fake.saved_metadata["tts_speed"] == 1.25


class _GenerateFakeDB(_FakeDB):
    def list_tts_voices(self):
        return [SimpleNamespace(id="Vivian", name="薇薇安", type="builtin")]

    def list_preview_texts(self):
        return [
            SimpleNamespace(id="text1", text="你好"),
            SimpleNamespace(id="text2", text="世界"),
        ]

    def get_preview_text(self, text_id):
        return next(
            (p for p in self.list_preview_texts() if p.id == text_id), None
        )


class TestPreviewEnqueue:
    def test_batch_preview_is_low_priority(self, monkeypatch):
        captured = {}

        def fake_enqueue(task_type, title, payload, priority=0):
            captured.update(payload=payload, priority=priority)
            return {"id": "task1"}

        monkeypatch.setattr(preview_router, "get_db", _GenerateFakeDB)
        monkeypatch.setattr(preview_router, "enqueue_task", fake_enqueue)
        asyncio.run(
            preview_router.preview_generate(
                preview_router.PreviewGenerateRequest(mode="all")
            )
        )
        assert captured["priority"] == preview_router.BATCH_PREVIEW_PRIORITY
        assert captured["payload"]["language"] == "Chinese"

    def test_single_voice_preview_keeps_normal_priority(self, monkeypatch):
        captured = {}

        def fake_enqueue(task_type, title, payload, priority=0):
            captured.update(payload=payload, priority=priority)
            return {"id": "task1"}

        monkeypatch.setattr(preview_router, "get_db", _GenerateFakeDB)
        monkeypatch.setattr(preview_router, "enqueue_task", fake_enqueue)
        asyncio.run(
            preview_router.preview_generate(
                preview_router.PreviewGenerateRequest(
                    mode="voice", voice_id="Vivian", language="en"
                )
            )
        )
        assert captured["priority"] == 0
        assert captured["payload"]["language"] == "English"


class TestTextsMode:
    def test_one_task_for_selected_texts_in_given_order(self, monkeypatch):
        captured = {}

        def fake_enqueue(task_type, title, payload, priority=0):
            captured.update(payload=payload, priority=priority)
            return {"id": "task1"}

        monkeypatch.setattr(preview_router, "get_db", _GenerateFakeDB)
        monkeypatch.setattr(preview_router, "enqueue_task", fake_enqueue)
        res = asyncio.run(
            preview_router.preview_generate(
                preview_router.PreviewGenerateRequest(
                    mode="texts",
                    voice_id="Vivian",
                    preview_text_ids=["text2", "text1"],
                )
            )
        )
        assert res["total"] == 2
        assert captured["payload"]["preview_text_ids"] == ["text2", "text1"]

    def test_missing_selected_text_is_rejected(self, monkeypatch):
        monkeypatch.setattr(preview_router, "get_db", _GenerateFakeDB)
        with pytest.raises(HTTPException) as exc:
            asyncio.run(
                preview_router.preview_generate(
                    preview_router.PreviewGenerateRequest(
                        mode="texts",
                        voice_id="Vivian",
                        preview_text_ids=["not-exist"],
                    )
                )
            )
        assert exc.value.status_code == 404

    def test_empty_selection_is_rejected(self, monkeypatch):
        monkeypatch.setattr(preview_router, "get_db", _GenerateFakeDB)
        with pytest.raises(HTTPException) as exc:
            asyncio.run(
                preview_router.preview_generate(
                    preview_router.PreviewGenerateRequest(
                        mode="texts", voice_id="Vivian", preview_text_ids=[]
                    )
                )
            )
        assert exc.value.status_code == 400

    def test_texts_mode_regenerates_existing_preview(self, monkeypatch):
        fake = _PreviewFakeDB()
        fake.get_preview_file_id = lambda _v, _t: "already-exists"
        fake.calls = []

        def fake_generate(db, voice, text, language, speed):
            fake.calls.append((language, speed))
            return b"RIFFfake", 24000

        monkeypatch.setattr(preview_router, "get_db", lambda: fake)
        monkeypatch.setattr(preview_router, "_generate_one_segment", fake_generate)
        state = {}
        preview_router._run_preview_job(state, "texts", ["design1"], ["text1"])
        assert fake.calls == [("Chinese", 1.0)]
        assert state["generated"] == 1
