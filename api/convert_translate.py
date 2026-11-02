"""课节字幕翻译：逐批调大模型，并从上次的进度接着翻。

任务失败重试时，已经译好的整批句子直接跳过，不再重复消耗大模型配额。
"""

from typing import List, Optional

from api.llm import translate

# 译文缺失容忍度：超过这个比例就认为模型没按格式返回，宁可不产出也不写「原文副本」
MAX_EMPTY_TRANSLATION_RATIO = 0.3


def translation_usable(translated: List[str]) -> bool:
    """空译文占比不超过阈值才算有效翻译。"""
    if not translated:
        return False
    empty = sum(1 for t in translated if not (t or "").strip())
    return empty <= len(translated) * MAX_EMPTY_TRANSLATION_RATIO


def translate_cues(
    provider,
    model_id: str,
    lang_code: str,
    cues: List[dict],
    on_batch=None,
    check_cancelled=None,
    initial: Optional[List[str]] = None,
) -> List[str]:
    """逐批翻译 cue 文本，返回与 cues 等长的译文列表。

    ``initial`` 是上次已经翻好的句子（续跑），整批都有译文就跳过不请求大模型；
    每批翻译完调用 ``on_batch(start, texts, total)``，调用方据此把进度落盘。
    """
    batch_size = translate.TRANSLATE_BATCH_SIZE
    translated = [""] * len(cues)
    for index, text in enumerate(initial or []):
        if index < len(translated) and (text or "").strip():
            translated[index] = text.strip()
    total = len(cues)
    for i in range(0, total, batch_size):
        # 翻译是逐批的 HTTP 调用，长视频会拖很久；每批前响应一次取消
        if callable(check_cancelled):
            check_cancelled()
        batch = cues[i : i + batch_size]
        if all(translated[i + j].strip() for j in range(len(batch))):
            # 这批上次已经译完，不必再花一次大模型调用
            if callable(on_batch):
                on_batch(i, translated[i : i + len(batch)], total)
            continue
        # 大模型调用自带 RPM 限流 + 失败重试，重试等待期间也响应取消
        out = translate.translate_lines(
            provider,
            model_id,
            lang_code,
            [c["text"] for c in batch],
            cancel_check=check_cancelled,
        )
        for j in range(len(batch)):
            translated[i + j] = (out[j] if j < len(out) else "").strip()
        if callable(on_batch):
            on_batch(i, translated[i : i + len(batch)], total)
    return translated
