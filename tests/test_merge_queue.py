"""媒体合并 / 替换音轨的离线任务回归测试。

覆盖：HTTP 只入队不再同步跑 ffmpeg、旧进度接口能映射队列状态、
worker 把产物与进度写回 TaskState。全程用假的 ffmpeg 与临时目录。
"""

import asyncio
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

import api.media_merger.replace_audio as replace_mod
import api.router.merge as merge
import api.router.merge_job as job
from api.media_merger.exceptions import CancelledError
from api.offline_task_manager import TaskCancelled


class _FakeDB:
    def __init__(self, task=None, files=None, tmp_path=None):
        self.task = task
        self.files = files or {}
        self.tmp_path = tmp_path
        self.cancelled = []
        self.added = []

    def get_file(self, file_id):
        return self.files.get(file_id)

    def get_offline_task(self, _task_id):
        return self.task

    def cancel_offline_task(self, task_id):
        self.cancelled.append(task_id)
        return self.task

    def get_full_file_path(self, _path):
        return self.tmp_path or Path("/tmp/fake")

    def is_offline_task_cancel_requested(self, _task_id):
        return False

    def add_file(self, **kwargs):
        self.added.append(kwargs)
        return SimpleNamespace(
            id="new1",
            original_filename=kwargs.get("original_filename") or "merged.mp4",
            duration=12.0,
        )


class _JobState(dict):
    def __init__(self):
        super().__init__()
        self.messages = []

    def __setitem__(self, key, value):
        super().__setitem__(key, value)
        if key == "message":
            self.messages.append(value)

    def set_stage(self, key, label):
        self["stage"] = (key, label)

    def check_cancelled(self):
        pass


def _capture_enqueue(monkeypatch, task_id="task123"):
    captured = {}

    def fake_enqueue(task_type, title, payload=None, priority=0):
        captured.update(type=task_type, title=title, payload=payload)
        return {"id": task_id}

    monkeypatch.setattr(merge, "enqueue_task", fake_enqueue)
    return captured


class TestMergeRoutesEnqueue:
    def test_start_merge_enqueues_with_options(self, monkeypatch):
        db = _FakeDB(files={"f1": object(), "f2": object()})
        monkeypatch.setattr(merge, "get_db", lambda: db)
        captured = _capture_enqueue(monkeypatch)
        request = merge.MergeRequest(file_ids=["f1", "f2"], output_format="mp4")
        result = asyncio.run(merge.start_merge(request))
        assert result.success and result.task_id == "task123"
        assert captured["type"] == "media_merge"
        assert captured["payload"]["output_format"] == "mp4"
        assert captured["payload"]["file_ids"] == ["f1", "f2"]

    def test_start_merge_rejects_missing_file(self, monkeypatch):
        monkeypatch.setattr(merge, "get_db", lambda: _FakeDB(files={"f1": object()}))
        _capture_enqueue(monkeypatch)
        request = merge.MergeRequest(file_ids=["f1", "missing"])
        with pytest.raises(HTTPException) as exc:
            asyncio.run(merge.start_merge(request))
        assert exc.value.status_code == 404

    def test_replace_audio_enqueues_instead_of_running_ffmpeg(self, monkeypatch):
        db = _FakeDB(
            files={
                "v1": SimpleNamespace(file_type="video", original_filename="a.mp4"),
                "a1": SimpleNamespace(file_type="audio", original_filename="b.mp3"),
            }
        )
        monkeypatch.setattr(merge, "get_db", lambda: db)
        captured = _capture_enqueue(monkeypatch)
        request = merge.ReplaceAudioRequest(video_file_id="v1", audio_file_id="a1")
        assert merge.replace_audio(request) == {
            "task_id": "task123",
            "status": "pending",
        }
        assert captured["type"] == "media_replace_audio"
        assert captured["payload"]["audio_file_id"] == "a1"


class TestMergeCompatEndpoints:
    def test_progress_maps_queue_status_and_result(self, monkeypatch):
        db = _FakeDB(
            task={
                "id": "t1",
                "type": "media_merge",
                "status": "canceled",
                "progress": 42.0,
                "message": "取消请求已提交",
                "result": {"output_file_id": "f9"},
                "error": None,
            }
        )
        monkeypatch.setattr(merge, "get_db", lambda: db)
        progress = asyncio.run(merge.get_progress("t1"))
        assert progress.status == "cancelled"
        assert progress.progress == 42.0
        assert progress.output_file_id == "f9"

    def test_progress_rejects_unrelated_task(self, monkeypatch):
        db = _FakeDB(task={"id": "t1", "type": "asr_offline", "status": "pending"})
        monkeypatch.setattr(merge, "get_db", lambda: db)
        with pytest.raises(HTTPException) as exc:
            asyncio.run(merge.get_progress("t1"))
        assert exc.value.status_code == 404

    def test_cancel_delegates_to_queue(self, monkeypatch):
        db = _FakeDB(task={"id": "t1", "type": "media_merge", "status": "processing"})
        monkeypatch.setattr(merge, "get_db", lambda: db)
        assert asyncio.run(merge.cancel_merge("t1"))["success"] is True
        assert db.cancelled == ["t1"]


class TestMergeJobs:
    @staticmethod
    def _fake_files(monkeypatch, tmp_path):
        file = SimpleNamespace(
            path=str(tmp_path / "a.mp4"),
            name="a.mp4",
            extension=".mp4",
            file_type="video",
            size=1024,
            duration=12.0,
        )
        monkeypatch.setattr(job, "get_file_info", lambda _fid: file)
        monkeypatch.setattr(job, "get_video_resolution", lambda _path: None)
        monkeypatch.setattr(
            job.tempfile, "gettempdir", lambda: str(tmp_path)
        )

    def test_merge_job_writes_result_and_progress(self, monkeypatch, tmp_path):
        db = _FakeDB(tmp_path=tmp_path)
        monkeypatch.setattr(job, "get_db", lambda: db)
        self._fake_files(monkeypatch, tmp_path)

        class FakeFileManager:
            def __init__(self):
                self.files = []

            def get_common_extension(self):
                return ".mp4"

            def generate_output_filename(self, _prefix):
                return "merged.mp4"

        class FakeMerger:
            def __init__(self):
                self.file_manager = None

            def merge(self, output_path, options=None, progress_callback=None):
                if progress_callback:
                    progress_callback(50, "正在合并视频…")
                Path(output_path).write_bytes(b"fake")
                return output_path

            def cancel(self):
                pass

        monkeypatch.setattr(job, "FileManager", FakeFileManager)
        monkeypatch.setattr(job, "MediaMerger", FakeMerger)
        state = _JobState()
        job.run_media_merge_job(state, {"file_ids": ["f1", "f2"]})
        assert state["result"]["output_file_id"] == "new1"
        assert state["progress"] == 100.0
        assert any("正在合并视频" in m for m in state.messages)
        assert db.added

    def test_replace_audio_job_writes_new_file(self, monkeypatch, tmp_path):
        db = _FakeDB(
            tmp_path=tmp_path / "a.mp4",
            files={
                "v1": SimpleNamespace(
                    id="v1",
                    file_type="video",
                    original_filename="a.mp4",
                    file_path="a.mp4",
                    folder_id=None,
                ),
                "a1": SimpleNamespace(
                    id="a1",
                    file_type="audio",
                    original_filename="b.mp3",
                    file_path="b.mp3",
                    folder_id=None,
                ),
            },
        )
        monkeypatch.setattr(job, "get_db", lambda: db)

        def fake_replace(_video, _audio, output, should_cancel=None):
            Path(output).write_bytes(b"fake")
            return None

        monkeypatch.setattr(job, "replace_audio_track", fake_replace)
        state = _JobState()
        job.run_replace_audio_job(state, {"video_file_id": "v1", "audio_file_id": "a1"})
        assert state["result"]["new_file_id"] == "new1"
        assert state["progress"] == 100.0
        assert "替换音频" in db.added[0]["original_filename"]

    def test_replace_audio_job_raises_on_ffmpeg_error(self, monkeypatch, tmp_path):
        db = _FakeDB(
            tmp_path=tmp_path / "a.mp4",
            files={
                "v1": SimpleNamespace(
                    id="v1",
                    file_type="video",
                    original_filename="a.mp4",
                    file_path="a.mp4",
                    folder_id=None,
                ),
                "a1": SimpleNamespace(
                    id="a1",
                    file_type="audio",
                    original_filename="b.mp3",
                    file_path="b.mp3",
                    folder_id=None,
                ),
            },
        )
        monkeypatch.setattr(job, "get_db", lambda: db)
        monkeypatch.setattr(job, "replace_audio_track", lambda *a, **k: "ffmpeg 挂了")
        with pytest.raises(RuntimeError, match="ffmpeg 挂了"):
            job.run_replace_audio_job(
                _JobState(), {"video_file_id": "v1", "audio_file_id": "a1"}
            )

    def test_replace_audio_job_maps_ffmpeg_cancel(self, monkeypatch, tmp_path):
        db = _FakeDB(
            tmp_path=tmp_path / "a.mp4",
            files={
                "v1": SimpleNamespace(
                    id="v1",
                    file_type="video",
                    original_filename="a.mp4",
                    file_path="a.mp4",
                    folder_id=None,
                ),
                "a1": SimpleNamespace(
                    id="a1",
                    file_type="audio",
                    original_filename="b.mp3",
                    file_path="b.mp3",
                    folder_id=None,
                ),
            },
        )
        monkeypatch.setattr(job, "get_db", lambda: db)

        def fake_replace(*_args, **_kwargs):
            raise CancelledError("替换音频已取消")

        monkeypatch.setattr(job, "replace_audio_track", fake_replace)
        with pytest.raises(TaskCancelled):
            job.run_replace_audio_job(
                _JobState(), {"video_file_id": "v1", "audio_file_id": "a1"}
            )
        assert db.added == []


class TestFfmpegCancel:
    def test_cancel_kills_running_ffmpeg(self):
        cmd = [sys.executable, "-c", "import time; time.sleep(10)"]
        started = time.monotonic()
        with pytest.raises(CancelledError):
            replace_mod._run_ffmpeg(cmd, "替换音频", should_cancel=lambda: True)
        assert time.monotonic() - started < 5

    def test_failure_returns_last_stderr_line(self):
        cmd = [
            sys.executable,
            "-c",
            "import sys; sys.stderr.write('boom\\n'); sys.exit(2)",
        ]
        assert replace_mod._run_ffmpeg(cmd, "替换音频") == "boom"
