"""
账号、登录态与角色权限。

角色四档，权限点集中在本文件的 ``PERMISSIONS``：

| 权限点 | 普通 user | 高级 advanced | 系统管理员 admin | 超级管理员 superadmin |
| --- | --- | --- | --- | --- |
| view 查看 | ✓ | ✓ | ✓ | ✓ |
| ask 提问、删自己的提问 |  | ✓ | ✓ | ✓ |
| edit 改/删解读内容 |  |  | ✓ | ✓ |
| interpret 逐句/顺序解读、重新生成 |  |  | ✓ | ✓ |
| manage_users 管理用户 |  |  | ✓ | ✓ |
| edit_prompt 改提示词模板 |  |  |  | ✓ |

登录态是服务端会话：``users.password_hash`` 存 PBKDF2 散列，
``user_sessions.token_hash`` 存 token 的 SHA-256，明文 token 只回给客户端一次。
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import os
import secrets
from datetime import datetime, timedelta, timezone
from typing import Callable, Dict, List, Optional, Set

from fastapi import Depends, HTTPException, Request

from api.db.accounts import UserRecord
from api.db.file_manager import get_db

logger = logging.getLogger(__name__)

ROLE_USER = "user"
ROLE_ADVANCED = "advanced"
ROLE_ADMIN = "admin"
ROLE_SUPERADMIN = "superadmin"

ROLE_ORDER: tuple[str, ...] = (ROLE_USER, ROLE_ADVANCED, ROLE_ADMIN, ROLE_SUPERADMIN)

ROLE_LABELS: Dict[str, str] = {
    ROLE_USER: "普通用户",
    ROLE_ADVANCED: "高级用户",
    ROLE_ADMIN: "系统管理员",
    ROLE_SUPERADMIN: "超级管理员",
}

PERMISSION_LABELS: Dict[str, str] = {
    "view": "查看课程与解读",
    "ask": "向大模型提问",
    "edit": "修改/删除解读内容",
    "interpret": "逐句解读、顺序解读与重新生成",
    "manage_users": "管理用户",
    "edit_prompt": "修改提示词模板",
}

PERMISSIONS: Dict[str, Set[str]] = {
    ROLE_USER: {"view"},
    ROLE_ADVANCED: {"view", "ask"},
    ROLE_ADMIN: {"view", "ask", "edit", "interpret", "manage_users"},
    ROLE_SUPERADMIN: {"view", "ask", "edit", "interpret", "manage_users", "edit_prompt"},
}

# PBKDF2 迭代次数：本地单机应用，十几万次足够，登录耗时仍在几十毫秒级
PBKDF2_ITERATIONS = 120_000
SESSION_TTL = timedelta(days=7)

USERNAME_MIN_LENGTH = 2
PASSWORD_MIN_LENGTH = 6


# ============== 口令与 token ==============


def hash_password(password: str, salt: Optional[str] = None) -> tuple[str, str]:
    """Return ``(hash, salt)`` for a plaintext password."""
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt.encode("utf-8"), PBKDF2_ITERATIONS
    ).hex()
    return digest, salt


def verify_password(password: str, salt: str, expected: str) -> bool:
    digest, _ = hash_password(password, salt)
    return hmac.compare_digest(digest, expected or "")


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def new_session_token() -> tuple[str, str]:
    """Return ``(plaintext_token, token_hash)``; only the hash is persisted."""
    token = secrets.token_urlsafe(32)
    return token, hash_token(token)


def session_expiry() -> str:
    return (datetime.now(timezone.utc) + SESSION_TTL).isoformat()


# ============== 角色与权限 ==============


def is_valid_role(role: str) -> bool:
    return role in PERMISSIONS


def role_permissions(role: str) -> List[str]:
    """Permissions of a role, in a stable display order."""
    granted = PERMISSIONS.get(role, set())
    return [perm for perm in PERMISSION_LABELS if perm in granted]


def has_permission(role: str, permission: str) -> bool:
    return permission in PERMISSIONS.get(role, set())


def user_public_dict(user: UserRecord) -> dict:
    """Session-safe user payload: never include password material."""
    return {
        "id": user.id,
        "username": user.username,
        "display_name": user.display_name or user.username,
        "role": user.role,
        "role_label": ROLE_LABELS.get(user.role, user.role),
        "default_language": user.default_language or "zh",
        "enabled": user.enabled,
        "created_at": user.created_at,
        "last_login_at": user.last_login_at,
        "permissions": role_permissions(user.role),
    }


# ============== 请求级认证 ==============


def extract_bearer_token(request: Request) -> Optional[str]:
    header = request.headers.get("authorization") or ""
    if header.lower().startswith("bearer "):
        token = header[7:].strip()
        return token or None
    return None


def resolve_user_from_request(request: Request) -> Optional[UserRecord]:
    """Look up the session user from the Authorization header (or the middleware cache)."""
    cached = getattr(request.state, "user", None)
    if isinstance(cached, UserRecord):
        return cached
    token = extract_bearer_token(request)
    if not token:
        return None
    user = get_db().get_user_by_session(hash_token(token))
    if user:
        request.state.user = user
    return user


def get_current_user(request: Request) -> UserRecord:
    """FastAPI dependency: 401 when there is no valid session."""
    user = resolve_user_from_request(request)
    if not user:
        raise HTTPException(status_code=401, detail="未登录或登录已过期")
    return user


def require_permission(permission: str) -> Callable[..., UserRecord]:
    """Build a dependency that enforces one permission point."""

    def _dependency(user: UserRecord = Depends(get_current_user)) -> UserRecord:
        if not has_permission(user.role, permission):
            label = PERMISSION_LABELS.get(permission, permission)
            raise HTTPException(
                status_code=403,
                detail=f"当前账号（{ROLE_LABELS.get(user.role, user.role)}）没有「{label}」权限",
            )
        return user

    return _dependency


def require_roles(*roles: str) -> Callable[..., UserRecord]:
    """Build a dependency that allows only the given roles."""

    def _dependency(user: UserRecord = Depends(get_current_user)) -> UserRecord:
        if user.role not in roles:
            raise HTTPException(status_code=403, detail="当前账号没有权限执行该操作")
        return user

    return _dependency


# ============== 启动引导 ==============


def ensure_bootstrap_superadmin() -> None:
    """Create the first 超级管理员 when the user table is empty.

    账号可用 ``ADMIN_USERNAME`` / ``ADMIN_PASSWORD`` 覆盖；密码只写日志不写到界面，
    登录后请立即在账号菜单里改密。
    """
    db = get_db()
    if db.count_users() > 0:
        return
    username = (os.getenv("ADMIN_USERNAME") or "admin").strip() or "admin"
    password = os.getenv("ADMIN_PASSWORD") or "admin123"
    digest, salt = hash_password(password)
    db.create_user(
        username=username,
        password_hash=digest,
        password_salt=salt,
        role=ROLE_SUPERADMIN,
        display_name="超级管理员",
        default_language="zh",
    )
    logger.warning(
        "用户表为空，已创建初始超级管理员账号「%s」（默认密码「%s」），请登录后立即修改密码",
        username,
        password if not os.getenv("ADMIN_PASSWORD") else "见 ADMIN_PASSWORD",
    )


def purge_expired_sessions() -> None:
    try:
        get_db().purge_expired_sessions()
    except Exception:  # 清理失败不影响启动
        logger.exception("清理过期登录会话失败")
