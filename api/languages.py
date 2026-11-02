"""
语言单一映射表。

系统内（数据库、接口、任务 payload）一律用**语言代码**（zh/en/ja…），只有两个边界需要转换：
TTS 模型要求语言名（Chinese/English…），翻译提示词要求提示词里的语言名（简体中文/英语…）。
新增语言只改 ``LANGUAGES``，其它地方不要再写死语言取值。
"""

from dataclasses import dataclass
from typing import Optional, Tuple


@dataclass(frozen=True)
class Language:
    """One language: code is canonical, name/label/prompt_name are boundary values."""

    code: str  # 系统内唯一取值，入库与接口都用它
    name: str  # TTS 模型要求的语言名
    label: str  # 界面展示
    prompt_name: str  # 翻译提示词里的语言名
    convertible: bool = False  # 能否作为课节转换的目标语言
    course: bool = True  # 能否作为课程/课节/TTS 的语言选项


LANGUAGES: Tuple[Language, ...] = (
    Language("zh", "Chinese", "中文", "简体中文", True),
    # 繁体中文只作为界面语言与提问作答语言，不参与课程转换、也不送 TTS
    Language("zh-TW", "Traditional Chinese", "繁體中文", "繁體中文", False, False),
    Language("en", "English", "英语", "英语", True),
    Language("ja", "Japanese", "日语", "日语", True),
    Language("ko", "Korean", "韩语", "韩语", True),
    Language("yue", "Cantonese", "粤语", "粤语"),
    Language("de", "German", "德语", "德语", True),
    Language("fr", "French", "法语", "法语", True),
    Language("ru", "Russian", "俄语", "俄语"),
    # 西班牙语只作为转换目标（TTS 音色暂不覆盖）
    Language("es", "Spanish", "西班牙语", "西班牙语", True, False),
)

# 代码统一小写建索引：zh-TW 这类带地区的代码也要能被 get_language("zh-TW") 命中
_BY_CODE = {lang.code.lower(): lang for lang in LANGUAGES}
_BY_NAME = {lang.name.lower(): lang for lang in LANGUAGES}

# 可选的转换目标语言代码，接口校验用
CONVERTIBLE_CODES: Tuple[str, ...] = tuple(lang.code for lang in LANGUAGES if lang.convertible)


def get_language(value: Optional[str]) -> Optional[Language]:
    """Resolve a language by code (zh) or model name (Chinese); None when unknown."""
    if not value:
        return None
    key = str(value).strip().lower()
    return _BY_CODE.get(key) or _BY_NAME.get(key)


def normalize_code(value: Optional[str]) -> Optional[str]:
    """Convert a 语言名/代码 to the canonical code; unknown values pass through unchanged."""
    if not value:
        return value
    lang = get_language(value)
    return lang.code if lang else value


def to_tts_name(value: Optional[str], default: str = "Chinese") -> str:
    """语言代码 → TTS 模型要求的语言名；已是语言名或未知值时原样返回。"""
    lang = get_language(value)
    if lang:
        return lang.name
    return value or default


def prompt_name(value: str) -> str:
    """语言代码 → 翻译提示词里的语言名（简体中文/英语…）。"""
    lang = get_language(value)
    return lang.prompt_name if lang else value


def label(value: str) -> str:
    """语言代码 → 界面展示文案（中文/英语…）。"""
    lang = get_language(value)
    return lang.label if lang else value
