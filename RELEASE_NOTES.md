# 1.0.0

本地模型插件首个正式版。

## 主要能力

- 下载或导入 GGUF，用 llama.cpp 在本机推理，通过内置 OpenAI 兼容网关接入 DeepSeek Harness。
- 按显存和内存自动选择 GPU 层数、上下文长度与 KV 量化，提供质量优先、均衡、省显存三档。
- 支持 OpenAI / Ollama 兼容接口、局域网 API、工具桥、JSON Schema 校验和统一错误码。
- 内置 stable-diffusion.cpp，支持 SD、Qwen-Image、Wan、MiniMax H3 图片与视频生成。
- 网页与代码由当前模型直接编写，插件负责清理、补全和落盘，不使用固定模板。
- `/metrics` 输出 Prometheus 指标，`/stats` 返回请求、TTFT、吞吐与错误统计。

## 安装

下载 `dsh-plugin-local-llm-1.0.0.zip`，解压到：

```text
%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-plugin-local-llm
```

或：

```powershell
cd "$env:USERPROFILE\.dsh\profiles\desktop"
npm install github:hyy124871/dsh-plugin-local-llm#v1.0.0
```
