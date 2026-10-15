# 模型问题排查

本文档帮助您解决与 AI 模型相关的问题。

## 模型存储位置

本项目的 **ASR** 与 **TTS** 模型统一存放在项目目录下的 `data/models` 中，并按 HuggingFace 的 `组织/模型名` 保持子目录结构，例如：

- `data/models/Qwen/Qwen3-ASR-1.7B`
- `data/models/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice`
- `data/models/Qwen/Qwen3-TTS-12Hz-1.7B-Base`
- `data/models/Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign`

首次使用某模型时，若本地不存在会自动从 HuggingFace Hub 下载到上述路径。若您曾在默认缓存（如 `~/.cache/huggingface/hub`）中下载过，可删除旧缓存让程序重新下载到 `data/models`，或将对应 snapshot 目录拷贝到 `data/models/Qwen/<模型名>` 后直接使用。

## 模型加载问题

### 问题：模型加载失败

**症状：**
- 启动时报错
- 提示模型文件不存在

**可能原因：**
- 模型文件未下载
- 模型路径配置错误
- 网络问题导致下载失败

**解决方案：**

1. **检查模型文件**
   ```bash
   # 本项目模型存放在 data/models 下（ASR、TTS 均在此）
   ls -la data/models/Qwen/
   ```

2. **手动下载模型**
   ```python
   from modelscope import snapshot_download
   snapshot_download('Qwen/Qwen3-ASR-1.7B')
   ```

3. **检查网络连接**
   - 确认能访问 HuggingFace/ModelScope
   - 使用代理或镜像站点

### 问题：内存不足

**症状：**
- 加载模型时崩溃
- 提示 Out of Memory

**内存需求：**
| 模型 | 最小内存 | 推荐内存 |
|------|----------|----------|
| Qwen3-ASR-1.7B | 8 GB | 16 GB |
| 其他大模型 | 16 GB+ | 32 GB+ |

**解决方案：**
1. 增加系统内存
2. 使用较小的模型
3. 启用模型量化

### 问题：GPU 内存不足

**症状：**
- CUDA out of memory 错误
- GPU 利用率过高

**解决方案：**

1. **清理 GPU 缓存**
   ```python
   import torch
   torch.cuda.empty_cache()
   ```

2. **使用 CPU 模式**
   - 系统会自动降级到 CPU
   - 识别速度会变慢

3. **减少批处理大小**
   - 降低并发处理数量
   - 分批处理请求

## 识别问题

### 问题：识别速度慢

**症状：**
- 识别需要很长时间
- 录音识别耗时较长

**性能优化：**

1. **启用 GPU 加速**
   ```bash
   # 检查 CUDA
   python -c "import torch; print(torch.cuda.is_available())"
   ```

2. **优化音频长度**
   - 分割长音频
   - 使用适当的采样率

3. **系统优化**
   - 关闭其他程序
   - 增加系统资源

### 问题：识别结果异常

**症状：**
- 输出乱码
- 结果为空
- 内容不相关

**可能原因：**
| 原因 | 解决方案 |
|------|----------|
| 音频无语音 | 确认音频内容 |
| 语言不匹配 | 检查语言设置 |
| 模型损坏 | 重新下载模型 |
| 音频格式问题 | 转换音频格式 |

### 问题：识别中断

**症状：**
- 识别过程中停止
- 显示超时错误

**解决方案：**
1. 检查服务器日志
2. 增加超时设置
3. 分割长音频

## 模型更新

### 检查模型版本

```python
from transformers import AutoModel
model = AutoModel.from_pretrained("Qwen/Qwen3-ASR-1.7B")
print(model.config._name_or_path)
```

### 更新模型

本项目的模型在 `data/models` 下。若要强制重新下载某个模型，可删除对应子目录后再次使用该功能，程序会自动重新下载，例如：

```bash
# 删除本地 TTS CustomVoice 模型后，下次使用 TTS 时会自动重新下载
rm -rf data/models/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice
```

## 模型配置

### 修改模型参数

在配置文件中可以调整：

| 参数 | 说明 | 默认值 |
|------|------|--------|
| model_name | 模型名称 | Qwen3-ASR-1.7B |
| device | 运行设备 | auto |
| precision | 精度 | float16 |

### 使用不同模型

```python
# 修改配置使用其他模型
model_name = "other-model-name"
```

## 性能监控

### 查看资源使用

```bash
# GPU 使用情况
nvidia-smi

# CPU 和内存
htop
```

### 日志分析

查看服务日志了解模型状态：

```
INFO: Loading model Qwen3-ASR-1.7B...
INFO: Model loaded successfully
INFO: Using device: cuda
```

## 常见错误

### 错误：CUDA not available

```
WARNING: CUDA not available, using CPU
```

**解决方案：**
1. 安装 CUDA Toolkit
2. 安装 CUDA 版本的 PyTorch
3. 检查 GPU 驱动

### 错误：Model not found

```
OSError: Can't load model 'xxx'
```

**解决方案：**
1. 检查模型名称是否正确
2. 确认网络连接
3. 手动下载模型

### 错误：Tokenization error

```
TokenizationError: Unable to tokenize input
```

**解决方案：**
1. 检查输入音频格式
2. 确认音频长度
3. 重启服务

## 相关文档

- [常见问题排查](common-issues.md)
- [音频问题排查](audio-issues.md)
- [安装指南](../getting-started/installation.md)
