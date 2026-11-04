"""课节语言版本：删除某个转换版本，以及「转换语言」的离线任务与接口。

课节 CRUD 在 ``router/courses``；这里只放与语言版本强相关的部分：
把课节媒体翻译成目标语言（可选配音）后写入对应语言版本。

按职责拆成子模块，本文件只负责组装 router 并重新导出，
离线任务处理器仍可用 ``from api.router.lesson_versions import _run_convert_job``。
"""

from fastapi import APIRouter

from . import convert, versions
from .convert_job import _run_convert_job
from .records import version_to_item

router = APIRouter(prefix="/api/courses", tags=["courses"])
router.include_router(versions.router)
router.include_router(convert.router)

__all__ = ["router", "version_to_item", "_run_convert_job"]
