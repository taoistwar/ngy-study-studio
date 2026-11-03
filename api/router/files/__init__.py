"""文件管理 API：列表、上传、编辑、字幕翻译与文件夹，按职责拆成子模块。

子路由统一挂在 /api/files 前缀、files 标签下；包含顺序即路由匹配顺序，
`""` 与 `/all-parents` 必须排在 `/{file_id}` 之前，否则会被动态段吃掉。
"""

from fastapi import APIRouter

from . import folders, listing, media, subtitles, upload

# 路由前缀在 include 时给：列表首页的路径是空串，父 router 带前缀时会被判成
# 「prefix 与 path 同时为空」而报错
PREFIX = "/api/files"

router = APIRouter(tags=["files"])
router.include_router(listing.router, prefix=PREFIX)
router.include_router(subtitles.router, prefix=PREFIX)
router.include_router(upload.router, prefix=PREFIX)
router.include_router(media.router, prefix=PREFIX)
router.include_router(folders.router, prefix=PREFIX)

__all__ = ["router"]
