# Study Studio

Study App 结合人工智能技术，提供高效的多媒体学习体验。

音频学习时，将音频文件进行语音识别，生成识别文本，字幕和歌词。

- 识别文本：用来作为基础笔记，为学习都提供最初始的素材。
- 歌词文件：辅助音频进行学习。

视频学习时，先从视频中提取音频文件，再将音频文件拆分成多个小的音频文件，然后进行语音识别，生成识别文本，字幕和歌词。

- 字幕文件：辅助视频进行学习。

使用关系表记录：0. 视频：原始视频、配音视频、字幕视频

1. 音频：原始音频、转换后音频、配音后音频，所属视频ID
2. 音频歌词：所属音频ID、
3. 音频字幕：所属视频ID

音色预览

1. 音色预览文本管理，CRUD。
2. 批量生成预览音频：
- 为所有音色逐个生成，每个预览文本都要和音乐生成一个预览音频。也就是预览文本数*音色数个音频。
- 如果音色已经有预览音频，跳过
3. 为单个音色批量生成预览音频
4. 为单个音色、单个预览文本生成预览音频

1. 音色列表添加搜索，根据音色名称搜索。

## 功能特性

### 语音识别

- 子文件：识别时，将音频文件拆分成多个小的音频文件。子文件只有识别的文本记录，没有歌词文件、字幕文件。
-

### 音频文件合并

- 支持 MP3、WAV、FLAC、AAC、OGG、M4A、WMA、OPUS 等常见格式
- 按用户指定顺序进行音频流拼接
- 保持原始音频质量参数（比特率、采样率等）
- 支持输出格式配置

### 视频文件合并

- 支持 MP4、AVI、MKV、MOV、WMV、FLV、WEBM、M4V、MPG、MPEG 等常见格式
- 视频流和音频流同步拼接
- 确保画面流畅，音画同步
- 支持不同分辨率视频的统一处理
- 支持输出格式配置

### 用户界面

- 批量文件选择
- 文件顺序调整（上移/下移）
- 实时进度指示和状态反馈
- 合并选项配置（格式、质量等）
- 友好的错误提示

### 其他功能

- 任务取消操作
- 文件保存路径选择
- 自动文件命名（包含"merged"字样）

## 系统要求

- Python 3.7+
- FFmpeg（必需）
- SoX（必需，用于部分音频处理流程）

## 安装

### 1. 安装 FFmpeg

#### Windows

1. 下载 FFmpeg: https://ffmpeg.org/download.html
2. 解压到任意目录（如 `C:\ffmpeg`）
3. 将 `bin` 目录添加到系统 PATH 环境变量

#### macOS

```bash
brew install ffmpeg
```

#### Linux (Ubuntu/Debian)

```bash
sudo apt update
sudo apt install ffmpeg
```

### 2. 验证 FFmpeg 安装

```bash
ffmpeg -version
```

### 3. 安装 SoX

#### Windows

1. 下载并安装 SoX: http://sox.sourceforge.net/
2. 将 SoX 安装目录（包含 `sox.exe`）加入系统 PATH
3. 重新打开终端/IDE 后再运行项目

#### macOS

```bash
brew install sox
```

#### Linux (Ubuntu/Debian)

```bash
sudo apt update
sudo apt install sox
```

### 4. 验证 SoX 安装

```bash
sox --version
```

如果仍看到 `SoX could not be found`（尤其是在虚拟环境中）：

1. 先确认当前终端能找到二进制：`which sox`（Windows 用 `where sox`）
2. 若找不到，请检查 PATH 是否包含 SoX 安装目录
3. 若系统能找到但 Python 仍报错，请重启 IDE/终端并重新激活虚拟环境后再试
4. 可在运行前临时指定 PATH（示例）：

```bash
export PATH="/usr/local/bin:$PATH"
uv run python lesson.py input_video.mp4
```

### 5. 运行程序

- 主程序

```bash
uv run python main.py
```
- 视频译制程序

```bash

uv run python lesson.py input_video.mp4                          # 完整译制
uv run python lesson.py input_video.mp4 --output out_cn.mp4      # 指定输出
uv run python lesson.py input_video.mp4 --no-dub                 # 仅字幕
uv run python lesson.py input_video.mp4 --num-speakers 2         # 指定说话人数
uv run python lesson.py input_video.mp4 --model google/gemini-2.5-flash  # 换翻译模型

# 模式一：译制为中文（默认），适用于英/日/韩等非中文视频
uv run python lesson.py lecture.mp4
uv run python lesson.py lecture.mp4 --target zh

# 模式二：译制为英文，适用于中/日/韩等非英文视频
uv run python lesson.py lecture.mp4 --target en
```

## 使用方法

1. **添加文件**：点击"添加文件"按钮选择要合并的媒体文件
2. **调整顺序**：使用"上移"/"下移"按钮调整文件合并顺序
3. **配置选项**：选择输出格式、是否重新编码等
4. **开始合并**：点击"开始合并"按钮，选择保存位置
5. **等待完成**：查看进度条和状态信息，等待合并完成

## 项目结构

```
.
├── main.py                 # 主入口文件
├── media_merger/           # 核心模块
│   ├── __init__.py
│   ├── core.py            # 合并核心逻辑
│   ├── file_manager.py    # 文件管理
│   ├── gui.py             # 图形界面
│   └── exceptions.py      # 自定义异常
├── requirements.txt        # 依赖文件
└── README.md              # 说明文档
```

## 技术说明

- 使用 FFmpeg 的 concat 协议进行无损合并
- 默认使用流复制模式（快速且无损）
- 重新编码模式用于处理不同格式的文件
- 支持后台线程执行，界面不卡顿

## 许可证

MIT License


## TODO

- [ ] 生成的歌词和字幕缺少最后一句。
