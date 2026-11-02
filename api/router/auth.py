"""
登录、当前账号与改密接口。

登录成功后返回一次明文 token，前端后续请求带 ``Authorization: Bearer <token>``；
服务端只存 token 散列，退出登录即删会话。
"""

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from api.auth import (
    PASSWORD_MIN_LENGTH,
    PERMISSION_LABELS,
    ROLE_LABELS,
    ROLE_ORDER,
    ROLE_SUPERADMIN,
    extract_bearer_token,
    get_current_user,
    hash_password,
    hash_token,
    new_session_token,
    role_permissions,
    session_expiry,
    user_public_dict,
    verify_password,
)
from api.db.accounts import UserRecord
from api.db.file_manager import get_db
from api.languages import normalize_code

router = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginRequest(BaseModel):
    username: str
    password: str


class ChangePasswordRequest(BaseModel):
    old_password: str
    new_password: str


class UpdateProfileRequest(BaseModel):
    display_name: Optional[str] = None
    default_language: Optional[str] = None


@router.post("/login")
async def login(req: LoginRequest):
    """Verify credentials and open a session."""
    username = (req.username or "").strip()
    if not username or not req.password:
        raise HTTPException(status_code=400, detail="请输入用户名和密码")
    db = get_db()
    user = db.get_user_by_username(username)
    if not user or not verify_password(req.password, user.password_salt, user.password_hash):
        raise HTTPException(status_code=401, detail="用户名或密码不正确")
    if not user.enabled:
        raise HTTPException(status_code=403, detail="账号已被禁用，请联系管理员")

    token, token_hash = new_session_token()
    db.create_user_session(user.id, token_hash, session_expiry())
    db.touch_user_login(user.id)
    user = db.get_user(user.id) or user
    return {"token": token, "user": user_public_dict(user)}


@router.get("/me")
async def get_me(user: UserRecord = Depends(get_current_user)):
    """Current account with the permission list the UI should honour."""
    return {"user": user_public_dict(user)}


@router.post("/logout")
async def logout(request: Request):
    """Revoke the current session (idempotent)."""
    token = extract_bearer_token(request)
    if token:
        get_db().delete_user_session(hash_token(token))
    return {"ok": True}


@router.patch("/password")
async def change_password(
    req: ChangePasswordRequest, request: Request, user: UserRecord = Depends(get_current_user)
):
    """Change own password; all sessions are revoked and a new token is issued."""
    if not verify_password(req.old_password, user.password_salt, user.password_hash):
        raise HTTPException(status_code=400, detail="原密码不正确")
    if len(req.new_password or "") < PASSWORD_MIN_LENGTH:
        raise HTTPException(
            status_code=400, detail=f"新密码至少 {PASSWORD_MIN_LENGTH} 位"
        )
    new_hash, new_salt = hash_password(req.new_password)
    db = get_db()
    db.update_user(user.id, password_hash=new_hash, password_salt=new_salt)
    db.delete_user_sessions(user.id)

    token, token_hash = new_session_token()
    db.create_user_session(user.id, token_hash, session_expiry())
    refreshed = db.get_user(user.id) or user
    return {"token": token, "user": user_public_dict(refreshed)}


@router.patch("/me")
async def update_profile(
    req: UpdateProfileRequest, user: UserRecord = Depends(get_current_user)
):
    """Update own display name / default language (默认语言用于国际化与提问作答）。"""
    changes = {}
    if req.display_name is not None:
        changes["display_name"] = req.display_name.strip()
    if req.default_language is not None:
        changes["default_language"] = normalize_code(req.default_language) or "zh"
    if not changes:
        raise HTTPException(status_code=400, detail="没有需要更新的字段")
    updated = get_db().update_user(user.id, **changes)
    if not updated:
        raise HTTPException(status_code=404, detail="账号不存在")
    return {"user": user_public_dict(updated)}


@router.get("/meta")
async def auth_meta(_: UserRecord = Depends(get_current_user)):
    """角色 / 权限 / 语言的静态元数据，前端用它渲染下拉框和只读提示。"""
    return {
        "roles": [
            {
                "value": role,
                "label": ROLE_LABELS[role],
                "permissions": role_permissions(role),
            }
            for role in ROLE_ORDER
        ],
        "permissions": [
            {"value": perm, "label": label} for perm, label in PERMISSION_LABELS.items()
        ],
        "superadmin_role": ROLE_SUPERADMIN,
    }
