"""课节转换工程与版本写入的回归测试。

过去 ``load → 改 → save`` 只在 save 时加锁：worker 逐批回填译文与页面人工改
句子并发时，后写的整份工程会把先写的一批覆盖掉。另外部分媒体失败时，残缺的
产物集合会用 replace=True 冲掉同语言原本完整的版本，任务却显示成功。
"""

import threading
import time
from types import SimpleNamespace

import api.convert_project as cp
from api.router.lesson_versions.convert_job import should_attach_version

MEDIA = SimpleNamespace(id="m1", original_filename="a.mp4", file_type="video")


def _cues(count: int = 3):
    return [
        {"start": float(i), "end": float(i) + 1.0, "text": f"第{i}句"}
        for i in range(count)
    ]


def _setup(tmp_path, monkeypatch):
    monkeypatch.setattr(cp, "PROJECT_DIR", tmp_path)
    cp.record_media("task1", "lesson1", "en", False, MEDIA, _cues())
    return cp.load("task1")


def _translations(project):
    return [row["translated"] for row in project["media"][0]["cues"]]


class TestConcurrentWrites:
    def test_batch_fill_and_manual_edit_do_not_overwrite_each_other(self, tmp_path, monkeypatch):
        _setup(tmp_path, monkeypatch)
        original_write = cp._write_atomic

        def slow_write(task_id, data):
            # 放大「持锁写入」的窗口：若只在 save 里加锁，另一个线程会先读到旧工程
            time.sleep(0.05)
            original_write(task_id, data)

        monkeypatch.setattr(cp, "_write_atomic", slow_write)

        results = []
        t1 = threading.Thread(
            target=lambda: results.append(cp.save_translations("task1", "m1", 0, ["A"]))
        )
        t2 = threading.Thread(
            target=lambda: results.append(cp.update_segment("task1", "m1", 1, "B"))
        )
        t1.start()
        t2.start()
        t1.join(timeout=5)
        t2.join(timeout=5)

        assert 1 in results  # 回填译文成功
        assert any(isinstance(value, dict) for value in results)  # 人工改句子成功
        assert _translations(cp.load("task1"))[:2] == ["A", "B"]

    def test_missing_project_returns_zero(self, tmp_path, monkeypatch):
        monkeypatch.setattr(cp, "PROJECT_DIR", tmp_path)
        assert cp.save_translations("missing", "m1", 0, ["A"]) == 0
        assert cp.update_segment("missing", "m1", 0, "A") is None
        cp.save_media_done("missing", "m1", {})

    def test_update_out_of_range_does_not_rewrite(self, tmp_path, monkeypatch):
        project = _setup(tmp_path, monkeypatch)
        before = project["updated_at"]
        assert cp.update_segment("task1", "m1", 99, "X") is None
        assert cp.load("task1")["updated_at"] == before

    def test_record_media_preserves_unrelated_media(self, tmp_path, monkeypatch):
        monkeypatch.setattr(cp, "PROJECT_DIR", tmp_path)
        other = SimpleNamespace(id="m2", original_filename="b.mp4", file_type="video")
        cp.record_media("task1", "lesson1", "en", False, MEDIA, _cues())
        cp.save_translations("task1", "m1", 0, ["A"])
        cp.record_media("task1", "lesson1", "en", False, other, _cues(2))
        project = cp.load("task1")
        assert len(project["media"]) == 2
        first = next(m for m in project["media"] if m["media_id"] == "m1")
        assert first["cues"][0]["translated"] == "A"


class TestShouldAttachVersion:
    def test_no_errors_with_outputs(self):
        assert should_attach_version([], {"subtitle": ["s1"], "lyrics": [], "dub": []})

    def test_no_outputs(self):
        assert not should_attach_version([], {"subtitle": [], "lyrics": [], "dub": []})

    def test_partial_failure_never_replaces_version(self):
        assert not should_attach_version(
            ["b.mp4: 翻译失败"], {"subtitle": ["s1"], "lyrics": [], "dub": []}
        )

    def test_all_errors_without_outputs(self):
        assert not should_attach_version(["a.mp4: 识别失败"], {"subtitle": [], "lyrics": [], "dub": []})


class TestInheritPreviousProject:
    def test_inherits_translations_and_media_progress(self, tmp_path, monkeypatch):
        monkeypatch.setattr(cp, "PROJECT_DIR", tmp_path)
        cp.record_media("old", "lesson1", "en", False, MEDIA, _cues())
        cp.save_translations("old", "m1", 0, ["A"])
        cache = tmp_path / "old" / "m1"
        cache.mkdir(parents=True)
        (cache / "seg.wav").write_bytes(b"x")

        assert cp.inherit_from_previous("new", "lesson1", "en") is True

        project = cp.load("new")
        assert project["task_id"] == "new"
        assert project["inherited_from"] == "old"
        assert project["media"][0]["cues"][0]["translated"] == "A"
        assert (tmp_path / "new" / "m1" / "seg.wav").exists()

    def test_does_not_inherit_other_language(self, tmp_path, monkeypatch):
        monkeypatch.setattr(cp, "PROJECT_DIR", tmp_path)
        cp.record_media("old", "lesson1", "en", False, MEDIA, _cues())
        assert cp.inherit_from_previous("new", "lesson1", "ja") is False
        assert cp.load("new") is None

    def test_does_not_inherit_other_lesson(self, tmp_path, monkeypatch):
        monkeypatch.setattr(cp, "PROJECT_DIR", tmp_path)
        cp.record_media("old", "lesson1", "en", False, MEDIA, _cues())
        assert cp.inherit_from_previous("new", "lesson2", "en") is False

    def test_never_overwrites_existing_project(self, tmp_path, monkeypatch):
        monkeypatch.setattr(cp, "PROJECT_DIR", tmp_path)
        cp.record_media("old", "lesson1", "en", False, MEDIA, _cues())
        cp.record_media("new", "lesson1", "en", False, MEDIA, _cues(1))
        assert cp.inherit_from_previous("new", "lesson1", "en") is False
        assert len(cp.load("new")["media"][0]["cues"]) == 1
