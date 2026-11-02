"""
用户管理接口（系统管理员 / 超级管理员）。

权限收口在 ``manage_users``；再叠两条业务规则：只有超级管理员能动超级管理员账号，
不能删除或停用自己，且系统里至少保留一个超级管理员。
"""

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from api.auth import (
    PASSWORD_MIN_LENGTH,
    ROLE_SUPERADMIN,
    ROLE_USER,
    USERNAME_MIN_LENGTH,
    hash_password,
    is_valid_role,
    require_permission,
    user_public_dict,
)
from api.db.accounts import UserRecord
from api.db.file_manager import get_db
from api.languages import normalize_code

router = APIRouter(prefix="/api/users", tags=["users"])


class CreateUserRequest(BaseModel):
    username: str
    password: str
    role: str = ROLE_USER
    display_name: str = ""
    default_language: str = "zh"


class UpdateUserRequest(BaseModel):
    display_name: Optional[str] = None
    role: Optional[str] = None
    default_language: Optional[str] = None
    enabled: Optional[bool] = None
    password: Optional[str] = None


def _assert_can_manage(actor: UserRecord, target: UserRecord) -> None:
    if target.role == ROLE_SUPERADMIN and actor.role != ROLE_SUPERADMIN:
        raise HTTPException(status_code=403, detail="只有超级管理员可以管理超级管理员账号")


def _superadmin_count() -> int:
    return sum(1 for u in get_db().list_users() if u.role == ROLE_SUPERADMIN)


@router.get("")
async def list_users(actor: UserRecord = Depends(require_permission("manage_users"))):
    """All accounts (no password material)."""
    users = get_db().list_users()
    return {"users": [user_public_dict(u) for u in users], "current_user_id": actor.id}


@router.post("")
async def create_user(
    req: CreateUserRequest, actor: UserRecord = Depends(require_permission("manage_users"))
):
    """Create one account."""
    username = (req.username or "").strip()
    if len(username) < USERNAME_MIN_LENGTH:
        raise HTTPException(
            status_code=400, detail=f"用户名至少 {USERNAME_MIN_LENGTH} 个字符"
        )
    if len(req.password or "") < PASSWORD_MIN_LENGTH:
        raise HTTPException(
            status_code=400, detail=f"密码至少 {PASSWORD_MIN_LENGTH} 位"
        )
    if not is_valid_role(req.role):
        raise HTTPException(status_code=400, detail="角色取值无效")
    if req.role == ROLE_SUPERADMIN and actor.role != ROLE_SUPERADMIN:
        raise HTTPException(status_code=403, detail="只有超级管理员可以创建超级管理员")

    db = get_db()
    if db.get_user_by_username(username):
        raise HTTPException(status_code=400, detail="用户名已存在")
    digest, salt = hash_password(req.password)
    user = db.create_user(
        username=username,
        password_hash=digest,
        password_salt=salt,
        role=req.role,
        display_name=(req.display_name or "").strip() or username,
        default_language=normalize_code(req.default_language) or "zh",
    )
    return user_public_dict(user)


@router.patch("/{user_id}")
async def update_user(
    user_id: str,
    req: UpdateUserRequest,
    actor: UserRecord = Depends(require_permission("manage_users")),
):
    """Update role / 默认语言 / 启用状态 / 密码（密码只能由管理员重置）。"""
    db = get_db()
    target = db.get_user(user_id)
    if not target:
        raise HTTPException(status_code=404, detail="账号不存在")
    _assert_can_manage(actor, target)

    changes: dict = {}
    if req.display_name is not None:
        changes["display_name"] = req.display_name.strip()
    if req.role is not None and req.role != target.role:
        if not is_valid_role(req.role):
            raise HTTPException(status_code=400, detail="角色取值无效")
        if req.role == ROLE_SUPERADMIN and actor.role != ROLE_SUPERADMIN:
            raise HTTPException(status_code=403, detail="只有超级管理员可以授予超级管理员")
        if target.id == actor.id:
            raise HTTPException(status_code=400, detail="不能修改自己的角色")
        if target.role == ROLE_SUPERADMIN and _superadmin_count() <= 1:
            raise HTTPException(status_code=400, detail="系统至少保留一个超级管理员")
        changes["role"] = req.role
    if req.default_language is not None:
        changes["default_language"] = normalize_code(req.default_language) or "zh"
    if req.enabled is not None:
        if target.id == actor.id and not req.enabled:
            raise HTTPException(status_code=400, detail="不能停用当前登录的账号")
        if not req.enabled and target.role == ROLE_SUPERADMIN and _superadmin_count() <= 1:
            raise HTTPException(status_code=400, detail="系统至少保留一个超级管理员")
        changes["enabled"] = req.enabled
    if req.password is not None:
        if len(req.password) < PASSWORD_MIN_LENGTH:
            raise HTTPException(
                status_code=400, detail=f"密码至少 {PASSWORD_MIN_LENGTH} 位"
            )
        if target.id == actor.id:
            raise HTTPException(status_code=400, detail="修改自己的密码请用「修改密码」")
        digest, salt = hash_password(req.password)
        changes["password_hash"] = digest
        changes["password_salt"] = salt

    if not changes:
        raise HTTPException(status_code=400, detail="没有需要更新的字段")
    updated = db.update_user(user_id, **changes)
    if not updated:
        raise HTTPException(status_code=404, detail="账号不存在")
    if "password_hash" in changes or changes.get("enabled") is False:
        # 改密或停用后强制下线，避免旧 token 继续可用
        db.delete_user_sessions(user_id)
    return user_public_dict(updated)


@router.delete("/{user_id}")
async def delete_user(
    user_id: str, actor: UserRecord = Depends(require_permission("manage_users"))
):
    """Delete one account (never your own, never the last superadmin)."""
    db = get_db()
    target = db.get_user(user_id)
    if not target:
        raise HTTPException(status_code=404, detail="账号不存在")
    _assert_can_manage(actor, target)
    if target.id == actor.id:
        raise HTTPException(status_code=400, detail="不能删除当前登录的账号")
    if target.role == ROLE_SUPERADMIN and _superadmin_count() <= 1:
        raise HTTPException(status_code=400, detail="系统至少保留一个超级管理员")
    db.delete_user(user_id)
    return {"ok": True}
