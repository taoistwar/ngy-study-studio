"""文件管理接口的请求/响应模型。"""

from typing import List, Optional

from pydantic import BaseModel, Field


class SplitRequest(BaseModel):
    max_duration: float = 300.0
    snap_search_sec: float = Field(
        2.5,
        ge=0,
        le=15,
        description="达到单段上限时，向前最多回搜该秒数以对齐较低能量（停顿）；0 表示在上限处硬切",
    )


class ConvertRequest(BaseModel):
    target_format: str
    bitrate: str = "192k"


class TrimRequest(BaseModel):
    start_time: float  # Start time in seconds
    end_time: float  # End time in seconds


class PaginatedResponse(BaseModel):
    items: list
    total: int
    page: int
    page_size: int
    total_pages: int


class FolderCreateRequest(BaseModel):
    name: str
    parent_id: Optional[str] = None


class FolderUpdateRequest(BaseModel):
    name: str


class FolderMoveParentRequest(BaseModel):
    parent_id: Optional[str] = None  # None for root


class FolderMoveRequest(BaseModel):
    folder_id: Optional[str] = None  # None for root


class TranslateRequest(BaseModel):
    provider_id: str
    model_id: str
    source_language: str  # 源语言代码，如 zh、en
    target_languages: List[str]  # 单元素列表，即仅一个目标语言
    bilingual: bool = False  # 是否生成双语字幕（源语言 + 目标语言）


class FolderResponse(BaseModel):
    id: str
    name: str
    parent_id: Optional[str] = None
    created_at: str


class FileUpdateRequest(BaseModel):
    """Request body for updating file metadata (e.g. description)."""

    description: Optional[str] = None


class BatchDeleteRequest(BaseModel):
    file_ids: list[str]


class BatchMoveRequest(BaseModel):
    file_ids: list[str]
    folder_id: Optional[str] = None  # None for root


class SetParentRequest(BaseModel):
    """把文件挂到某个文件下面（成为它的子文件）；parent_id 为 None 表示解除子文件关系。"""

    parent_id: Optional[str] = None

