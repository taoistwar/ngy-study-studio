"""文件处理与合并接口的失败响应：不能再用 HTTP 200 的 success=false 假装成功。

前端拿到 200 会弹绿色「成功」提示并关闭弹窗，所以失败必须抛 HTTPException，
由全局处理器统一成 {"detail": 中文原因}。
"""

import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

import api.router.files.media as media
import api.router.merge as merge
from api.router.files.models import ConvertRequest, SplitRequest, TrimRequest


class _FakeDB:
    def __init__(self, file, path):
        self.file = file
        self.path = path
        self.added = []

    def get_file(self, _file_id):
        return self.file

    def get_child_files(self, _file_id):
        return []

    def delete_child_files(self, _file_id):
        return 0, 0

    def get_full_file_path(self, _path):
        return self.path

    def add_file(self, **kwargs):
        self.added.append(kwargs)
        return SimpleNamespace(id="new1")


@pytest.fixture
def fake_db(monkeypatch, tmp_path):
    path = tmp_path / "a.mp3"
    path.write_bytes(b"fake")
    file = SimpleNamespace(
        file_type="audio",
        duration=None,
        file_path="a.mp3",
        original_filename="a.mp3",
    )
    db = _FakeDB(file, path)
    monkeypatch.setattr(media, "get_db", lambda: db)
    return db


class TestSplitFailures:
    def test_short_file_is_rejected_with_400(self, monkeypatch, fake_db):
        fake_db.file.duration = 10.0
        with pytest.raises(HTTPException) as exc:
            asyncio.run(media.split_file("f1", SplitRequest(max_duration=300.0)))
        assert exc.value.status_code == 400
        assert "无需拆分" in exc.value.detail

    def test_no_output_file_is_500(self, monkeypatch, fake_db):
        monkeypatch.setattr(media, "split_audio_by_silence", lambda *a, **k: [])
        with pytest.raises(HTTPException) as exc:
            asyncio.run(media.split_file("f1", SplitRequest(max_duration=30.0)))
        assert exc.value.status_code == 500
        assert "未生成任何文件" in exc.value.detail

    def test_exception_is_not_swallowed(self, monkeypatch, fake_db):
        def boom(*_a, **_k):
            raise RuntimeError("ffmpeg 挂了")

        monkeypatch.setattr(media, "split_audio_by_silence", boom)
        with pytest.raises(HTTPException) as exc:
            asyncio.run(media.split_file("f1", SplitRequest(max_duration=30.0)))
        assert exc.value.status_code == 500
        assert "ffmpeg 挂了" in exc.value.detail


class TestTrimAndConvertFailures:
    def test_trim_error_becomes_500(self, monkeypatch, fake_db):
        monkeypatch.setattr(media, "trim_audio", lambda **_k: (None, "ffmpeg 错误"))
        with pytest.raises(HTTPException) as exc:
            asyncio.run(media.trim_file("f1", TrimRequest(start_time=0.0, end_time=1.0)))
        assert exc.value.status_code == 500
        assert "ffmpeg 错误" in exc.value.detail

    def test_trim_success_still_returns_new_file(self, monkeypatch, fake_db):
        monkeypatch.setattr(media, "trim_audio", lambda **_k: ("/tmp/out.wav", None))
        result = asyncio.run(media.trim_file("f1", TrimRequest(start_time=0.0, end_time=1.0)))
        assert result["new_file_id"] == "new1"
        assert fake_db.added

    def test_convert_error_becomes_500(self, monkeypatch, fake_db):
        monkeypatch.setattr(media, "convert_audio_format", lambda **_k: (None, "编码失败"))
        request = ConvertRequest(target_format="WAV", bitrate="192k")
        with pytest.raises(HTTPException) as exc:
            asyncio.run(media.convert_file("f1", request))
        assert exc.value.status_code == 500
        assert "编码失败" in exc.value.detail

    def test_convert_exception_is_not_swallowed(self, monkeypatch, fake_db):
        def boom(**_k):
            raise RuntimeError("磁盘满了")

        monkeypatch.setattr(media, "convert_audio_format", boom)
        request = ConvertRequest(target_format="WAV", bitrate="192k")
        with pytest.raises(HTTPException) as exc:
            asyncio.run(media.convert_file("f1", request))
        assert exc.value.status_code == 500
        assert "磁盘满了" in exc.value.detail


class TestMergeCancel:
    def test_finished_task_is_rejected_with_400(self, monkeypatch):
        db = SimpleNamespace(
            get_offline_task=lambda _id: {
                "id": "t1",
                "type": "media_merge",
                "status": "completed",
            }
        )
        monkeypatch.setattr(merge, "get_db", lambda: db)
        with pytest.raises(HTTPException) as exc:
            asyncio.run(merge.cancel_merge("t1"))
        assert exc.value.status_code == 400
        assert "无法取消" in exc.value.detail
