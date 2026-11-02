"""
解读 / 提问提示词模板。

模板按语言分开存（``zh`` / ``en``），这样「中文版用中文解读、英语版用英文解读」
不需要在代码里拼条件分支：选模板 = 选输出语言。其它语言（日语、韩语…）沿用英文
模板，再追加一条强制的输出语言规则，避免模型自由发挥成中文或英文。

模板正文用 ``{占位符}`` 引用上下文，占位符清单见 ``PLACEHOLDERS``；
渲染时只替换已知占位符，模板里出现的其它花括号原样保留。
"""

from __future__ import annotations

from typing import Dict, List, Optional, Tuple

from api.languages import get_language, normalize_code, prompt_name
from api.db.prompt_templates import PromptTemplateRecord

# 模板用途：逐句解读 / 用户提问
TEMPLATE_KEYS: Tuple[str, ...] = ("interpret", "qa")

TEMPLATE_KEY_LABELS: Dict[str, str] = {
    "interpret": "逐句解读",
    "qa": "用户提问",
}

# 可编辑书写语言：中文版模板用中文写，英文版模板用英文写
TEMPLATE_LANGUAGES: Tuple[str, ...] = ("zh", "en")

PLACEHOLDERS: Dict[str, List[Tuple[str, str]]] = {
    "interpret": [
        ("course_name", "课程名称"),
        ("course_intro", "课程简介"),
        ("chapter_names", "所属章节（面包屑，可能为空）"),
        ("lesson_intro", "课节介绍"),
        ("version_language", "本次解读所用语言版本的语言名"),
        ("prev_text", "前文几句"),
        ("sentence_text", "待解读的句子"),
        ("next_text", "后文几句"),
    ],
    "qa": [
        ("course_name", "课程名称"),
        ("chapter_names", "所属章节"),
        ("lesson_intro", "课节介绍"),
        ("current_sentence", "当前讨论的句子"),
        ("question", "用户提问原文"),
        ("answer_language", "回答使用的语言名"),
    ],
}

BUILTIN: Dict[Tuple[str, str], str] = {
    ("interpret", "zh"): """课程：{course_name}
{course_intro}

所属章节：{chapter_names}

课节介绍：{lesson_intro}

请结合课程背景和上下文，解读下面这句话，并用{version_language}输出。

前文（前几句）：
{prev_text}

待解读的句子：
{sentence_text}

后文（后几句）：
{next_text}

请直接给出对「待解读的句子」的解读内容，不要重复整句。""",
    ("interpret", "en"): """Course: {course_name}
{course_intro}

Chapter: {chapter_names}

Lesson introduction: {lesson_intro}

Interpret the sentence below in the context of the course and the surrounding lines, and write the answer in {version_language}.

Previous lines:
{prev_text}

Sentence to interpret:
{sentence_text}

Following lines:
{next_text}

Return only the interpretation of the sentence; do not repeat the sentence itself.""",
    ("qa", "zh"): """课程：{course_name}
所属章节：{chapter_names}
课节介绍：{lesson_intro}
当前讨论的句子：{current_sentence}

学习者提问：{question}

请用{answer_language}简要回答，必要时结合课程上下文。""",
    ("qa", "en"): """Course: {course_name}
Chapter: {chapter_names}
Lesson introduction: {lesson_intro}
Current sentence: {current_sentence}

Learner question: {question}

Answer briefly in {answer_language}, using the course context when helpful.""",
}


def pick_template_language(target_language: Optional[str]) -> str:
    """中文（含繁体）版本用中文模板，其余一律用英文模板（再由强制规则锁定输出语言）。"""
    return "zh" if normalize_code(target_language) in ("zh", "zh-TW") else "en"


def language_name_for(target_language: Optional[str], template_language: str) -> str:
    """给模板填的语言名：中文模板用「简体中文」，英文模板用 English。"""
    lang = get_language(target_language)
    if not lang:
        return target_language or "the source language"
    return prompt_name(lang.code) if template_language == "zh" else lang.name


def forced_language_rule(target_language: Optional[str]) -> str:
    """强制输出语言，防止模型混用语言；非中英文时用英文声明，通用性最好。"""
    lang = get_language(target_language)
    if lang and lang.code == "zh":
        return "输出要求（强制）：只使用简体中文作答，不要混用其它语言。"
    if lang and lang.code == "zh-TW":
        return "輸出要求（強制）：只使用繁體中文作答，不要混用其它語言。"
    english = lang.name if lang else "the same language as the source text"
    return (
        f"Output requirement (mandatory): write the entire answer in {english} only. "
        "Do not switch to another language."
    )


def ensure_templates(db) -> None:
    """Seed missing built-in templates; never overwrite an edited one."""
    for key in TEMPLATE_KEYS:
        for language in TEMPLATE_LANGUAGES:
            content = BUILTIN.get((key, language))
            if not content:
                continue
            if db.get_prompt_template(key, language) is None:
                db.insert_prompt_template(
                    key=key,
                    language=language,
                    title=f"{TEMPLATE_KEY_LABELS[key]} · {'中文' if language == 'zh' else 'English'}",
                    content=content,
                    is_builtin=True,
                )


def get_template_content(
    db, key: str, target_language: Optional[str]
) -> Tuple[str, str]:
    """Return ``(content, template_language)`` for the language being answered in."""
    template_language = pick_template_language(target_language)
    record = db.get_prompt_template(key, template_language)
    content = (record.content if record else "") or BUILTIN.get((key, template_language), "")
    return content, template_language


def render_template(content: str, variables: Dict[str, str]) -> str:
    """Replace known ``{placeholders}``; unknown braces are left untouched."""
    text = content
    for name, value in variables.items():
        text = text.replace("{" + name + "}", value or "")
    return text.strip()


def build_interpret_prompt(
    db,
    target_language: Optional[str],
    *,
    course_name: str,
    course_intro: str,
    chapter_names: str,
    lesson_intro: str,
    prev_text: str,
    sentence_text: str,
    next_text: str,
) -> str:
    """逐句解读提示词：模板内容按语言版本选，末尾再钉一条强制语言规则。"""
    content, template_language = get_template_content(db, "interpret", target_language)
    body = render_template(
        content,
        {
            "course_name": course_name,
            "course_intro": course_intro or "",
            "chapter_names": chapter_names or ("（无）" if template_language == "zh" else "(none)"),
            "lesson_intro": lesson_intro or ("（无）" if template_language == "zh" else "(none)"),
            "version_language": language_name_for(target_language, template_language),
            "prev_text": prev_text or ("（无）" if template_language == "zh" else "(none)"),
            "sentence_text": sentence_text,
            "next_text": next_text or ("（无）" if template_language == "zh" else "(none)"),
        },
    )
    return f"{body}\n\n{forced_language_rule(target_language)}"


def build_qa_prompt(
    db,
    answer_language: Optional[str],
    *,
    course_name: str,
    chapter_names: str,
    lesson_intro: str,
    current_sentence: str,
    question: str,
) -> str:
    """用户提问提示词：回答语言默认取用户默认语言，同样强制只用该语言。"""
    content, template_language = get_template_content(db, "qa", answer_language)
    body = render_template(
        content,
        {
            "course_name": course_name,
            "chapter_names": chapter_names or ("（无）" if template_language == "zh" else "(none)"),
            "lesson_intro": lesson_intro or ("（无）" if template_language == "zh" else "(none)"),
            "current_sentence": current_sentence
            or ("（无）" if template_language == "zh" else "(none)"),
            "question": question,
            "answer_language": language_name_for(answer_language, template_language),
        },
    )
    return f"{body}\n\n{forced_language_rule(answer_language)}"


def template_to_dict(record: PromptTemplateRecord) -> dict:
    """API 输出：附带占位符说明，前端编辑页直接渲染提示。"""
    placeholders = PLACEHOLDERS.get(record.key, [])
    return {
        "id": record.id,
        "key": record.key,
        "key_label": TEMPLATE_KEY_LABELS.get(record.key, record.key),
        "language": record.language,
        "language_label": "中文" if record.language == "zh" else "English",
        "title": record.title,
        "content": record.content,
        "is_builtin": record.is_builtin,
        "updated_at": record.updated_at,
        "updated_by": record.updated_by,
        "placeholders": [{"name": name, "desc": desc} for name, desc in placeholders],
    }
