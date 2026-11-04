"""配音时间格的回归测试。

长句生成超时会把声音叠到下一句、把音轨拖到视频之后，这里锁住 plan_slots 的行为。
"""

from api.tts.dub import plan_slots


def _item(index: int, start: float, end: float, text: str = "译文") -> tuple:
    """构造 plan_slots 接受的 (cue 下标, cue, 译文) 三元组。"""
    return (index, {"start": start, "end": end}, text)


def test_slot_extends_to_next_start():
    items = [_item(0, 0.0, 1.0), _item(1, 2.0, 3.0)]
    assert plan_slots(items, media_duration=10.0)[0] == (0.0, 2.0)


def test_slot_is_clamped_to_next_start_when_cues_overlap():
    """重叠字幕不能保留更长的结束时间，否则两句配音会叠在一起。"""
    items = [_item(0, 0.0, 5.0), _item(1, 2.0, 3.0)]
    assert plan_slots(items, media_duration=10.0)[0] == (0.0, 2.0)


def test_negative_start_is_clamped_to_zero():
    items = [_item(0, -1.0, 2.0), _item(1, 3.0, 4.0)]
    assert plan_slots(items, media_duration=10.0)[0] == (0.0, 3.0)


def test_last_slot_is_clipped_to_media_duration():
    items = [_item(0, 0.0, 1.0), _item(1, 9.0, 30.0)]
    assert plan_slots(items, media_duration=10.0)[1] == (9.0, 10.0)


def test_end_is_never_before_start():
    items = [_item(0, 5.0, 5.0)]
    assert plan_slots(items, media_duration=10.0)[0] == (5.0, 5.0)


def test_zero_duration_media_keeps_cue_end():
    items = [_item(0, 0.0, 2.0)]
    assert plan_slots(items, media_duration=0.0)[0] == (0.0, 2.0)


def test_slot_count_matches_items():
    items = [_item(i, float(i), float(i) + 0.5) for i in range(6)]
    assert len(plan_slots(items, media_duration=100.0)) == len(items)
