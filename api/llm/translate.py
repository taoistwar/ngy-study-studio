"""
字幕/歌词整句翻译。

文件翻译（``/api/files/{id}/translate``）与课节语言版本共用这一套提示词与批处理，
避免两处翻译口径不一致；调用方拿到的是与输入等长的译文列表（缺行补空）。
"""

import json
import re
import unicodedata
from typing import Callable, List, Optional, Tuple

from api.languages import prompt_name
from api.llm.client import chat_with_provider

# 一批送多少句给大模型：一次多带几句能明显减少请求次数，太多又容易漏行，
# 所以句数与字数都设上限，先到先切
BATCH_MAX_LINES = 50
BATCH_MAX_CHARS = 1500
# 旧口径的固定句数分批，保留给仍按固定大小循环的调用方
TRANSLATE_BATCH_SIZE = 12

# 输出包含「序号 + 原文 + 译文」，约是输入的两三倍；固定 4096 会让长批末尾被截断
_MIN_MAX_TOKENS = 2048
_MAX_MAX_TOKENS = 8192

# 纯占位行（音符、音效标记）本来就不该有译文，空结果不算漏译
_PLACEHOLDER_RE = re.compile(
    r"^[\s\[\(（]*(music|applause|instrumental|laugh|音乐|掌声|伴奏)[\s\]\)）]*$",
    re.IGNORECASE,
)
_WORD_RE = re.compile(r"[0-9A-Za-z\u3400-\u9fff]")


def is_translatable(text: str) -> bool:
    """Return False for blank, punctuation-only or sound-effect placeholder lines."""
    value = (text or "").strip()
    if not value or _PLACEHOLDER_RE.match(value):
        return False
    return bool(_WORD_RE.search(value))


def plan_batches(
    items: List[dict],
    max_lines: int = BATCH_MAX_LINES,
    max_chars: int = BATCH_MAX_CHARS,
) -> List[tuple]:
    """按「句数 + 字数」把带 ``text`` 的句子切成批，返回 [(起始下标, 这一批), ...]。

    一批对应一次大模型请求：581 句按 12 句一批要 49 次，按这条规则只要十来次。
    """
    batches: List[tuple] = []
    start = 0
    chars = 0
    for index, item in enumerate(items):
        length = len(item.get("text") or "")
        size = index - start
        if size >= max_lines or (size and chars + length > max_chars):
            batches.append((start, items[start:index]))
            start = index
            chars = 0
        chars += length
    if start < len(items):
        batches.append((start, items[start:]))
    return batches


def _strip_output_wrappers(result: str) -> str:
    """去掉思考块、Markdown 代码围栏，并把简单 JSON 包裹还原成逐行文本。"""
    text = re.sub(r"<think>.*?</think>", "", result or "", flags=re.DOTALL | re.IGNORECASE)
    text = re.sub(r"<think>.*$", "", text, flags=re.DOTALL | re.IGNORECASE).strip()
    if text.startswith("```"):
        text = re.sub(r"^```[^\n]*\n", "", text)
        text = re.sub(r"\n```\s*$", "", text).strip()
    if text.startswith("{"):
        try:
            data = json.loads(text)
        except (ValueError, TypeError):
            pass
        else:
            for value in data.values():
                if isinstance(value, list) and all(isinstance(v, str) for v in value):
                    return "\n".join(value)
    return text


def _normalize_source(text: str) -> str:
    """原文逐字校验前做轻微归一化，容忍模型把省略号/空白写成另一种形式。"""
    value = unicodedata.normalize("NFKC", text or "").strip()
    value = value.replace("…", "...")
    return re.sub(r"\s+", " ", value)


def _split_fields(raw: str) -> Optional[Tuple[List[str], str]]:
    """把一行拆成字段；支持制表符与「 | 」两种分隔，返回 (字段, 分隔符)。"""
    if "\t" in raw:
        return [part.strip() for part in raw.split("\t")], "\t"
    if " | " in raw:
        return [part.strip() for part in raw.split(" | ")], " | "
    return None


def _index_from_field(field: str, index_lookup: dict) -> int:
    """把模型输出的全局编号换算成批内序号（1 起），编号不在本批返回 0。"""
    # 编号是文件内全局序号，长文件会超过 9999，所以按 4 位以上匹配
    match = re.match(r"^\s*(\d{4,})\s*$", field)
    if not match:
        return 0
    return index_lookup.get(int(match.group(1)), 0)


def _has_aligned_shape(out_lines: List[str]) -> bool:
    """输出里出现过「四位序号 + 原文 + 译文」三段式行。"""
    for line in out_lines:
        fields = _split_fields(line)
        if fields and len(fields[0]) >= 3 and re.match(r"^\s*\d{4,}\s*$", fields[0][0]):
            return True
    return False


def translate_lines(
    provider,
    model_id: str,
    lang_code: str,
    line_texts: List[str],
    cancel_check: Optional[Callable[[], None]] = None,
    start_index: int = 1,
    indexes: Optional[List[int]] = None,
) -> List[str]:
    """Translate a batch of subtitle/lyrics lines, padded/truncated to input length.

    输出要求带「序号 + 原文 + 译文」，并校验原文列与输入逐字一致：
    模型漏行、并句或重新编号时，对不上的行直接留空交给调用方补翻，
    而不是把后面的译文错配到前面的句子上。补请求可通过 ``start_index``
    沿用原批的全局编号，避免模型沿用它时整批判越界。
    """
    lang_label = prompt_name(lang_code)
    global_ids = indexes if indexes is not None else [
        start_index + i for i in range(len(line_texts))
    ]
    index_lookup = {gid: i + 1 for i, gid in enumerate(global_ids)}
    input_block = "\n".join(
        f"{gid:04d}\t{text}" for gid, text in zip(global_ids, line_texts)
    )
    user_content = f"""你是一名专业翻译。将以下歌词/字幕句子翻译成{lang_label}。
要求：每行输出三段，用制表符分隔——四位序号、原文、译文，例如「0001\\t所以你看，\\tSo you see,」。
原文列必须原样照抄输入，不要改写；序号与输入一一对应，不要合并或增删行，不要输出时间戳或任何解释。

输入（每行一句）：
{input_block}"""
    result = chat_with_provider(
        provider,
        model_id,
        [{"role": "user", "content": user_content}],
        max_tokens=min(_MAX_MAX_TOKENS, max(_MIN_MAX_TOKENS, len(input_block) * 3 + 256)),
        temperature=0.3,
        timeout=300.0,
        cancel_check=cancel_check,
    )
    out_lines = [
        s.strip() for s in _strip_output_wrappers(result).strip().split("\n") if s.strip()
    ]
    aligned = _parse_aligned_lines(out_lines, line_texts, start_index, index_lookup)
    if aligned:
        return [aligned.get(i + 1, "") for i in range(len(line_texts))]

    # 模型确实按三段式回答了，但原文全对不上（并句/改写/重编号）：
    # 不能退到按行对齐，否则原文、JSON 片段会被当成译文写进字幕
    if _has_aligned_shape(out_lines):
        return [""] * len(line_texts)

    numbered = _parse_numbered_lines(out_lines, len(line_texts), start_index, index_lookup)
    if numbered:
        return [numbered.get(i + 1, "") for i in range(len(line_texts))]
    # 完全没带序号：只有行数恰好相等时才按行对齐，否则整批留空交给调用方补翻
    if len(out_lines) == len(line_texts):
        return out_lines
    return [""] * len(line_texts)


def _parse_aligned_lines(
    out_lines: List[str],
    line_texts: List[str],
    start_index: int = 1,
    index_lookup: Optional[dict] = None,
) -> dict:
    """解析「序号\\t原文\\t译文」，只保留原文与输入一致的行（防止并句/重编号错配）。"""
    lookup = index_lookup or {start_index + i: i + 1 for i in range(len(line_texts))}
    aligned = {}
    for raw in out_lines:
        fields = _split_fields(raw)
        if not fields:
            continue
        parts, sep = fields
        if len(parts) < 3:
            continue
        index = _index_from_field(parts[0], lookup)
        if not index:
            continue
        if _normalize_source(parts[1]) != _normalize_source(line_texts[index - 1]):
            # 原文对不上：这行不可信，留空让调用方补翻
            continue
        if index in aligned:
            continue  # 重复序号保留首次结果，避免后写覆盖导致错配
        aligned[index] = sep.join(parts[2:]).strip()
    return aligned


def _parse_numbered_lines(
    out_lines: List[str],
    expected: int,
    start_index: int = 1,
    index_lookup: Optional[dict] = None,
) -> dict:
    """把「0001\\t译文」形式的行解析成 {序号: 译文}；序号超出本批范围的不算。"""
    lookup = index_lookup or {start_index + i: i + 1 for i in range(expected)}
    numbered = {}
    for raw in out_lines:
        match = re.match(r"^\s*(\d{4,})[\s\t\.、:：\)|\]]*(.*)$", raw)
        if not match:
            continue
        index = lookup.get(int(match.group(1)), 0)
        if not 1 <= index <= expected:
            continue
        tail = match.group(2).strip()
        # 三段式输出但原文校验没过时，只取最后一列，别把原文混进译文；
        # 只有整行确实是三列以上才丢首列，避免译文里的「 | 」被当成列分隔符截断
        if raw.count("\t") >= 2 or raw.count(" | ") >= 2:
            fields = _split_fields(tail)
            if fields and len(fields[0]) >= 2:
                tail = fields[1].join(fields[0][1:]).strip()
        if index not in numbered:
            numbered[index] = tail
    return numbered
