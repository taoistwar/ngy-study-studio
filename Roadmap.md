# Study App 项目发展路线图

> 最后更新：2026-03-03
> 版本：v2.0.0

---

## 一、项目概述

Study App 结合人工智能技术，提供高效的多媒体学习体验。



### 技术架构

#### 系统架构图

```
┌─────────────────────────────────────────────────────────────────────┐
│                           Client Layer                              │
├──────────────────────┬──────────────────────────────────────────────┤
│   React Web App      │   React Desktop App      │   Mobile App (RN) │
│   (React + Vite)     │   (Electron)             │   (React Native)  │
└──────────┬───────────┴───────────┬──────────────┴──────────┬────────┘
           │                      │                          │
           └──────────────────────┼──────────────────────────┘
                                  │
                          ┌───────▼────────┐
                          │  REST API /    │
                          │  WebSocket     │
                          └───────┬────────┘
                                  │
┌─────────────────────────────────▼─────────────────────────────────┐
│                        Application Layer                          │
├─────────────────┬─────────────────┬───────────────────────────────┤
│   File Manager  │   ASR Engine    │   History Manager             │
│   - Upload      │   - Qwen3-ASR   │   - SQLite Storage            │
│   - Convert     │   - Real-time   │   - Query/Search              │
│   - Split       │   - Diarization │   - Export                    │
└─────────────────┴─────────────────┴───────────────────────────────┘
                                  │
┌─────────────────────────────────▼─────────────────────────────────┐
│                         Core Layer                                │
├─────────────────┬─────────────────┬───────────────────────────────┤
│   Audio Processing  │   Model Inference  │   Content Addressing  │
│   - FFmpeg/librosa  │   - PyTorch/CUDA   │   - SHA1 Hashing      │
│   - Mutagen         │   - ONNX Runtime   │   - Deduplication     │
└─────────────────────┴────────────────────┴───────────────────────┘
```

#### 技术栈详情

| 层级         | 技术栈         | 版本   | 用途             |
| ------------ | -------------- | ------ | ---------------- |
| **后端框架** | FastAPI        | 0.100+ | RESTful API 服务 |
| **ASR 模型** | Qwen3-ASR-1.7B | latest | 语音识别核心     |
| **深度学习** | PyTorch        | 2.x    | 模型推理         |
| **音频处理** | librosa        | 0.10+  | 音频分析         |
|              | soundfile      | 0.12+  | 音频读写         |
|              | mutagen        | 1.46+  | 元数据读取       |
|              | ffmpeg         | 6.x    | 格式转换         |
| **数据库**   | SQLite         | 3.x    | 本地存储         |
| **Web 前端** | React + Vite   | 18.x   | Web 用户界面     |
|              | Tailwind CSS   | 3.x    | UI 样式          |
|              | Zustand        | 4.x    | 状态管理         |
| **桌面端**   | Electron       | 28.x   | 跨平台桌面应用   |
|              | React          | 18.x   | UI 框架          |
|              | TypeScript     | 5.x    | 类型安全         |
| **包管理**   | uv             | latest | Python 依赖管理  |
|              | npm/yarn       | latest | Node.js 依赖管理 |

---

## 二、项目当前状态

### ✅ 已完成功能

#### 2.1 核心语音识别

| 功能         | 状态      | 说明                                      |
| ------------ | --------- | ----------------------------------------- |
| 离线文件识别 | ✅ 已完成 | 支持 WAV, MP3, FLAC, OGG, M4A, AAC 等格式 |
| 实时语音识别 | ✅ 已完成 | WebSocket 实时流识别                      |
| 模型加载     | ✅ 已完成 | 单例模式，GPU/CPU 自动检测                |
| 语言自动检测 | ✅ 已完成 | 支持多语言自动识别                        |

#### 2.2 文件管理系统

| 功能              | 状态      | 说明                          |
| ----------------- | --------- | ----------------------------- |
| SQLite 数据库存储 | ✅ 已完成 | 内容寻址存储 (CAS)            |
| 音频格式转换      | ✅ 已完成 | WAV, FLAC, MP3, M4A, OGG 互转 |
| 静音检测分割      | ✅ 已完成 | 基于能量分析的自适应分割      |
| 无损/有损检测     | ✅ 已完成 | 支持 ALAC 无损检测            |
| 比特率检测        | ✅ 已完成 | 显示音频比特率信息            |
| 父子文件关系      | ✅ 已完成 | 支持拆分文件关联              |
| 内容去重          | ✅ 已完成 | SHA1 内容哈希去重             |

#### 2.3 历史记录管理

| 功能         | 状态      | 说明               |
| ------------ | --------- | ------------------ |
| 识别历史存储 | ✅ 已完成 | 自动保存识别结果   |
| 历史查询     | ✅ 已完成 | 支持分页和筛选     |
| 历史导出     | ✅ 已完成 | 支持删除和查看详情 |

#### 2.4 前端界面

| 功能           | 状态        | 说明             |
| -------------- | ----------- | ---------------- |
| React Web 界面 | ✅ 已完成   | 5 个主要页面     |
| RESTful API    | ✅ 已完成   | 完整的 CRUD 接口 |
| React 桌面端   | ✅ 已完成   | 基础架构搭建     |
| Electron 打包  | ⚠️ 部分完成 | 需完善打包配置   |

#### 2.5 API 端点

```
RESTful API:
├── /api/files              # 文件管理 CRUD
├── /api/files/{id}/split   # 音频分割
├── /api/files/{id}/convert # 格式转换
├── /api/asr/offline/upload            # 上传识别
├── /api/asr/offline/audio/{id}         # 音频文件识别
├── /api/asr/offline/video/{id}         # 视频文件识别
├── /api/asr/offline/{id}              # (旧路由, 自动根据类型转发)
├── /api/asr/realtime       # WebSocket 实时识别
├── /api/history            # 历史记录
└── /media/{id}             # 音频流媒体

Web 页面:
├── /      # 首页导航
├── /offline   # 离线识别
├── /realtime  # 实时识别
├── /history   # 历史记录
└── /files     # 文件管理
```

---

## 三、功能模块划分

### 模块总览

```
┌─────────────────────────────────────────────────────────────────┐
│                        ASR App                                  │
├─────────────────┬─────────────────┬───────────────────────────┤
│   核心识别模块    │   文件处理模块    │     周边功能模块           │
├─────────────────┼─────────────────┼───────────────────────────┤
│ • 语音识别       │ • 格式转换       │ • 歌词生成                 │
│ • 实时识别       │ • 音频分割       │ • 字幕生成                 │
│ • 说话人分离     │ • 音频增强       │ • 翻译功能                 │
│ • 多语言支持     │ • 噪音消除       │ • 桌面客户端               │
│ • 帮助系统       │                 │ • 移动端支持               │
└─────────────────┴─────────────────┴───────────────────────────┘
```

### 详细模块说明

#### 3.1 核心识别模块 (Core ASR)

负责语音识别核心功能，包括模型加载、推理优化、多场景支持。

##### 3.1.1 帮助系统 (Help System)

帮助系统旨在帮助普通用户快速上手使用 ASR App，降低学习成本。系统使用 `docs` 文件夹存储 Markdown 格式的帮助文档。

**文档结构：**

```
docs/
├── index.md                 # 帮助中心首页
├── getting-started/
│   ├── installation.md     # 安装指南
│   ├── quick-start.md       # 快速入门
│   └── first-recognition.md # 首次识别教程
├── tutorials/
│   ├── offline-recognition.md  # 离线识别教程
│   ├── realtime-recognition.md # 实时识别教程
│   ├── file-management.md     # 文件管理教程
│   └── subtitle-generation.md  # 字幕生成教程
├── guides/
│   ├── audio-formats.md     # 支持的音频格式
│   ├── format-conversion.md # 格式转换指南
│   ├── audio-splitting.md   # 音频分割指南
│   └── batch-processing.md  # 批量处理指南
├── glossary.md              # 术语表
├── troubleshooting/
│   ├── common-issues.md     # 常见问题
│   ├── audio-issues.md      # 音频问题
│   └── model-issues.md      # 模型问题
└── faq.md                  # 常见问题解答
```

**功能特性：**

| 功能       | 说明                                                  |
| ---------- | ----------------------------------------------------- |
| 术语解释   | 音频领域专业术语解释（如采样率、比特率、无损/有损等） |
| 入门教程   | 新用户快速上手指南                                    |
| 视频教程   | 操作步骤图文/视频演示                                 |
| 故障排除   | 常见问题及解决方案                                    |
| 上下文帮助 | 页面内嵌帮助提示                                      |

**技术实现：**

- 使用 Markdown 文件作为内容源，方便维护和翻译
- 支持多语言（中文/英文）
- 帮助文档通过静态文件服务或 API 动态加载
- 搜索功能支持关键词检索帮助文档

##### 3.1.2 其他核心功能

- 语音识别引擎
- 实时流识别
- 说话人分离
- 多语言支持

#### 3.2 文件处理模块 (File Processing)

负责音频文件的各种处理操作，包括格式转换、分割、增强等。

#### 3.3 周边功能模块 (周边扩展)

基于核心识别能力的扩展功能，提供更丰富的应用场景。

---

## 四、阶段发展计划

### 阶段依赖关系图

```
Q2 2026 (核心完善)
    │
    ├──→ 实时识别优化
    ├──→ 帮助系统
    └──→ 批量处理
    │
    ↓
Q3 2026 (周边拓展)
    │
    ├──→ 歌词生成
    ├──→ 字幕生成
    │
    ↓
Q4 2026 (高级功能)
    │
    ├──→ 说话人分离
    ├──→ 翻译功能
    └──→ 移动端 Beta
    │
    ↓
Q1 2027 (平台扩展)
    │
    ├──→ 桌面端发布
    ├──→ Docker 部署
    └──→ 跨平台支持
    │
    ↓
Q2 2027+ (生态建设)
    │
    ├──→ 插件系统
    ├──→ 云服务
    └──→ 开发者生态
```

---

### 第一阶段：核心完善期 (Q2 2026)

**目标**：完善核心识别功能，提升用户体验

**依赖**: 无 (基础阶段)

**输出物**:

- 稳定的实时识别服务
- 批量处理系统
- 帮助文档体系

#### 任务清单

| 序号 | 任务                          | 优先级 | 预计工时 | 状态   |
| ---- | ----------------------------- | ------ | -------- | ------ |
| 1.1  | 完善实时识别 WebSocket 稳定性 | P0     | 2周      | 待开发 |
| 1.2  | 添加更多 ASR 模型支持         | P1     | 3周      | 待开发 |
| 1.3  | 识别结果置信度显示            | P1     | 1周      | 待开发 |
| 1.4  | 批量识别处理                  | P1     | 2周      | 待开发 |
| 1.5  | 识别进度实时反馈              | P1     | 1周      | 待开发 |
| 1.6  | 帮助系统基础框架搭建          | P0     | 2周      | 待开发 |
| 1.7  | 术语表和入门文档编写          | P1     | 2周      | 待开发 |
| 1.8  | 教程文档编写                  | P1     | 2周      | 待开发 |
| 1.9  | 帮助中心页面开发              | P1     | 1周      | 待开发 |
| 1.10 | 上下文帮助提示                | P2     | 1周      | 待开发 |

#### 关键技术节点

- [ ] WebSocket 连接稳定性优化
- [ ] 断线重连机制
- [ ] 识别进度百分比显示
- [ ] 批量任务队列系统
- [ ] Markdown 文档解析和渲染
- [ ] 帮助文档搜索功能
- [ ] 多语言支持框架
- [ ] 多模型统一接口设计
- [ ] 模型热切换机制

---

### 第二阶段：周边功能拓展期 (Q3 2026)

**目标**：开发歌词生成和字幕生成功能

**依赖**: 第一阶段完成 (实时识别稳定、批量处理)

**输出物**:

- 歌词生成服务
- 视频字幕处理管道
- 桌面端 v1.0

#### 任务清单

| 序号 | 任务                              | 优先级 | 预计工时 | 状态   |
| ---- | --------------------------------- | ------ | -------- | ------ |
| 2.1  | 音乐文件歌词生成 (LRC/SRT)        | P0     | 4周      | 待开发 |
| 2.2  | 视频文件字幕提取                  | P0     | 3周      | 待开发 |
| 2.3  | 视频转音频预处理                  | P1     | 2周      | 待开发 |
| 2.4  | 字幕格式导出 (SRT, VTT, ASS, LRC) | P1     | 2周      | 待开发 |
| 2.5  | 双语字幕支持                      | P2     | 2周      | 待开发 |

#### 关键技术节点

- [ ] 音乐音频特征分析
- [ ] 歌词时间戳对齐算法
- [ ] 视频帧提取和音视频同步
- [ ] 多种字幕格式解析器
- [ ] 时间轴智能切分

---

### 第三阶段：高级功能期 (Q4 2026)

**目标**：实现说话人分离、翻译等高级功能

**依赖**: 第二阶段完成 (字幕生成、音频处理管道)

**输出物**:

- 说话人分离服务
- 翻译功能
- 移动端 Beta

#### 任务清单

| 序号 | 任务                     | 优先级 | 预计工时 | 状态   |
| ---- | ------------------------ | ------ | -------- | ------ |
| 3.1  | 说话人分离 (Diarization) | P0     | 4周      | 待开发 |
| 3.2  | 语音翻译 (ASR + NMT)     | P1     | 6周      | 待开发 |
| 3.3  | 说话人识别               | P1     | 3周      | 待开发 |
| 3.4  | 敏感词过滤               | P2     | 1周      | 待开发 |
| 3.5  | 标点和断句优化           | P2     | 2周      | 待开发 |

#### 关键技术节点

- [ ] pyannote.audio 集成
- [ ] 多说话人场景处理
- [ ] 翻译模型集成 (NLLB/mB-50)
- [ ] 实时翻译管道
- [ ] 说话人嵌入向量提取

---

### 第四阶段：平台扩展期 (Q1 2027)

**目标**：多平台部署和发布

**依赖**: 第三阶段完成 (核心功能稳定、移动端架构)

**输出物**:

- 跨平台桌面应用
- Docker 容器化部署
- 一键安装脚本

#### 任务清单

| 序号 | 任务                       | 优先级 | 预计工时 | 状态   |
| ---- | -------------------------- | ------ | -------- | ------ |
| 4.1  | Electron 桌面端打包发布    | P0     | 3周      | 待完善 |
| 4.2  | Windows/macOS/Linux 安装包 | P1     | 2周      | 待开发 |
| 4.3  | 移动端 App (React Native)  | P1     | 8周      | 待开发 |
| 4.4  | Docker 容器化部署          | P1     | 2周      | 待开发 |
| 4.5  | 一键部署脚本               | P2     | 1周      | 待开发 |

#### 关键技术节点

- [ ] Electron-builder 配置优化
- [ ] 多平台签名和公证
- [ ] React Native 音频处理
- [ ] Docker Compose 编排
- [ ] CI/CD 自动化构建

---

### 第五阶段：生态建设期 (Q2 2027+)

**目标**：构建开发者生态和云服务

**依赖**: 第四阶段完成 (多平台部署、稳定服务)

**输出物**:

- 插件系统 API
- 云端 SaaS 服务
- 开发者 SDK 和文档

#### 任务清单

| 序号 | 任务                | 优先级 | 预计工时 | 状态   |
| ---- | ------------------- | ------ | -------- | ------ |
| 5.1  | 插件系统设计        | P1     | 4周      | 待开发 |
| 5.2  | API 网关开发        | P1     | 3周      | 待开发 |
| 5.3  | 用户认证系统        | P1     | 3周      | 待开发 |
| 5.4  | 云端识别服务 (SaaS) | P2     | 12周     | 待开发 |
| 5.5  | 开发者文档和 SDK    | P2     | 4周      | 待开发 |

---

## 五、详细功能规划

### 5.1 帮助系统 (Help System)

#### 功能描述

帮助系统为普通用户提供全面的使用指导，解决用户在初次使用或遇到问题时无处寻求帮助的困境。

#### 文档内容规划

**入门文档 (getting-started/):**

| 文档                 | 内容                         |
| -------------------- | ---------------------------- |
| installation.md      | 环境要求、安装步骤、依赖配置 |
| quick-start.md       | 5分钟快速入门指南            |
| first-recognition.md | 首次进行语音识别的完整流程   |

**教程文档 (tutorials/):**

| 文档                    | 内容                     |
| ----------------------- | ------------------------ |
| offline-recognition.md  | 离线文件识别步骤演示     |
| realtime-recognition.md | 实时语音识别操作指南     |
| file-management.md      | 文件上传、转换、分割教程 |
| subtitle-generation.md  | 字幕生成功能使用指南     |

**指南文档 (guides/):**

| 文档                 | 内容                         |
| -------------------- | ---------------------------- |
| audio-formats.md     | 支持的音频格式说明及选择建议 |
| format-conversion.md | 格式转换操作指南             |
| audio-splitting.md   | 音频分割功能说明             |
| batch-processing.md  | 批量处理操作步骤             |

**术语表 (glossary.md):**

包含以下术语的解释：

- ASR (自动语音识别)
- 采样率 (Sample Rate)
- 比特率 (Bitrate)
- 无损音频 (Lossless)
- 有损音频 (Lossy)
- 静音检测 (Silence Detection)
- 音频分割 (Audio Splitting)
- 说话人分离 (Speaker Diarization)
- WebSocket
- 格式转换 (Format Conversion)
- LRC/SRT/VTT 字幕格式

**故障排除 (troubleshooting/):**

| 文档             | 常见问题                   |
| ---------------- | -------------------------- |
| common-issues.md | 服务启动失败、页面无法访问 |
| audio-issues.md  | 音频无法播放、格式不支持   |
| model-issues.md  | 模型加载失败、识别结果不佳 |

#### 实现方案

```
用户请求帮助
     │
     ▼
┌─────────────┐
│  帮助中心   │  ← 帮助首页/导航
└─────────────┘
     │
     ├──→ 入门文档 (getting-started/)
     ├──→ 教程文档 (tutorials/)
     ├──→ 指南文档 (guides/)
     ├──→ 术语表 (glossary/)
     ├──→ 故障排除 (troubleshooting/)
     └──→ FAQ (faq.md)
```

#### 技术实现

- **文档格式**: Markdown (\*.md)
- **文档位置**: `docs/` 文件夹
- **渲染方式**: 前端使用 react-markdown 或 markdown-it
- **搜索**: 客户端全文搜索 (Fuse.js)
- **国际化**: 支持中文/英文，通过文件后缀区分 (e.g., `glossary.en.md`)

#### API 端点

```
GET /api/help/docs          # 获取帮助文档列表
GET /api/help/docs/:id      # 获取指定文档内容
GET /api/help/search?q=     # 搜索帮助文档
GET /api/help/glossary      # 获取术语表
GET /api/help/faq           # 获取常见问题
```

#### 组件结构

```
HelpCenter/
├── HelpHome.tsx           # 帮助中心首页
├── DocViewer.tsx          # 文档查看器
├── SearchBar.tsx          # 搜索栏组件
├── TableOfContents.tsx    # 目录导航
├── Glossary.tsx           # 术语表组件
└── Feedback.tsx           # 文档反馈组件
```

#### UI/UX 设计要点

- **响应式设计**: 适配桌面端和移动端
- **深色模式**: 支持亮色/暗色主题切换
- **目录导航**: 左侧固定目录树，右侧内容区
- **面包屑导航**: 显示当前位置
- **上一篇/下一篇**: 文档底部导航
- **编辑此页**: 链接到 GitHub 编辑
- **最后更新时间**: 显示文档更新日期

---

### 5.2 歌词生成功能

#### 功能描述

从音乐文件中识别人声部分并生成同步歌词。

#### 实现方案

```
音乐文件输入
     │
     ▼
┌─────────────┐
│ 音频分离模型 │  ← 使用 Spleeter/Demucs 分离人声
└─────────────┘
     │
     ▼
┌─────────────┐
│  ASR 识别   │  ← 对人声部分进行语音识别
└─────────────┘
     │
     ▼
┌─────────────┐
│ 时间戳对齐  │  ← 歌词与音频时间轴对齐
└─────────────┘
     │
     ▼
┌─────────────┐
│ 格式导出    │  ← LRC/SRT/JSON 格式
└─────────────┘
```

#### 输出格式

| 格式 | 说明           | 适用场景   |
| ---- | -------------- | ---------- |
| LRC  | 带时间戳的歌词 | 音乐播放器 |
| SRT  | 字幕文件格式   | 视频播放器 |
| VTT  | Web 字幕格式   | 网页播放器 |
| JSON | 结构化数据     | 程序处理   |

#### API 端点

```
POST /api/lyrics/generate       # 生成歌词
GET  /api/lyrics/:id            # 获取生成结果
GET  /api/lyrics/:id/download   # 下载歌词文件
```

#### 技术要点

- **人声分离**: 使用 Demucs 进行高质量人声/伴奏分离
- **强制对齐**: 使用 Montreal Forced Aligner 进行时间戳对齐
- **歌词校正**: 支持手动编辑和校正时间戳
- **批量处理**: 支持专辑批量生成歌词

---

### 5.3 视频字幕生成功能

#### 功能描述

从视频文件中提取音频并生成字幕。

#### 实现方案

```
视频文件输入
     │
     ▼
┌─────────────┐
│  视频解码   │  ← 使用 ffmpeg 提取音频
└─────────────┘
     │
     ▼
┌─────────────┐
│  音频处理   │  ← 重采样、声道选择
└─────────────┘
     │
     ▼
┌─────────────┐
│  ASR 识别   │  ← 语音转文字
└─────────────┘
     │
     ▼
┌─────────────┐
│  断句优化   │  ← 基于语义和标点
└─────────────┘
     │
     ▼
┌─────────────┐
│  格式导出   │  ← SRT/VTT/ASS/MP4 内嵌
└─────────────┘
```

#### 支持的视频格式

| 格式 | 扩展名 | 说明       |
| ---- | ------ | ---------- |
| MP4  | .mp4   | 最常用格式 |
| MKV  | .mkv   | 高清视频   |
| AVI  | .avi   | 传统格式   |
| MOV  | .mov   | Apple 格式 |
| WebM | .webm  | Web 视频   |
| FLV  | .flv   | 流媒体视频 |

#### API 端点

```
POST /api/subtitles/generate      # 生成字幕
GET  /api/subtitles/:id           # 获取生成结果
GET  /api/subtitles/:id/download  # 下载字幕文件
POST /api/subtitles/:id/burn      # 烧录字幕到视频
```

#### 技术要点

- **视频解码**: 使用 ffmpeg 进行高效视频解码
- **音视频同步**: 确保字幕时间轴与视频帧同步
- **字幕样式**: 支持 ASS 高级字幕样式 (字体、颜色、位置)
- **硬字幕烧录**: 将字幕永久嵌入视频
- **多音轨支持**: 支持选择不同音轨进行识别

---

### 5.4 说话人分离功能

#### 功能描述

识别音频中不同说话人并标注每个人说话的时段。

#### 技术选型

- **方案 A**: pyannote.audio (推荐)
  - 优点：开源、效果好、社区活跃
  - 模型：pyannote/speaker-diarization-3.1
  - 许可证：MIT

- **方案 B**: Resemblyzer
  - 优点：轻量、支持实时
  - 缺点：精度略低
  - 许可证：MIT

#### 输出格式

```json
{
  "speakers": [
    { "id": "SPEAKER_00", "label": "说话人 A" },
    { "id": "SPEAKER_01", "label": "说话人 B" }
  ],
  "segments": [
    {
      "speaker": "SPEAKER_00",
      "start": 0.0,
      "end": 5.2,
      "text": "你好，我是张三。"
    },
    {
      "speaker": "SPEAKER_01",
      "start": 5.5,
      "end": 10.8,
      "text": "你好，我是李四。"
    }
  ]
}
```

#### API 端点

```
POST /api/diarization/process     # 处理说话人分离
GET  /api/diarization/:id         # 获取处理结果
GET  /api/diarization/:id/export  # 导出结果 (JSON/RTTM)
```

#### 技术要点

- **说话人嵌入**: 使用 ECAPA-TDNN 提取说话人特征
- **聚类算法**: 谱聚类 (Spectral Clustering)
- **重叠检测**: 处理多人同时说话场景
- **说话人标签**: 支持自定义说话人名称

---

### 5.5 翻译功能

#### 功能描述

将识别结果翻译为目标语言，支持双语对照输出。

#### 技术选型

| 模型             | 支持语言 | 延迟 | 适用场景       | 许可证     |
| ---------------- | -------- | ---- | -------------- | ---------- |
| NLLB-200         | 200+     | 高   | 多语言翻译     | MIT        |
| mB-50            | 50       | 中   | 常用语言       | Apache 2.0 |
| Whisper          | 100+     | 低   | ASR 内置翻译   | MIT        |
| DeepL API        | 30+      | 极低 | 高质量商业翻译 | 商业       |
| Google Translate | 100+     | 低   | 通用翻译       | 商业       |

#### 翻译流程

```
识别结果 (源语言)
     │
     ▼
┌─────────────┐
│  文本预处理  │  ← 断句、标点规范化
└─────────────┘
     │
     ▼
┌─────────────┐
│  翻译引擎   │  ← NLLB/mB-50/Whisper
└─────────────┘
     │
     ▼
┌─────────────┐
│  后处理     │  ← 术语统一、格式调整
└─────────────┘
     │
     ▼
┌─────────────┐
│  双语输出   │  ← 源语言 + 目标语言
└─────────────┘
```

#### API 端点

```
POST /api/translate             # 翻译文本
GET  /api/translate/:id         # 获取翻译结果
POST /api/translate/batch       # 批量翻译
GET  /api/translate/languages   # 获取支持的语言列表
```

#### 技术要点

- **上下文感知**: 考虑前后文进行翻译，提高准确性
- **术语管理**: 支持自定义术语表，确保专业术语准确
- **双语字幕**: 生成双语对照字幕文件
- **质量评估**: 提供翻译置信度评分

---

### 5.6 多模型支持 (Multi-Model Support)

#### 功能描述

提供多种 ASR 模型的支持，允许用户根据场景需求选择最合适的模型。支持模型热切换、模型性能对比和自动推荐。

#### 模型选型矩阵

| 模型名称              | 参数量 | 支持语言  | 推理速度 | 准确率 | 显存需求 | 适用场景   | 许可证     |
| --------------------- | ------ | --------- | -------- | ------ | -------- | ---------- | ---------- |
| **Qwen3-ASR-1.7B**    | 1.7B   | 中文/英文 | 快       | 高     | 4GB      | 通用场景   | MIT        |
| **Qwen3-ASR-0.6B**    | 0.6B   | 中文/英文 | 极快     | 中     | 2GB      | 低资源设备 | MIT        |
| **Whisper Large v3**  | 1.5B   | 100+      | 中       | 极高   | 6GB      | 多语言场景 | MIT        |
| **Whisper Medium**    | 769M   | 100+      | 快       | 高     | 4GB      | 平衡性能   | MIT        |
| **Whisper Small**     | 244M   | 100+      | 极快     | 中     | 2GB      | 快速识别   | MIT        |
| **FunASR Paraformer** | 200M   | 中文      | 极快     | 高     | 2GB      | 中文场景   | Apache 2.0 |
| **FunASR SenseVoice** | 100M   | 多语言    | 极快     | 高     | 1GB      | 情感识别   | Apache 2.0 |

#### 模型分类

**按尺寸分类:**

| 分类   | 模型                                              | 特点                             |
| ------ | ------------------------------------------------- | -------------------------------- |
| 轻量级 | Qwen3-ASR-0.6B, Whisper Small, FunASR SenseVoice  | 速度快，显存需求低，适合实时场景 |
| 平衡型 | Qwen3-ASR-1.7B, Whisper Medium, FunASR Paraformer | 速度与精度平衡，适合通用场景     |
| 高精度 | Whisper Large v3                                  | 精度最高，适合高质量转录场景     |

**按场景分类:**

| 场景       | 推荐模型          | 理由             |
| ---------- | ----------------- | ---------------- |
| 中文会议   | Qwen3-ASR-1.7B    | 中文优化，效果好 |
| 多语言内容 | Whisper Large v3  | 支持 100+ 语言   |
| 实时字幕   | FunASR Paraformer | 超低延迟         |
| 低资源设备 | Qwen3-ASR-0.6B    | 显存需求低       |
| 音乐歌词   | Whisper Medium    | 音乐场景优化     |
| 情感分析   | FunASR SenseVoice | 支持情感识别     |

#### 系统架构

```
┌─────────────────────────────────────────────────────────────────┐
│                      Model Manager                               │
├─────────────────────────────────────────────────────────────────┤
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐              │
│  │ Model Loader│  │Model Registry│  │ Cache Manager│             │
│  └─────────────┘  └─────────────┘  └─────────────┘              │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐              │
│  │Health Check │  │ Perf Monitor│  │ Auto Switch │              │
│  └─────────────┘  └─────────────┘  └─────────────┘              │
└─────────────────────────────────────────────────────────────────┘
                              │
        ┌─────────────────────┼─────────────────────┐
        │                     │                     │
        ▼                     ▼                     ▼
┌───────────────┐   ┌───────────────┐   ┌───────────────┐
│  Qwen3-ASR    │   │   Whisper     │   │   FunASR      │
│  1.7B / 0.6B  │   │  Large/Medium │   │  Paraformer   │
└───────────────┘   └───────────────┘   └───────────────┘
```

#### 核心功能

**1. 模型注册表 (Model Registry)**

```python
MODEL_REGISTRY = {
    "qwen3-1.7b": {
        "name": "Qwen3-ASR-1.7B",
        "repo": "Qwen/Qwen3-ASR-1.7B",
        "type": "qwen_asr",
        "languages": ["zh", "en"],
        "sample_rate": 16000,
        "vram_required": "4GB",
        "inference_speed": "fast",
        "accuracy": "high",
    },
    "qwen3-0.6b": {
        "name": "Qwen3-ASR-0.6B",
        "repo": "Qwen/Qwen3-ASR-0.6B",
        "type": "qwen_asr",
        "languages": ["zh", "en"],
        "sample_rate": 16000,
        "vram_required": "2GB",
        "inference_speed": "very_fast",
        "accuracy": "medium",
    },
    "whisper-large-v3": {
        "name": "Whisper Large v3",
        "repo": "openai/whisper-large-v3",
        "type": "whisper",
        "languages": ["multilingual"],
        "sample_rate": 16000,
        "vram_required": "6GB",
        "inference_speed": "medium",
        "accuracy": "very_high",
    },
    # ... more models
}
```

**2. 统一接口 (Unified Interface)**

```python
class BaseModel(ABC):
    """Base interface for all ASR models."""

    @abstractmethod
    def load(self, model_path: str) -> None:
        pass

    @abstractmethod
    def transcribe(self, audio: np.ndarray) -> ASRResult:
        pass

    @abstractmethod
    def unload(self) -> None:
        pass


class Qwen3ASRModel(BaseModel):
    """Qwen3-ASR model wrapper."""
    pass


class WhisperModel(BaseModel):
    """Whisper model wrapper."""
    pass


class FunASRModel(BaseModel):
    """FunASR model wrapper."""
    pass
```

**3. 模型管理器 (Model Manager)**

```python
class ModelManager:
    """Manage multiple ASR models with lazy loading and caching."""

    def __init__(self):
        self.loaded_models: Dict[str, BaseModel] = {}
        self.model_cache: LRUCache = LRUCache(max_size=2)
        self.current_model: str = None

    def get_model(self, model_name: str) -> BaseModel:
        """Get model instance, load if not cached."""
        if model_name in self.loaded_models:
            return self.loaded_models[model_name]

        # Load from cache or disk
        model = self._load_model(model_name)
        self.loaded_models[model_name] = model
        return model

    def switch_model(self, model_name: str) -> None:
        """Hot switch between models."""
        self.get_model(model_name)
        self.current_model = model_name

    def recommend_model(self, context: dict) -> str:
        """Recommend best model for given context."""
        # Consider: language, audio_length, accuracy_requirement, vram_available
        pass
```

**4. API 端点**

```
GET  /api/models                # 获取可用模型列表
GET  /api/models/:id            # 获取模型详情
POST /api/models/:id/load       # 加载模型
POST /api/models/:id/unload     # 卸载模型
GET  /api/models/recommend      # 获取推荐模型
POST /api/models/compare        # 对比模型性能
```

#### 实现方案

**阶段 1: 基础架构 (Q2 2026)**

- [ ] 设计统一模型接口 (BaseModel)
- [ ] 实现 Qwen3-ASR 多尺寸支持 (1.7B, 0.6B)
- [ ] 实现模型管理器 (ModelManager)
- [ ] 添加模型选择 API

**阶段 2: Whisper 集成 (Q3 2026)**

- [ ] 实现 Whisper 模型包装器
- [ ] 支持 Whisper Large/Medium/Small
- [ ] 添加多语言自动检测

**阶段 3: FunASR 集成 (Q4 2026)**

- [ ] 集成 FunASR Paraformer
- [ ] 集成 FunASR SenseVoice (情感识别)
- [ ] 优化中文场景性能

**阶段 4: 高级功能 (Q1 2027)**

- [ ] 模型性能对比工具
- [ ] 智能模型推荐系统
- [ ] 模型自动切换 (基于负载)

#### 模型切换策略

```python
# 自动模型推荐逻辑
def recommend_model(request: RecognitionRequest) -> str:
    """Recommend best model based on request context."""

    # Check explicit model selection
    if request.model_name:
        return request.model_name

    # Auto-recommend based on context
    if request.language == "zh" and request.realtime:
        return "qwen3-1.7b"  # Fast Chinese recognition

    if request.language == "multilingual":
        return "whisper-large-v3"  # Best multilingual support

    if request.audio_length > 3600:  # Long audio
        return "qwen3-0.6b"  # Fast processing

    if request.high_accuracy:
        return "whisper-large-v3"  # Best accuracy

    # Default
    return "qwen3-1.7b"
```

#### 性能优化

| 优化策略  | 说明                      | 预期效果         |
| --------- | ------------------------- | ---------------- |
| 模型缓存  | 保持 2 个常用模型在显存中 | 切换延迟 < 100ms |
| 懒加载    | 按需加载模型              | 减少启动时间     |
| 批量推理  | 合并多个短音频批量处理    | 吞吐量提升 50%   |
| 量化支持  | INT8/FP16 量化            | 显存减少 50%     |
| ONNX 优化 | 导出 ONNX 格式加速        | 推理速度提升 30% |

---

## 六、资源需求

### 6.1 人力资源

| 角色       | Q2  | Q3  | Q4  | Q1 2027 |
| ---------- | --- | --- | --- | ------- |
| 后端开发   | 1   | 1   | 1   | 1       |
| 前端开发   | 1   | 1   | 1   | 2       |
| 算法工程师 | 0.5 | 1   | 1   | 0.5     |
| DevOps     | 0   | 0   | 0.5 | 1       |

### 6.2 硬件资源

| 用途         | 配置               | 数量   | 优先级 |
| ------------ | ------------------ | ------ | ------ |
| 开发服务器   | 32GB RAM, RTX 3080 | 1      | P0     |
| 测试服务器   | 16GB RAM, CPU      | 1      | P1     |
| 构建服务器   | 16GB RAM           | 1      | P1     |
| GPU 推理服务 | 64GB RAM, A100     | 云服务 | P2     |

### 6.3 软件服务

| 服务        | 用途         | 预算    |
| ----------- | ------------ | ------- |
| HuggingFace | 模型托管     | 免费    |
| 云存储      | 音频文件存储 | ¥100/月 |
| CDN         | 静态资源分发 | ¥50/月  |
| 域名        | 服务访问     | ¥50/年  |

---

## 七、里程碑计划

### 里程碑 1: 核心功能完善 (M1)

**目标日期**: 2026-06-30

**关键成果**:

- [ ] 实时识别稳定性达到 99%
- [ ] 批量识别功能上线
- [ ] 识别进度可视化
- [ ] 置信度显示
- [ ] 帮助系统上线（术语表、教程、常见问题）
- [ ] 帮助中心页面发布

**成功指标 (KPIs)**:
| 指标 | 目标值 | 测量方式 |
|------|--------|----------|
| 识别准确率 | ≥95% (普通话) | 测试集评估 |
| 实时识别延迟 | <500ms | 端到端测量 |
| 系统稳定性 | 99% uptime | 日志监控 |
| 用户满意度 | ≥4.5/5 | 用户反馈 |
| 文档覆盖率 | 100% 核心功能 | 文档审计 |

---

### 里程碑 2: 歌词/字幕功能上线 (M2)

**目标日期**: 2026-09-30

**关键成果**:

- [ ] 音乐歌词生成功能发布
- [ ] 视频字幕生成功能发布
- [ ] 支持 4+ 字幕格式导出
- [ ] 桌面端 v1.0 发布

**成功指标 (KPIs)**:
| 指标 | 目标值 | 测量方式 |
|------|--------|----------|
| 歌词时间戳精度 | ±50ms | 人工校验 |
| 字幕同步准确率 | ≥90% | 用户测试 |
| 支持格式数量 | ≥4 种 | 功能清单 |
| 桌面端启动时间 | <5s | 性能测试 |
| 跨平台兼容性 | Windows/macOS/Linux | 平台测试 |

---

### 里程碑 3: 高级功能发布 (M3)

**目标日期**: 2026-12-31

**关键成果**:

- [ ] 说话人分离功能上线
- [ ] 翻译功能上线
- [ ] 移动端 Beta 发布

**成功指标 (KPIs)**:
| 指标 | 目标值 | 测量方式 |
|------|--------|----------|
| 说话人分离准确率 | ≥85% | 测试集评估 |
| 翻译准确率 | ≥90% (常用语言) | BLEU 评分 |
| 移动端性能 | <3s 响应 | 性能测试 |
| 多语言支持 | ≥10 种语言 | 功能清单 |
| 用户留存率 | ≥70% | 数据分析 |

---

### 里程碑 4: 生态完善 (M4)

**目标日期**: 2027-06-30

**关键成果**:

- [ ] 插件系统上线
- [ ] 云端 API 发布
- [ ] 完整开发者文档
- [ ] 商业化准备

**成功指标 (KPIs)**:
| 指标 | 目标值 | 测量方式 |
|------|--------|----------|
| 插件数量 | ≥10 个 | 生态统计 |
| API 可用性 | 99.9% | 监控服务 |
| 开发者数量 | ≥100 | 注册统计 |
| 月活跃用户 | ≥10,000 | 数据分析 |
| 商业转化率 | ≥5% | 销售数据 |

---

## 八、技术债务

### 待重构

| 项目             | 原因                   | 优先级 |
| ---------------- | ---------------------- | ------ |
| API 错误处理统一 | 异常处理不一致         | P1     |
| 前端状态管理重构 | Zustand store 需优化   | P1     |
| 测试覆盖率提升   | 当前覆盖率 < 30%       | P2     |
| 文档完善         | API 文档缺失           | P1     |
| 用户帮助文档     | 缺少面向普通用户的教程 | P0     |

### 待优化

| 项目         | 目标          | 优先级 |
| ------------ | ------------- | ------ |
| 模型推理速度 | < 0.5s 短音频 | P1     |
| 内存占用     | < 4GB 空闲    | P2     |
| 启动速度     | < 10s 冷启动  | P2     |

---

## 九、风险与挑战

| 风险         | 影响             | 缓解措施              |
| ------------ | ---------------- | --------------------- |
| 模型版权问题 | 项目可能受限     | 使用开源模型          |
| GPU 资源不足 | 识别速度慢       | 支持 CPU 模式         |
| 实时性要求高 | WebSocket 不稳定 | 优化连接管理          |
| 多语言支持   | 翻译质量难保证   | 使用成熟翻译 API      |
| 跨平台打包   | 构建复杂         | 使用 Electron-builder |

---

## 十、贡献指南

### 提交规范

```
<type>(<scope>): <description>

Types:
- feat: 新功能
- fix: Bug 修复
- docs: 文档更新
- refactor: 代码重构
- test: 测试相关
- chore: 构建/工具
```

### 开发流程

1. Fork 项目
2. 创建特性分支 (`feature/xxx`)
3. 提交更改
4. 创建 Pull Request
5. 代码审查
6. 合并到主分支

---

## 附录

### A. 依赖版本

```
Python: >= 3.10
Node.js: >= 18
PyTorch: 2.x
FastAPI: 0.100+
React: 18.x
Vite: 5.x
Tailwind CSS: 3.x
Electron: 28.x
```

### B. 完整 API 端点参考

#### 文件管理 API

| 端点                     | 方法   | 描述         |
| ------------------------ | ------ | ------------ |
| `/api/files`             | GET    | 获取文件列表 |
| `/api/files`             | POST   | 上传文件     |
| `/api/files/:id`         | GET    | 获取文件详情 |
| `/api/files/:id`         | DELETE | 删除文件     |
| `/api/files/:id/split`   | POST   | 分割音频     |
| `/api/files/:id/convert` | POST   | 转换格式     |
| `/audio/:id`             | GET    | 获取音频流   |

#### ASR 识别 API

| 端点                      | 方法      | 描述         |
| ------------------------- | --------- | ------------ |
| `/api/asr/offline/upload` | POST      | 上传并识别   |
| `/api/asr/offline/:id`    | GET       | 获取识别结果 |
| `/api/asr/realtime`       | WebSocket | 实时识别     |

#### 历史记录 API

| 端点               | 方法   | 描述         |
| ------------------ | ------ | ------------ |
| `/api/history`     | GET    | 获取历史记录 |
| `/api/history/:id` | GET    | 获取记录详情 |
| `/api/history/:id` | DELETE | 删除记录     |

#### 歌词生成 API

| 端点                       | 方法 | 描述     |
| -------------------------- | ---- | -------- |
| `/api/lyrics/generate`     | POST | 生成歌词 |
| `/api/lyrics/:id`          | GET  | 获取结果 |
| `/api/lyrics/:id/download` | GET  | 下载歌词 |

#### 字幕生成 API

| 端点                          | 方法 | 描述     |
| ----------------------------- | ---- | -------- |
| `/api/subtitles/generate`     | POST | 生成字幕 |
| `/api/subtitles/:id`          | GET  | 获取结果 |
| `/api/subtitles/:id/download` | GET  | 下载字幕 |
| `/api/subtitles/:id/burn`     | POST | 烧录字幕 |

#### 说话人分离 API

| 端点                          | 方法 | 描述     |
| ----------------------------- | ---- | -------- |
| `/api/diarization/process`    | POST | 处理分离 |
| `/api/diarization/:id`        | GET  | 获取结果 |
| `/api/diarization/:id/export` | GET  | 导出结果 |

#### 翻译 API

| 端点                       | 方法 | 描述       |
| -------------------------- | ---- | ---------- |
| `/api/translate`           | POST | 翻译文本   |
| `/api/translate/:id`       | GET  | 获取结果   |
| `/api/translate/batch`     | POST | 批量翻译   |
| `/api/translate/languages` | GET  | 支持的语言 |

#### 模型管理 API

| 端点                     | 方法 | 描述             |
| ------------------------ | ---- | ---------------- |
| `/api/models`            | GET  | 获取可用模型列表 |
| `/api/models/:id`        | GET  | 获取模型详情     |
| `/api/models/:id/load`   | POST | 加载模型         |
| `/api/models/:id/unload` | POST | 卸载模型         |
| `/api/models/recommend`  | GET  | 获取推荐模型     |
| `/api/models/compare`    | POST | 对比模型性能     |

#### 帮助系统 API

| 端点                 | 方法 | 描述         |
| -------------------- | ---- | ------------ |
| `/api/help/docs`     | GET  | 获取文档列表 |
| `/api/help/docs/:id` | GET  | 获取文档内容 |
| `/api/help/search`   | GET  | 搜索文档     |
| `/api/help/glossary` | GET  | 获取术语表   |
| `/api/help/faq`      | GET  | 获取常见问题 |

### C. 数据库 Schema

#### files 表

```sql
CREATE TABLE files (
    id TEXT PRIMARY KEY,          -- SHA1 内容哈希
    filename TEXT NOT NULL,       -- 原始文件名
    filepath TEXT NOT NULL,       -- 存储路径
    size INTEGER NOT NULL,        -- 文件大小 (字节)
    duration REAL,                -- 音频时长 (秒)
    sample_rate INTEGER,          -- 采样率
    channels INTEGER,             -- 声道数
    bitrate INTEGER,              -- 比特率
    format TEXT,                  -- 音频格式
    is_lossless BOOLEAN,          -- 是否无损
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    parent_id TEXT,               -- 父文件 ID (拆分来源)
    FOREIGN KEY (parent_id) REFERENCES files(id)
);
```

#### recognition_results 表

```sql
CREATE TABLE recognition_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_id TEXT NOT NULL,        -- 文件 ID
    text TEXT NOT NULL,           -- 识别文本
    language TEXT,                -- 检测语言
    confidence REAL,              -- 置信度
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (file_id) REFERENCES files(id)
);
```

### D. 错误码参考

| 错误码 | 含义           | 解决方案           |
| ------ | -------------- | ------------------ |
| 400    | 请求参数错误   | 检查请求参数       |
| 404    | 资源不存在     | 检查资源 ID        |
| 413    | 文件过大       | 压缩文件或升级服务 |
| 415    | 不支持的格式   | 转换为支持的格式   |
| 429    | 请求过于频繁   | 等待后重试         |
| 500    | 服务器内部错误 | 联系管理员         |
| 503    | 服务不可用     | 稍后重试           |

### E. 参考资源

#### ASR 模型

- [Qwen3-ASR](https://github.com/QwenLM/Qwen3-ASR) - 阿里通义千问语音识别模型
- [Whisper](https://github.com/openai/whisper) - OpenAI 通用语音识别模型
- [FunASR](https://github.com/alibaba-damo-academy/FunASR) - 阿里达摩院语音识别工具包
- [Paraformer](https://github.com/alibaba-damo-academy/FunASR/tree/main/models/paraformer) - 非自回归语音识别模型
- [SenseVoice](https://github.com/alibaba-damo-academy/FunASR/tree/main/models/sensevoice) - 多语言情感识别模型

#### 音频处理

- [pyannote.audio](https://github.com/pyannote/pyannote-audio) - 说话人分离工具
- [Spleeter](https://github.com/deezer/spleeter) - 音源分离工具
- [Demucs](https://github.com/facebookresearch/demucs) - 高质量音源分离
- [ffmpeg](https://ffmpeg.org/documentation.html) - 音视频处理工具
- [librosa](https://librosa.org/doc/) - 音频分析库

#### 翻译模型

- [NLLB](https://github.com/facebookresearch/fairseq/tree/nllb) - Meta 无语言障碍翻译
- [DeepL API](https://www.deepl.com/docs-api/) - 高质量商业翻译 API

#### 开发框架

- [FastAPI 文档](https://fastapi.tiangolo.com/)
- [React 文档](https://react.dev/)
- [Vite 文档](https://vitejs.dev/)
- [Tailwind CSS 文档](https://tailwindcss.com/docs/)
- [TypeScript 文档](https://www.typescriptlang.org/)
- [Electron Builder](https://www.electron.build/)

---

_本路线图将根据项目进展持续更新_

_最后更新日期：2026-03-03_
