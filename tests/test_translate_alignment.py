"""翻译对齐与切批的回归测试。

对应两次线上问题：模型漏行/并句导致译文错配、批处理请求数过多。
这里只测纯函数，不碰大模型与数据库。
"""

from api.convert_translate import translation_usable
from api.llm.translate import (
    BATCH_MAX_LINES,
    _parse_aligned_lines,
    _parse_numbered_lines,
    plan_batches,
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


class TestParseNumberedLines:
    def test_parses_numbered_translations(self):
        lines = ["0001\tFirst", "0002：Second", "0003. Third"]
        assert _parse_numbered_lines(lines, 3) == {1: "First", 2: "Second", 3: "Third"}

    def test_ignores_out_of_range_index(self):
        lines = ["0001\tFirst", "0020\tToo far"]
        assert _parse_numbered_lines(lines, 3) == {1: "First"}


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
