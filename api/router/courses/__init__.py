"""课程体系 API：课程（一门课）、章节、课节，按职责拆成子模块。

子路由统一挂在 /api/courses 前缀、courses 标签下；包含顺序即路由匹配顺序，
课程 → 章节 → 课节，与拆分前单文件里的定义顺序一致。
"""

from fastapi import APIRouter

from . import chapters, courses, lessons

# 路由前缀在 include 时给：课程列表的路径是空串，父 router 带前缀时会被判成
# 「prefix 与 path 同时为空」而报错
PREFIX = "/api/courses"

router = APIRouter(tags=["courses"])
router.include_router(courses.router, prefix=PREFIX)
router.include_router(chapters.router, prefix=PREFIX)
router.include_router(lessons.router, prefix=PREFIX)

__all__ = ["router"]
