"""分段合成的「静音环」退化兜底测试。

锁住线上问题：离线任务 af39173ffd02 用 36 字文本合成出 81.84 秒音频，
只有前 3.5 秒有人声，后面全是静音——贪心解码说完半句就不再输出 EOS，
一直吐静音帧直到 max_new_tokens。这里覆盖退化检测、尾部静音裁剪与采样重试。
"""

import numpy as np
import pytest

from api.tts.model import (
    _synthesize_by_chunks,
    _trim_tail_silence,
    _voiced_end_sec,
    split_text_for_tts,
)

SR = 24000


def _speech_then_silence(speech_sec: float, silence_sec: float, sr: int = SR) -> np.ndarray:
    """一段正弦「人声」后面接指定长度的数字静音。"""
    t = np.linspace(0, speech_sec, int(speech_sec * sr), endpoint=False)
    speech = (0.2 * np.sin(2 * np.pi * 220 * t)).astype(np.float32)
    silence = np.zeros(int(silence_sec * sr), dtype=np.float32)
    return np.concatenate([speech, silence])


class TestVoicedEnd:
    def test_trailing_silence_is_not_counted(self):
        assert _voiced_end_sec(_speech_then_silence(3.0, 78.0), SR) == pytest.approx(3.0, abs=0.06)

    def test_all_silence_returns_zero(self):
        assert _voiced_end_sec(np.zeros(SR * 2, dtype=np.float32), SR) == 0.0

    def test_invalid_sample_rate_returns_zero(self):
        assert _voiced_end_sec(_speech_then_silence(1.0, 0.0), 0) == 0.0


class TestTrimTailSilence:
    def test_normal_short_tail_is_kept(self):
        audio = _speech_then_silence(8.0, 0.2)
        trimmed, changed = _trim_tail_silence(audio, SR)
        assert changed is False
        assert len(trimmed) == len(audio)

    def test_degenerate_long_tail_is_cut(self):
        audio = _speech_then_silence(3.0, 78.0)
        trimmed, changed = _trim_tail_silence(audio, SR)
        assert changed is True
        # 保留 0.3 秒自然收尾
        assert len(trimmed) / SR == pytest.approx(3.3, abs=0.06)

    def test_all_silence_is_left_untouched(self):
        audio = np.zeros(SR * 5, dtype=np.float32)
        trimmed, changed = _trim_tail_silence(audio, SR)
        assert changed is False
        assert len(trimmed) == len(audio)


class TestChunkGuard:
    def test_degenerate_chunk_is_retried_with_fallback(self):
        calls = []

        def degenerate(chunk):
            calls.append("greedy")
            return _speech_then_silence(3.0, 78.0), SR

        def sampled(chunk):
            calls.append("sampled")
            return _speech_then_silence(8.0, 0.2), SR

        audio, sr = _synthesize_by_chunks("昨晚我又彻底无语了。我看到一个主程。", degenerate, None, sampled)
        assert calls == ["greedy", "sampled"]
        assert sr == SR
        assert len(audio) / sr == pytest.approx(8.2, abs=0.1)

    def test_degenerate_chunk_without_fallback_is_trimmed(self):
        audio, sr = _synthesize_by_chunks(
            "昨晚我又彻底无语了。", lambda chunk: (_speech_then_silence(3.0, 78.0), SR)
        )
        assert len(audio) / sr == pytest.approx(3.3, abs=0.06)

    def test_silent_chunk_raises(self):
        with pytest.raises(RuntimeError, match="整段静音"):
            _synthesize_by_chunks("一晚静音。", lambda chunk: (np.zeros(SR, dtype=np.float32), SR))

    def test_retry_still_degenerate_keeps_trimmed_result(self):
        audio, sr = _synthesize_by_chunks(
            "一晚静音。",
            lambda chunk: (_speech_then_silence(2.0, 60.0), SR),
            None,
            lambda chunk: (_speech_then_silence(5.0, 70.0), SR),
        )
        assert len(audio) / sr == pytest.approx(5.3, abs=0.06)


def test_two_sentence_text_stays_in_one_chunk():
    """本次事故的文本只有一个分段，问题不在切分而在单段生成退化。"""
    text = "昨晚我又彻底无语了。我看到一个主程，对着空空如也的终端疯狂叹气。"
    assert split_text_for_tts(text) == [text]
