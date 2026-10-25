# 语言取值统一用语言代码，语言名只留在 TTS 边界

改动前语言有三套写法：课程/课节/TTS 请求用语言名（`Chinese`），翻译提示词用代码（`zh`/`en`），前端两套常量（课程语言含粤语/俄语无西语，转换语言含西语无粤语/俄语）。决议：**语言代码**是系统内唯一取值，入库、接口、任务 payload、语言版本都用 `zh`/`en`/`ja` 这类代码；语言名只出现在两处边界——TTS 模型调用（模型只认 `Chinese`）和翻译提示词（要「简体中文」而不是 `zh`）。

单一映射表落在 `api/languages.py`（code / name / label / prompt_name / convertible），`courses`、`files`、`tts`、`asr` 都从它派生；`_migrate_language_codes` 把存量 `courses.language`、`course_lessons.language`、`lesson_language_versions.language` 从语言名改写成代码，幂等。

## Considered Options

- **保持语言名是唯一取值，代码只做提示词映射**：不用迁移数据、不动 TTS 调用，改动最小；但翻译、提示词、前端选项都要做 name→code 转换，三套列表仍然分裂，新增语言要改三处。
- **维持三套、只在映射模块里加注释**：零风险，但下一次加语言照样漏。
- **按语言复制课节记录**（一节课 × 一种语言一条记录）：能让语言版本变成课节主键的一部分，但课节 id 随语言变，章节树计数、解读记录、离线任务引用全部要改（已在 ADR 0002 否掉）。

## Consequences

- 存量数据被改写（`Chinese` → `zh`），老客户端/老任务 payload 里的语言名仍可用：`normalize_code` 接受两者，`to_tts_name` 对未知值原样透传（`Auto` 这类模型哨兵值不受影响）。
- 识别历史也按代码落库，界面用 `LANGUAGE_OPTIONS` 映射回中文名；旧历史里的语言名原样展示，不做二次迁移。
- 前端不维护语言表：`GET /api/languages` 下发 code/label 与 `course`/`convertible` 两个开关，界面下拉与标签都从它派生，加载失败时回退显示语言代码。
- 语言代码同时是文件命名的后缀（`xxx_en_bilingual.srt`）与版本行的 `language` 列，三者靠同一张表保证一致。
