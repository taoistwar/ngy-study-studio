"""
语言目录接口。

界面上的语言下拉统一从这里取，避免前端再维护一份语言表；新增语言只改
``api/languages.py`` 的 ``LANGUAGES``。
"""

from fastapi import APIRouter

from api.languages import LANGUAGES

router = APIRouter(prefix="/api/languages", tags=["languages"])


@router.get("")
async def list_languages():
    """List languages: ``code`` is canonical, ``label`` is for UI, flags pick the pickers."""
    return {
        "languages": [
            {
                "code": lang.code,
                "label": lang.label,
                "convertible": lang.convertible,
                "course": lang.course,
            }
            for lang in LANGUAGES
        ]
    }
