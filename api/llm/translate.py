"""
字幕/歌词整句翻译。

文件翻译（``/api/files/{id}/translate``）与课节语言版本共用这一套提示词与批处理，
避免两处翻译口径不一致；调用方拿到的是与输入等长的译文列表（缺行补空）。
"""

import re
from typing import Callable, List, Optional

from api.languages import prompt_name
from api.llm.client import chat_with_provider

# 一批送多少句给大模型：太多容易漏行，太少调用次数多、更慢
TRANSLATE_BATCH_SIZE = 12


def translate_lines(
    provider,
    model_id: str,
    lang_code: str,
    line_texts: List[str],
    cancel_check: Optional[Callable[[], None]] = None,
) -> List[str]:
    """Translate a batch of subtitle/lyrics lines, padded/truncated to input length."""
    lang_label = prompt_name(lang_code)
    input_block = "\n".join(line_texts)
    user_content = f"""你是一名专业翻译。将以下歌词/字幕句子翻译成{lang_label}。
要求：只输出翻译结果，每句一行，与输入顺序严格一致；不要输出序号、时间戳或任何解释。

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
    # 行数对不上时补空/截断，交给调用方判断译文覆盖率
    while len(out_lines) < len(line_texts):
        out_lines.append("")
    return out_lines[: len(line_texts)]
