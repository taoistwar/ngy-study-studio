# 安装指南

本指南将帮助您安装和配置 ASR App 语音识别服务。

## 系统要求

### 硬件要求

| 配置项 | 最低要求 | 推荐配置 |
|--------|----------|----------|
| CPU | 4 核心 | 8 核心以上 |
| 内存 | 8 GB | 16 GB 以上 |
| 存储 | 10 GB 可用空间 | SSD 硬盘 |
| GPU | 无（可用 CPU） | NVIDIA GPU (CUDA 支持) |

### 软件要求

| 软件 | 版本要求 | 说明 |
|------|----------|------|
| Python | 3.10+ | 后端运行环境 |
| Node.js | 18+ | 前端开发/桌面端 |
| ffmpeg | 6.x | 音频处理 |

## 安装步骤

### 1. 克隆项目

```bash
git clone https://github.com/your-repo/asr-app.git
cd asr-app
```

### 2. 安装 Python 依赖

推荐使用 `uv` 包管理器：

```bash
# 安装 uv
pip install uv

# 创建虚拟环境并安装依赖
uv venv
source .venv/bin/activate  # Linux/macOS
# .venv\Scripts\activate  # Windows

uv pip install -r requirements.txt
```

或使用传统 pip：

```bash
python -m venv .venv
source .venv/bin/activate  # Linux/macOS
# .venv\Scripts\activate  # Windows

pip install -r requirements.txt
```

### 3. 安装音频处理工具

**Linux (Ubuntu/Debian):**
```bash
sudo apt update
sudo apt install ffmpeg
```

**macOS:**
```bash
brew install ffmpeg
```

**Windows:**
下载并安装 [ffmpeg](https://ffmpeg.org/download.html)，确保添加到系统 PATH。

### 4. 验证安装

```bash
# 检查 Python 版本
python --version  # 应显示 3.10+

# 检查 ffmpeg
ffmpeg -version

# 运行测试
python test/torch_test.py
```

## GPU 加速配置（可选）

### NVIDIA GPU 设置

1. **安装 CUDA Toolkit**

   访问 [NVIDIA CUDA 下载页面](https://developer.nvidia.com/cuda-downloads)，根据系统选择对应版本。

2. **安装 PyTorch CUDA 版本**

   ```bash
   # 卸载 CPU 版本
   pip uninstall torch

   # 安装 CUDA 版本（以 CUDA 11.8 为例）
   pip install torch --index-url https://download.pytorch.org/whl/cu118
   ```

3. **验证 GPU 支持**

   ```bash
   python -c "import torch; print(torch.cuda.is_available())"
   # 输出 True 表示 GPU 可用
   ```

## 启动服务

### 启动后端服务

```bash
python main.py
```

或使用 uvicorn：

```bash
uvicorn main:app --host 0.0.0.0 --port 7860
```

### 启动前端开发服务器（可选）

```bash
cd gui
npm install
npm run dev
```

### 访问服务

- Web 界面：http://localhost:7860
- API 文档：http://localhost:7860/docs

## 常见安装问题

### 问题：pip 安装速度慢

**解决方案：** 使用国内镜像源

```bash
pip config set global.index-url https://pypi.tuna.tsinghua.edu.cn/simple
```

### 问题：torch 安装包过大

**解决方案：** torch 包约 2GB，是正常大小。使用 GPU 版本时会更大。

### 问题：ffmpeg 命令找不到

**解决方案：** 
- 确认 ffmpeg 已安装
- 检查是否已添加到系统 PATH
- 重启终端或 IDE

## 下一步

安装完成后，请继续阅读：

- [快速入门](quick-start.md) - 5 分钟快速上手
- [首次识别](first-recognition.md) - 完成第一次语音识别
