"""语言版本的接口返回结构。"""


def version_to_item(v) -> dict:
    """语言版本记录转接口返回结构（课节列表也复用）。"""
    return {
        "id": v.id,
        "lesson_id": v.lesson_id,
        "language": v.language,
        "subtitle_file_ids": v.subtitle_file_ids,
        "lyrics_file_ids": v.lyrics_file_ids,
        "dub_file_ids": v.dub_file_ids,
        "created_at": v.created_at,
    }
