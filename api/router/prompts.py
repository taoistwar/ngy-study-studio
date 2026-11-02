"""
提示词模板接口。

所有登录账号都可以查看（便于理解解读口径），但只有超级管理员能改：
需求里系统管理员「不能修改提示词模板」。
"""

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from api.auth import require_permission
from api.db.accounts import UserRecord
from api.db.file_manager import get_db
from api.prompts import (
    BUILTIN,
    TEMPLATE_KEY_LABELS,
    TEMPLATE_KEYS,
    TEMPLATE_LANGUAGES,
    ensure_templates,
    template_to_dict,
)

router = APIRouter(prefix="/api/prompts", tags=["prompts"])


class UpdatePromptRequest(BaseModel):
    content: str
    title: Optional[str] = None


def _validate(key: str, language: str) -> None:
    if key not in TEMPLATE_KEYS:
        raise HTTPException(status_code=400, detail="模板用途无效")
    if language not in TEMPLATE_LANGUAGES:
        raise HTTPException(status_code=400, detail="模板语言无效")


@router.get("")
async def list_prompts(_: UserRecord = Depends(require_permission("view"))):
    """All templates with placeholder hints for the editor."""
    db = get_db()
    ensure_templates(db)
    return {"templates": [template_to_dict(r) for r in db.list_prompt_templates()]}


@router.put("/{key}/{language}")
async def save_prompt(
    key: str,
    language: str,
    req: UpdatePromptRequest,
    user: UserRecord = Depends(require_permission("edit_prompt")),
):
    """Overwrite one template; only 超级管理员 reaches here."""
    _validate(key, language)
    content = (req.content or "").strip()
    if not content:
        raise HTTPException(status_code=400, detail="模板内容不能为空")
    title = (req.title or "").strip() or (
        f"{TEMPLATE_KEY_LABELS[key]} · {'中文' if language == 'zh' else 'English'}"
    )
    record = get_db().save_prompt_template(
        key=key,
        language=language,
        title=title,
        content=content,
        updated_by=user.username,
    )
    return template_to_dict(record)


@router.post("/{key}/{language}/reset")
async def reset_prompt(
    key: str,
    language: str,
    user: UserRecord = Depends(require_permission("edit_prompt")),
):
    """Restore the built-in text of one template."""
    _validate(key, language)
    builtin = BUILTIN.get((key, language))
    if not builtin:
        raise HTTPException(status_code=404, detail="该语言没有内置模板")
    record = get_db().save_prompt_template(
        key=key,
        language=language,
        title=f"{TEMPLATE_KEY_LABELS[key]} · {'中文' if language == 'zh' else 'English'}",
        content=builtin,
        updated_by=user.username,
    )
    return template_to_dict(record)
