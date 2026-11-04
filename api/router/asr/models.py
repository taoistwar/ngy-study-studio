"""ASR 接口的请求/响应模型。"""

from pydantic import BaseModel


class RecognizeRequest(BaseModel):
    model_name: str = "Qwen3-ASR-1.7B"
    max_split_duration: int | None = None
    generate_lyrics: bool = False
    generate_subtitle: bool = False
    generate_text: bool = False
    priority: int = 0


class ASRResult(BaseModel):
    id: str
    file_id: str
    text: str
    model_name: str
    language: str | None
    source_type: str
    created_at: str
