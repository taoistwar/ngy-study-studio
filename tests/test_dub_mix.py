"""配音混音时间格与配音记录时间轴的回归测试。

锁住几类线上问题：零/负时长格把整段音频混进去、长句越出自己的时间格、
负起始时间越界、以及配音记录链路没带结束时间导致的叠句。
"""

import io
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import soundfile as sf

from api.router.tts.dubbing import TTSDubRecordRequest, _load_dub_lines
from api.tts.dub import _fit_audio_to_slot, mix_timeline, mix_timeline_files

SR = 8000


def _tone_bytes(duration: float) -> bytes:
    t = np.linspace(0, duration, int(duration * SR), endpoint=False)
    audio = (0.2 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)
    buf = io.BytesIO()
    sf.write(buf, audio, SR, format="WAV")
    return buf.getvalue()


def _read(wav_bytes: bytes):
    return sf.read(io.BytesIO(wav_bytes), dtype="float32")


class TestMixTimeline:
    def test_zero_length_slot_drops_the_whole_clip(self):
        wav_bytes, sr = mix_timeline([(0.0, 0.0, _tone_bytes(1.0), SR)])
        audio, out_sr = _read(wav_bytes)
        assert out_sr == sr == SR
        assert len(audio) == 0

    def test_negative_end_slot_drops_the_whole_clip(self):
        wav_bytes, _ = mix_timeline([(2.0, 1.0, _tone_bytes(1.0), SR)])
        audio, _ = _read(wav_bytes)
        assert len(audio) == 0

    def test_long_clip_is_clipped_to_its_slot(self):
        wav_bytes, sr = mix_timeline([(0.0, 0.5, _tone_bytes(1.0), SR)])
        audio, out_sr = _read(wav_bytes)
        assert out_sr == sr == SR
        assert len(audio) <= 0.5 * SR + 1

    def test_two_clips_do_not_overlap_when_slots_are_adjacent(self):
        wav = _tone_bytes(1.0)
        wav_bytes, _ = mix_timeline(
            [(0.0, 0.5, wav, SR), (0.5, 1.0, wav, SR)]
        )
        audio, _ = _read(wav_bytes)
        assert len(audio) == int(1.0 * SR)

    def test_negative_start_trims_head_without_index_error(self):
        wav_bytes, _ = mix_timeline([(-0.5, 1.0, _tone_bytes(1.0), SR)])
        audio, _ = _read(wav_bytes)
        assert len(audio) > 0
        assert len(audio) <= int(1.0 * SR) + 1

    def test_fit_audio_to_slot_never_returns_more_than_slot(self):
        audio = np.ones(SR, dtype=np.float32) * 0.1
        fitted = _fit_audio_to_slot(audio, SR, 0.25)
        assert len(fitted) <= int(0.25 * SR) + 1

    def test_fit_audio_to_slot_leaves_short_clip_unchanged(self):
        audio = np.ones(100, dtype=np.float32) * 0.1
        assert len(_fit_audio_to_slot(audio, SR, 1.0)) == 100


class TestMixTimelineFiles:
    def test_accepts_start_end_path_tuples(self, tmp_path):
        files = []
        for index in range(2):
            path = tmp_path / f"seg{index}.wav"
            path.write_bytes(_tone_bytes(0.5))
            files.append(path)
        wav_bytes, _ = mix_timeline_files(
            [(0.0, 0.3, files[0]), (0.3, 0.6, files[1])]
        )
        audio, _ = _read(wav_bytes)
        assert len(audio) == int(0.6 * SR)

    def test_accepts_legacy_start_path_tuples(self, tmp_path):
        path = tmp_path / "seg.wav"
        path.write_bytes(_tone_bytes(0.5))
        wav_bytes, _ = mix_timeline_files([(0.0, path)])
        audio, _ = _read(wav_bytes)
        assert len(audio) == int(0.5 * SR)


class _FakeDB:
    def __init__(self, path: Path):
        self.path = path

    def get_file(self, _file_id):
        return SimpleNamespace(
            file_path=self.path.name, original_filename=self.path.name
        )

    def get_full_file_path(self, _file_path):
        return self.path


class TestLoadDubLines:
    def test_srt_lines_carry_end_and_clamp_overlaps(self, tmp_path):
        path = tmp_path / "a.srt"
        path.write_text(
            "1\n00:00:00,000 --> 00:00:05,000\n第一句\n\n"
            "2\n00:00:02,000 --> 00:00:04,000\n第二句\n\n",
            encoding="utf-8",
        )
        req = TTSDubRecordRequest(subtitle_file_id="f", voice_id="v")
        _file, lines = _load_dub_lines(_FakeDB(path), req)
        assert lines == [(0.0, 2.0, "第一句"), (2.0, 4.0, "第二句")]

    def test_lrc_last_line_gets_default_slot(self, tmp_path):
        path = tmp_path / "a.lrc"
        path.write_text(
            "[00:00.00]第一句\n[00:02.00]第二句\n", encoding="utf-8"
        )
        req = TTSDubRecordRequest(lyrics_file_id="f", voice_id="v")
        _file, lines = _load_dub_lines(_FakeDB(path), req)
        assert lines == [(0.0, 2.0, "第一句"), (2.0, 7.0, "第二句")]
