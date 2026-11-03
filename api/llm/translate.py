"""
字幕/歌词整句翻译。

文件翻译（``/api/files/{id}/translate``）与课节语言版本共用这一套提示词与批处理，
避免两处翻译口径不一致；调用方拿到的是与输入等长的译文列表（缺行补空）。
"""

import re
from typing import Callable, List, Optional

from api.languages import prompt_name
from api.llm.client import chat_with_provider

# 一批送多少句给大模型：一次多带几句能明显减少请求次数，太多又容易漏行，
# 所以句数与字数都设上限，先到先切
BATCH_MAX_LINES = 50
BATCH_MAX_CHARS = 1500
# 旧口径的固定句数分批，保留给仍按固定大小循环的调用方
TRANSLATE_BATCH_SIZE = 12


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


def translate_lines(
    provider,
    model_id: str,
    lang_code: str,
    line_texts: List[str],
    cancel_check: Optional[Callable[[], None]] = None,
) -> List[str]:
    """Translate a batch of subtitle/lyrics lines, padded/truncated to input length.

    输入输出都带四位序号，译文按序号回填：模型少返回几行（尤其在中间漏行）时，
    只会留下空句交给调用方补翻，不会把后面的译文错配到前面的句子上。
    """
    lang_label = prompt_name(lang_code)
    input_block = "\n".join(f"{i + 1:04d}\t{text}" for i, text in enumerate(line_texts))
    user_content = f"""你是一名专业翻译。将以下歌词/字幕句子翻译成{lang_label}。
要求：输入每行以四位序号开头，输出也必须逐行带回同样的序号，格式为「0001\\t译文」；
序号与输入一一对应、顺序不变，不要合并或增删行，不要输出时间戳或任何解释。

输入（每行一句）：
{input_block}"""
    result = chat_with_provider(
        provider,
        model_id,
        [{"role": "user", "content": user_content}],
        max_tokens=4096,
        temperature=0.3,
        timeout=300.0,
        cancel_check=cancel_check,
    )
    # 去除大模型可能返回的 <think>...</think> 块
    result = re.sub(r"<think>.*?</think>", "", result, flags=re.DOTALL)
    out_lines = [s.strip() for s in result.strip().split("\n") if s.strip()]
    numbered = _parse_numbered_lines(out_lines, len(line_texts))
    if numbered:
        return [numbered.get(i + 1, "") for i in range(len(line_texts))]
    # 模型没按序号格式回答：退回按行对齐，仍由调用方判断译文覆盖率
    while len(out_lines) < len(line_texts):
        out_lines.append("")
    return out_lines[: len(line_texts)]


def _parse_numbered_lines(out_lines: List[str], expected: int) -> dict:
    """把「0001\\t译文」形式的行解析成 {序号: 译文}；序号超出本批范围的不算。"""
    numbered = {}
    for raw in out_lines:
        match = re.match(r"^(\d{4})[\s\t\.、:：]*(.*)$", raw)
        if not match:
            continue
        index = int(match.group(1))
        if 1 <= index <= expected:
            numbered[index] = match.group(2).strip()
    return numbered
