"""翻译对齐、切批与漏行补翻的回归测试。

对应几次线上问题：模型漏行/并句导致译文错配、批处理请求数过多、
模型改写原文或包代码围栏时把原文/JSON 片段当成译文写进字幕。
这里只测纯函数，不碰真实大模型与数据库。
"""

from types import SimpleNamespace

import api.convert_translate as ct
import api.llm.translate as tr
from api.convert_files import write_cues_file
from api.convert_translate import translation_usable
from api.router.files.subtitles import (
    _load_lyrics_or_subtitle_content,
    _write_srt_from_lines,
)
from api.llm.translate import (
    BATCH_MAX_LINES,
    _parse_aligned_lines,
    _parse_numbered_lines,
    is_translatable,
    plan_batches,
    translate_lines,
)


class TestParseAlignedLines:
    def test_keeps_line_when_source_text_matches(self):
        lines = ["0001\t所以你看，\tSo you see,"]
        assert _parse_aligned_lines(lines, ["所以你看，"]) == {1: "So you see,"}

    def test_drops_line_when_source_text_differs(self):
        """模型改写了原文（并句/改字）这一行就不可信，留空交给调用方补翻。"""
        lines = ["0001\t被改写过的原文\tSomething"]
        assert _parse_aligned_lines(lines, ["原来的原文"]) == {}

    def test_ignores_malformed_and_out_of_range_lines(self):
        lines = [
            "没有制表符的一行",
            "1\t原文\ttranslated",  # 序号不是四位
            "0009\t原文\ttranslated",  # 超出本批范围
        ]
        assert _parse_aligned_lines(lines, ["原文"]) == {}

    def test_keeps_tabs_inside_translation(self):
        lines = ["0001\t原文\t前半\t后半"]
        assert _parse_aligned_lines(lines, ["原文"]) == {1: "前半\t后半"}

    def test_missing_line_leaves_no_entry(self):
        """模型少返回一行时，缺的那行不会拿到别的行的译文。"""
        lines = ["0001\t第一句\tFirst", "0003\t第三句\tThird"]
        parsed = _parse_aligned_lines(lines, ["第一句", "第二句", "第三句"])
        assert parsed == {1: "First", 3: "Third"}
        assert 2 not in parsed

    def test_tolerates_minor_source_normalization(self):
        """模型把省略号/空格写成另一种形式，不该让整批校验失败。"""
        lines = ["0001\t所以你看…\tSo you see"]
        assert _parse_aligned_lines(lines, ["所以你看..."]) == {1: "So you see"}

    def test_repeated_index_keeps_first_result(self):
        lines = ["0001\t原文\tFirst", "0001\t原文\tWrong second"]
        assert _parse_aligned_lines(lines, ["原文"]) == {1: "First"}

    def test_accepts_global_indexes_for_refill_batches(self):
        lines = ["0051\t原文\tTranslation"]
        assert _parse_aligned_lines(lines, ["原文"], index_lookup={51: 1}) == {
            1: "Translation"
        }

    def test_accepts_pipe_separator(self):
        lines = ["0001 | 原文 | Translation"]
        assert _parse_aligned_lines(lines, ["原文"]) == {1: "Translation"}

    def test_accepts_five_digit_global_index(self):
        """长文件全局序号会超过 9999，五位编号同样要能对齐。"""
        lines = ["10001\t原文\tTranslation"]
        assert _parse_aligned_lines(lines, ["原文"], index_lookup={10001: 1}) == {
            1: "Translation"
        }


class TestParseNumberedLines:
    def test_parses_numbered_translations(self):
        lines = ["0001\tFirst", "0002：Second", "0003. Third"]
        assert _parse_numbered_lines(lines, 3) == {1: "First", 2: "Second", 3: "Third"}

    def test_ignores_out_of_range_index(self):
        lines = ["0001\tFirst", "0020\tToo far"]
        assert _parse_numbered_lines(lines, 3) == {1: "First"}

    def test_does_not_treat_source_column_as_translation(self):
        lines = ["0001\t原文\tTranslation"]
        assert _parse_numbered_lines(lines, 1) == {1: "Translation"}

    def test_accepts_five_digit_index(self):
        assert _parse_numbered_lines(["10001\tTranslation"], 1, index_lookup={10001: 1}) == {
            1: "Translation"
        }

    def test_keeps_pipe_inside_two_column_translation(self):
        """两列输出里译文自带「 | 」时不能被当成三列截断。"""
        assert _parse_numbered_lines(["0001\thello | world"], 1) == {1: "hello | world"}


class TestTranslateLines:
    @staticmethod
    def _fake_chat(monkeypatch, response):
        calls = {}

        def fake(provider, model_id, messages, **kwargs):
            calls.update(kwargs)
            calls["user"] = messages[0]["content"]
            return response

        monkeypatch.setattr(tr, "chat_with_provider", fake)
        return calls

    def test_rejects_aligned_shape_when_all_sources_mismatch(self, monkeypatch):
        self._fake_chat(monkeypatch, "0001\t被改写的原文\tSomething")
        assert translate_lines(None, "m", "en", ["原文"]) == [""]

    def test_strips_think_block_and_code_fence(self, monkeypatch):
        self._fake_chat(
            monkeypatch,
            "<think>分析中</think>\n```text\n0001\t原文\tTranslation\n```",
        )
        assert translate_lines(None, "m", "en", ["原文"]) == ["Translation"]

    def test_unlabeled_output_with_wrong_line_count_returns_blanks(self, monkeypatch):
        self._fake_chat(monkeypatch, "Only one line")
        assert translate_lines(None, "m", "en", ["第一句", "第二句"]) == ["", ""]

    def test_max_tokens_scales_with_input_length(self, monkeypatch):
        calls = self._fake_chat(monkeypatch, "0001\t{}\tDone".format("字" * 600))
        translate_lines(None, "m", "en", ["字" * 600])
        assert calls["max_tokens"] > 2048

    def test_refill_uses_original_global_indexes(self, monkeypatch):
        calls = self._fake_chat(monkeypatch, "0051\t原文\tTranslation")
        assert translate_lines(None, "m", "en", ["原文"], indexes=[51]) == [
            "Translation"
        ]
        assert "0051\t原文" in calls["user"]

    def test_five_digit_global_index_is_not_written_as_translation(self, monkeypatch):
        """长文件序号过万时，原始「序号+原文」不能被当成译文写进字幕。"""
        self._fake_chat(monkeypatch, "10001\t原文\tTranslation")
        assert translate_lines(None, "m", "en", ["原文"], indexes=[10001]) == [
            "Translation"
        ]

    def test_five_digit_index_with_mismatched_source_stays_blank(self, monkeypatch):
        self._fake_chat(monkeypatch, "10001\t被改写的原文\tSomething")
        assert translate_lines(None, "m", "en", ["原文"], indexes=[10001]) == [""]


class TestFillMissingLines:
    def test_fills_even_when_whole_batch_is_empty(self, monkeypatch):
        seen = []

        def fake_batch(provider, model, lang, texts, cancel, backoff, allow_split=True, indexes=None):
            seen.append((texts, indexes, allow_split))
            return ["A", "B"]

        monkeypatch.setattr(ct, "_translate_batch", fake_batch)
        translated = [""] * 12
        ct._fill_missing_lines(
            None, "m", "en", [{"text": "第一句"}, {"text": "第二句"}],
            translated, 10, None, None,
        )
        assert translated[10:12] == ["A", "B"]
        assert seen[-1][1] == [11, 12]
        assert seen[-1][2] is False

    def test_skips_punctuation_only_lines(self, monkeypatch):
        seen = []

        def fake_batch(provider, model, lang, texts, cancel, backoff, allow_split=True, indexes=None):
            seen.append(texts)
            return ["A"]

        monkeypatch.setattr(ct, "_translate_batch", fake_batch)
        translated = ["", ""]
        ct._fill_missing_lines(
            None, "m", "en", [{"text": "第一句"}, {"text": "♪"}],
            translated, 0, None, None,
        )
        assert seen == [["第一句"]]
        assert translated == ["A", ""]

    def test_does_not_overwrite_existing_translation(self, monkeypatch):
        monkeypatch.setattr(ct, "_translate_batch", lambda *a, **k: ["A", ""])
        monkeypatch.setattr(ct, "_fill_missing_lines", lambda *a, **k: None)
        cues = [{"text": "第一句"}, {"text": "第二句"}]
        # 本次模型只翻出第一句，第二句要保留续跑前已译好的结果
        assert ct.translate_cues(
            None, "m", "en", cues, initial=["", "旧译文"]
        ) == ["A", "旧译文"]


class TestResumeSkipsFinishedBatches:
    def test_skips_batch_when_only_placeholders_are_blank(self, monkeypatch):
        """音效行的空译文是合法的，不该让已译完的批次在重试时重新请求。"""
        calls = []

        def fake_batch(*args, **kwargs):
            calls.append(args[3])
            return ["新译文", "", "新译文"]

        monkeypatch.setattr(ct, "_translate_batch", fake_batch)
        monkeypatch.setattr(ct, "_fill_missing_lines", lambda *a, **k: None)
        cues = [{"text": "第一句"}, {"text": "[Music]"}, {"text": "第三句"}]
        progress = []
        out = ct.translate_cues(
            None, "m", "en", cues,
            on_batch=lambda *args: progress.append(args[0]),
            initial=["已译", "", "已译完"],
        )
        assert out == ["已译", "", "已译完"]
        assert calls == []
        assert progress == [1]

    def test_still_requests_batch_when_real_line_is_missing(self, monkeypatch):
        calls = []

        def fake_batch(*args, **kwargs):
            calls.append(args[3])
            return ["A", ""]

        monkeypatch.setattr(ct, "_translate_batch", fake_batch)
        monkeypatch.setattr(ct, "_fill_missing_lines", lambda *a, **k: None)
        cues = [{"text": "第一句"}, {"text": "[Music]"}]
        assert ct.translate_cues(None, "m", "en", cues, initial=["", ""]) == ["A", ""]
        assert calls == [["第一句", "[Music]"]]

    def test_skips_batch_with_no_translatable_lines(self, monkeypatch):
        calls = []
        monkeypatch.setattr(ct, "_translate_batch", lambda *a, **k: calls.append(a[3]))
        monkeypatch.setattr(ct, "_fill_missing_lines", lambda *a, **k: None)
        cues = [{"text": "[Music]"}, {"text": "♪"}]
        assert ct.translate_cues(None, "m", "en", cues) == ["", ""]
        assert calls == []


class TestTranslatableAndUsable:
    def test_placeholder_lines_are_not_translatable(self):
        assert is_translatable("♪") is False
        assert is_translatable("[Music]") is False
        assert is_translatable("第一句") is True

    def test_placeholder_empty_translation_is_usable(self):
        assert translation_usable(["A", ""], ["第一句", "♪"]) is True
        assert translation_usable(["", ""], ["♪", "…"]) is True

    def test_missing_real_translation_is_not_usable(self):
        assert translation_usable(["A", ""], ["第一句", "第二句"]) is False


class TestPlanBatches:
    def test_empty_input_returns_no_batch(self):
        assert plan_batches([]) == []

    def test_single_batch_when_under_limits(self):
        cues = [{"text": "一句"} for _ in range(5)]
        assert plan_batches(cues) == [(0, cues)]

    def test_splits_by_line_limit(self):
        cues = [{"text": "x"} for _ in range(BATCH_MAX_LINES * 2 + 3)]
        batches = plan_batches(cues)
        assert all(len(batch) <= BATCH_MAX_LINES for _start, batch in batches)
        assert sum(len(batch) for _start, batch in batches) == len(cues)

    def test_splits_by_char_limit(self):
        cues = [{"text": "字" * 800} for _ in range(5)]
        batches = plan_batches(cues, max_lines=50, max_chars=1500)
        # 两句合计 1600 字已超上限，每批只能放一句
        assert [len(batch) for _start, batch in batches] == [1, 1, 1, 1, 1]

    def test_batch_starts_are_contiguous(self):
        cues = [{"text": "一二三四五"} for _ in range(30)]
        batches = plan_batches(cues, max_lines=7, max_chars=10_000)
        starts = [start for start, _batch in batches]
        assert starts == [0, 7, 14, 21, 28]
        for start, batch in batches:
            assert batch == cues[start : start + len(batch)]


class TestTranslationUsable:
    def test_empty_result_is_not_usable(self):
        assert translation_usable([]) is False

    def test_full_result_is_usable(self):
        assert translation_usable(["a", "b"]) is True

    def test_too_many_empty_lines_is_not_usable(self):
        assert translation_usable(["a", "b", "", ""]) is False

    def test_small_number_of_empty_lines_still_usable(self):
        assert translation_usable(["a", "b", "c", ""]) is True


class TestWriteCuesFile:
    def test_single_language_does_not_write_original_as_translation(self, tmp_path):
        out = tmp_path / "out.srt"
        write_cues_file(
            out, [{"start": 0.0, "end": 1.0, "text": "原文"}], [""], ".srt", False
        )
        assert "原文" not in out.read_text(encoding="utf-8")

    def test_shorter_translation_still_writes_last_cue(self, tmp_path):
        out = tmp_path / "out.lrc"
        write_cues_file(
            out,
            [
                {"start": 0.0, "end": 1.0, "text": "第一句"},
                {"start": 1.0, "end": 2.0, "text": "第二句"},
            ],
            ["First"],
            ".lrc",
            False,
        )
        content = out.read_text(encoding="utf-8")
        assert "[00:01.00]" in content
        assert content.count("\n") == 2


class TestFileTranslateKeepsSrtTimeline:
    SRT = (
        "1\n00:00:01,000 --> 00:00:03,000\n第一句\n\n"
        "2\n00:00:10,000 --> 00:00:12,000\n第二句\n"
    )

    @staticmethod
    def _fake_db(path):
        return SimpleNamespace(
            get_file=lambda _id: SimpleNamespace(
                file_type="subtitles",
                file_path=path.name,
                original_filename=path.name,
            ),
            get_full_file_path=lambda _p: path,
        )

    def test_loader_keeps_original_end_times(self, tmp_path):
        path = tmp_path / "src.srt"
        path.write_text(self.SRT, encoding="utf-8")
        _file, lines, fmt, _content = _load_lyrics_or_subtitle_content(self._fake_db(path), "f1")
        assert fmt == "srt"
        assert [line["end"] for line in lines] == [3.0, 12.0]

    def test_empty_srt_still_reports_srt_format(self, tmp_path):
        path = tmp_path / "empty.srt"
        path.write_text("", encoding="utf-8")
        _file, lines, fmt, _content = _load_lyrics_or_subtitle_content(self._fake_db(path), "f1")
        assert (lines, fmt) == ([], "srt")

    def test_writer_keeps_original_end_times(self, tmp_path):
        out = tmp_path / "out.srt"
        _write_srt_from_lines(
            [
                {"time": 1.0, "end": 3.0, "text": "First"},
                {"time": 10.0, "end": 12.0, "text": "Second"},
            ],
            out,
        )
        content = out.read_text(encoding="utf-8")
        assert "00:00:01,000 --> 00:00:03,000" in content
        assert "00:00:10,000 --> 00:00:12,000" in content
        assert "00:00:09,999" not in content

    def test_writer_falls_back_without_end(self, tmp_path):
        out = tmp_path / "out.srt"
        _write_srt_from_lines(
            [{"time": 1.0, "text": "A"}, {"time": 10.0, "text": "B"}], out
        )
        assert "00:00:01,000 --> 00:00:09,999" in out.read_text(encoding="utf-8")
