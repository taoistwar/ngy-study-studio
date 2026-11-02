# 语言版本落成 lesson_language_versions 表，不用文件名/metadata 约定

课节「转换」最初只把目标语言的字幕/歌词追加进 `course_lessons.subtitle_file_ids`，靠文件名后缀区分语言；而学习页/解读页只读列表第一个文件，转换产物等于孤儿文件。改为独立表 `lesson_language_versions(lesson_id, language, subtitle_file_ids, lyrics_file_ids, dub_file_ids)`，`(lesson_id, language)` 唯一。原始版本不额外加标记：`language` 等于课节语言（缺省取课程默认语言）的那一行即原始版本；`course_lessons` 上的字幕/歌词列表仍是原文列表，由 `_sync_original_version` 同步进原始版本行。转换写目标语言版本时整行覆盖，旧文件保留在文件库。

## Considered Options

- **文件名约定 + 文件 metadata 归版本**：不用建表，改动最小；但用户自己上传的字幕没有 `metadata.language`，语言版本无从判断，也无法表达「覆盖/删除某个版本」。这是本次被否掉的原方案。
- **按语言复制课节记录**（一节课 × 一种语言 = 一条 `course_lessons`）：能复用所有按课节查询的接口；但课节 id 会随语言变，章节树计数、解读记录、离线任务引用全要跟着改，等于换掉课节主键语义。
- **版本行只存单个 subtitle_file_id**：更贴「一个版本一套字幕」，但课节本身就是多媒体的（`media_file_ids` 是数组），装不下，最后还得回到数组。

## Consequences

- 同语言再次转换是覆盖那一行，不再向课节列表追加，避免同名文件越堆越多。
- 解读（`interpretation_items`）按语言版本隔离：items 的 `language` 记录所解读的版本，`sentence_index` 只在同版本内有效。切版本时整份解读一起切，提示词按版本语言选模板并强制用该语言输出（见 `api/prompts.py`），所以中文版出中文解读、英语版出英文解读。
- `dub_file_ids` 列现在无人写入，等配音接入再填；学习页的语言下拉只列「有字幕或歌词文件」的版本。
