# AGENTS.md

本文件是 AI 编码助手在本仓库工作的约定。修改本文件时，同步更新对应章节。

## 必守规则

1. **每次任务处理完成后，自动执行 git 提交**（详见下方「Git 提交规则」），不需要再向用户确认。
2. 领域术语以 `CONTEXT.md` 为准：**课程 / 课节 / 章节 / 默认语言 / 语言版本**，别再用「课程集」。
3. 耗时的识别、合成、翻译、解读必须走离线任务队列，禁止在 router 里同步裸跑。
4. **单个源码文件不得超过约 700 行**，接近上限时先按职责拆分再改（详见「源码文件大小与拆分」）。

---

## 项目概览

Study Studio 是本地的多媒体学习应用：音频/视频做语音识别 → 生成识别文本、歌词、字幕，再做翻译、配音（TTS）、音色预览、课程管理。

| 层 | 技术 | 位置 |
| --- | --- | --- |
| 后端 | FastAPI，Python ≥ 3.11，**uv** 管理依赖 | `main.py`（端口 **7860**） |
| 前端 | React 18 + TS + Vite + antd 5 + zustand + HashRouter | `gui/`（dev 端口 **3011**） |
| 数据 | SQLite `data/asr_app.db`，**手写 SQL、无 ORM、无迁移框架** | `api/db/file_manager/`（按表拆分的 mixin 包） |
| 推理 | 本地 ASR（vLLM 流式）/ TTS 模型 | `api/asr/`、`api/tts/` |

## 启动与验证

```bash
uv run python main.py          # 后端 http://localhost:7860
uv run python main.py --reload # 开发用：改 .py 自动重载（日志/数据库写入不会触发）
cd gui && npm run dev          # 前端 http://localhost:3011
cd gui && npm run build        # 前端校验：tsc + vite build + electron tsc
uv run pytest -q               # 单元测试（tests/，纯函数 + 临时库，不碰模型与正式库）
uv run python scripts/verify.py  # 关键路径快速验证：后端冒烟 + pytest + tsc + ESLint + 打包
```

- `gui` 没有 Vite proxy，前端直连 `http://localhost:7860/api`（`gui/src/services/api/index.ts`）。Electron dev 载入 3000 端口，`npm run dev` 用 3011、`npm run electron:dev` 用 3000。
- 质量底线：`npm run typecheck`（tsc，**0 错误**）与 `npm run lint`（ESLint 扁平配置 `gui/eslint.config.js`，0 error、遗留 `exhaustive-deps` 仅告警）必须通过；提交前跑 `uv run python scripts/verify.py`（`--no-build` 可跳过打包）。
- ESLint 只开真实 bug 类规则（语法、未定义变量、`rules-of-hooks`）；`no-explicit-any`、`set-state-in-effect`、`immutability` 等存量噪音先关，逐步打开。
- `tests/` 是 pytest 单测套件（`uv run pytest`），只覆盖纯函数与临时库（翻译对齐/切批/防错配、配音时间格与混音、音色管理与预览参数、转换工程并发与版本写入、DB 幂等迁移），不加载模型、不碰 `data/` 正式库；新增易回归逻辑时同步补一条。
- `test/` 下仍是临时调试脚本，**不参与** pytest 套件。无 CI，`scripts/verify.py` 是唯一自动化门禁（已含 pytest 一步），其余以手工冒烟为准。
- 流式识别引擎**不做启动预热**，首个流式会话（WebSocket `start`）到来时才懒加载（约 2 分钟，走 `loading` 消息告知前端）；ASR 与 TTS 占同一张显卡、互斥，切换时会自动释放。

## 架构地图

```
main.py                    FastAPI app、lifespan、CORS、静态挂载、/media 流式接口
api/
├── config.py              唯一 .env 加载点；MODELS_DIR
├── telemetry.py           日志初始化 + OpenTelemetry tracing（本地 JSONL 导出、跨线程 Link）
├── router/                HTTP 层，11 个 APIRouter，统一 /api/<模块> 前缀
├── db/file_manager/       数据层包：records（记录/常量）+ manager（门面）+ 按表拆的 mixin
│                          + schema/migrations + audio_info/audio_format/audio_split 工具
├── app_settings.py        全局配置（app_settings 单行表，进程内缓存）
├── asr/                   ASR 引擎（__init__.py 同步、streaming.py vLLM 流式）
├── tts/                   合成与配音
├── llm/client.py          OpenAI 兼容客户端
├── gpu.py                 GPU 互斥锁 GPU_LOCK + 最近使用时间
├── gpu_idle.py            GPU 模型驻留策略：空闲卸载、启动按需预热
├── offline_task_manager.py  后台任务队列（SQLite 持久化，支持优先级/暂停）
├── offline_task_handlers.py 任务类型 → handler 注册表
├── media_merger/          音视频合并
└── utils/                 格式时长、MIME、CHUNK_SIZE
gui/src/
├── App.tsx                唯一路由表（无集中路由常量）
├── services/api/          唯一请求层：index.ts 汇总，按域拆成 files/asr/tts/courses/client …
├── pages/                 26 个页面（PascalCase 单文件）
├── components/            Layout、AudioPlayer；按页面域分包：course/、tts/、files/、
│                          filemanager/、history/、offline-asr/、merge/
├── stores/index.ts        zustand：useAppStore / useFileStore / useHistoryStore
└── types/index.ts         前端类型集中处
gui/electron/              main.ts + preload.ts，产物 dist-electron/，electron-builder 打包
scripts/verify.py          关键路径快速验证：后端导入/临时库冒烟 + pytest + 前端 tsc/ESLint/打包
tests/                     pytest 单测：翻译、配音、音色管理、转换工程、DB 幂等迁移
```

## 常见改动路径

**新增一个 API**

1. 在 `api/router/<模块>.py` 建 `router = APIRouter(prefix="/api/<连字符模块名>", tags=[...])`
2. 在 `api/router/__init__.py` 里 `from .<模块> import router as <模块>_router` 并加入 `__all__`
3. 在 `main.py` 的 `app.include_router(...)` 区注册
4. 前端在 `gui/src/services/api/<域>.ts` 增加 `<模块>Api` 对象，并在 `index.ts` 里 `export *`；涉及页面时在 `App.tsx` 加路由

请求体用**内联在该 router 里的 Pydantic `BaseModel`**，不要新建 models 目录。

**改数据结构**

只改 `api/db/file_manager/`：dataclass 记录进 `records.py`，建表进 `schema.py`（`_init_db`），SQL 按表放进对应 mixin（`files.py` / `folders.py` / `courses.py` / `lessons.py` …）。表结构变更新增 `_migrate_*` 幂等迁移（写进 `migrations.py`），参考已有的 `_migrate_course_schema`。

**加长任务**

在 `api/offline_task_handlers.py` 的 handler 注册表登记任务类型，由 `offline_task_manager` 统一排队执行，前端用离线任务页轮询。

## 观测

- 日志用标准库：`logger = logging.getLogger(__name__)`，禁止 `print`；格式里自动带 `trace=<trace_id> span=<span_id>`。
- 追踪走 `api/telemetry.py`：`get_tracer(__name__)` 建 span，`record_exception(exc)` 记异常；不要自己 new TracerProvider 或加导出器。
- 输出：日志 `logs/asr_app.log`（10MB×5），追踪 `logs/traces.jsonl`（50MB×3），两者都在 `.gitignore` 内。
- 开关：`OTEL_ENABLED=0` 关闭追踪；`OTEL_TRACE_CONSOLE=1` 把 span 打到控制台；`LOG_SQL=1` 才输出 SQL 明细。
- 慢任务排查：`jq -c 'select(.attributes["task.id"]=="<id>")' logs/traces.jsonl`，按 `trace_id` 再到 `asr_app.log` 里查同一链路的日志。
- 长任务跨线程只传 `traceparent`（`inject_trace_context` / `link_from_payload`），不要把请求的 context attach 到常驻 worker 线程。
- 单进程写文件：后端不要起多 worker；多进程时 trace 文件会交错。

## 编码约定

- 注释与用户可见文案用**中文**；docstring 用英文单行/Google 风格。
- 日志统一标准库 `logging`，追踪统一 `api/telemetry.py`，不要 `print`。
- 私有 helper 用前置下划线；Python 4 空格、前端 2 空格，跟随周边代码。
- 前端 import 一律用 `@/` 别名；页面 PascalCase，API 对象 camelCase；类型集中在 `types/index.ts`。
- 后端异常用 `HTTPException(status_code=..., detail=中文原因)`，已有全局处理器统一成 `{"detail": ...}`。
- 大量数据的列表用**表格 + 服务端搜索分页**，不要卡片网格全量加载。
- 不要新增依赖除非必要；新增时用 `uv add`（后端）/ `npm install`（前端），并说明理由。

## 源码文件大小与拆分

- 源码文件不能过大：大文件既难阅读也难修改，工具读一次就吃掉上下文。
- **单个源码文件不得超过约 700 行**。超过就按职责拆成子模块，不要继续往上堆：新增代码时如果目标文件已经接近这个上限，先拆再改。拆完后单独 `git commit`。
- 拆分沿用现有惯例：
  - `foo.py` 改成 `foo/__init__.py` 加若干 `foo/*.py`（测试同理，`test/tools/foo_test.py` 改成 `test/tools/foo/foo_test.py`）。
  - `__init__.py` 只放文档、导入和对外导出（`from ...tool import ...` 这类重新导出）；共享类型要单独拆出来。
  - 实现按主题分文件：`description.py`（描述与参数 schema）、按职责命名的主题模块、`tool.py`（工厂/入口）；同一类型的实现可以分散在多个文件里。
  - **一个工具一个包，包名 = 模型可见工具名**（`exec_command/`、`write_stdin/`、`read_file/`…），实现细节不跨包暴露；工具包只依赖共享基础设施，不反向 import 声明层。
  - 测试同样拆分，并镜像源码布局：`test/tools/<tool>/<tool>_test.py`；跨工具的集成测试留在 `test/tools/`。
  - 测试文件名要带 `_test`，例如 `foo.py` 的测试叫 `foo_test.py`。

## Git 提交规则

**每个任务处理完成后必须自动提交**，无需用户再确认。

流程：

```bash
git status --short          # 先看改了什么，确认没有不该入库的文件
git add <本次改动涉及的文件>   # 精确 add，不用 git add -A / -.
git commit -m "type(scope): 中文描述"
```

提交信息格式固定为 **`type(scope): 中文描述`**，与仓库既有历史一致：

- `type`：`feat` / `fix` / `refactor` / `style` / `docs` / `chore` / `perf` / `test`
- `scope`：受影响的模块，如 `about` / `study` / `files` / `courses` / `asr` / `llm` / `interpretation` / `tasks` / `naming`
- 描述用中文、动宾结构、不加句号，说清"改了什么效果"

示例：

```
feat(courses): 课节支持上传媒体/字幕，视频无字幕时自动生成
fix(asr): 字幕时间轴按视频时间戳对齐，拆分不再丢弃尾段音频
refactor(naming): /streaming 页面统一改称「流式识别」
```

约束：

- **不提交** `.env`、`data/`、`logs/`、`node_modules/`、`dist/`、`dist-electron/`、`__pycache__/`（已在 `.gitignore`，`git add` 时再次确认）。
- 只有问答、只读排查、没有实际文件改动时**不产生提交**，不要造空 commit。
- 一次任务内若包含若干互不相干的改动，可拆成多个提交；否则一个提交即可。
- **不执行 `git push`**、不改 `git config`、不 `--amend`、不 `git reset --hard`，除非用户明确要求。
- 工作区里已有的、与本次任务无关的未提交改动，**不要一起提交**，也不要去动它们。
- 提交失败（如无改动、hook 报错）如实告知用户，不要静默重试或伪造提交。
