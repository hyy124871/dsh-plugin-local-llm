# 本地模型 · dsh-plugin-local-llm

给 **DeepSeek Harness** 的本地模型插件：下载或导入 GGUF，用 **llama.cpp** 在本机运行，再通过内置 OpenAI 兼容网关接入 Harness 模型下拉。无需手填 API Key。

当前版本：`1.0.0-internal`（本地 1.0.0 内测，不发布到 GitHub）。

## 功能

- **模型管理**：Qwen、Kimi、Spark、GLM-5.3、Llama、MiniCPM 等 GGUF 多源下载；支持本地文件导入、自选模型目录；厂商分组默认全部折叠，可一键展开/收起。
- **局域网 API**：设置页新增「API 服务」，可开关、改端口、随机生成/查看 API Key，同时提供 OpenAI 与 Ollama 兼容接口；默认只在本机监听，开启后允许局域网设备调用。
- **媒体模型**：Qwen-Image 2.1、Wan 2.2、MiniMax H3 及蒸馏/量化档，下载到插件自己的 `media/models/<家族 id>/` 目录；支持自选媒体目录、占用统计和单条/批量记录清理。
- **生成等待动画**：生图/生视频与本地试聊使用浅蓝色渐变占位卡，带百分比进度和流光动效。
- **更多镜像**：下载源新增 AIFastHub；文本自动顺序为 `hf-mirror → AIFastHub → ModelScope → HF 官方`，生图视频自动顺序为 `hf-mirror → AIFastHub → HF 官方`。
- **硬件自适应**：按显存/内存自动决定 GPU 层数、上下文长度、线程数和 KV 缓存类型。Spark-X2.6 的滑动窗口结构按真实 KV 估算，1M 上下文在 16GB 机器上约占 3.9GB（q4_0）。
- **稳定切换**：蓝绿启动新服务，健康后再回收旧进程；切换时等待在飞请求结束，避免 502；同模型健康检查 8 秒缓存，连续对话少一轮探测。
- **下载记录**：下载页可删除单条记录或清空已完成记录，只清历史、不删已下载分片。
- **零配置接入**：自动生成 provider 和凭据，写入 Harness 模型菜单；支持思考强度选择。


## 环境

- DeepSeek Harness Desktop
- Windows x64（主要验证环境）；其他平台需自备 llama.cpp 运行时
- Node.js >= 22
- 建议 16GB 内存；小模型可在 8GB 机器上 CPU 运行

## 安装

### 从本地 zip 安装（推荐）

解压 `dsh-plugin-local-llm-1.0.0-internal.zip` 到：

```text
%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-plugin-local-llm
```

或在 profile 的 `package.json` 中使用 `link:` 指向源码目录。

### 从 GitHub 安装

本版是本地内测，未推送 GitHub。远端仓库若仍是旧版，请勿用下面命令覆盖本地内测：

```powershell
cd "$env:USERPROFILE\.dsh\profiles\desktop"
npm install github:hyy124871/dsh-plugin-local-llm
```

## 快速开始

1. 打开 Harness「设置 → 本地模型」。
2. 在「下载模型」选择模型和量化档；16GB 内存建议先选 `Qwen3.5 0.8B Q4_K_M` 或 `Qwen3.8 2B Q4_K_M`。
3. 下载完成后点「启动」，再点「设为默认」。
4. 回到对话页，模型下拉会出现「本地模型」。

### 局域网 API

1. 设置 → 本地模型 → API 服务。
2. 打开「启用 API 服务」和「允许局域网访问」，端口默认 `18082`。
3. 点「随机生成」创建 API Key，保存并应用。
4. 其他设备用 `http://<本机局域网IP>:18082/v1`（OpenAI）或 `http://<本机局域网IP>:18082`（Ollama），并带 `Authorization: Bearer <Key>` 或 `x-api-key`。

### 生图 / 生视频模型

1. 设置 → 本地模型 → 媒体模型。
2. 选择插件自己的媒体模型目录；留空时默认落在 `%USERPROFILE%\.dsh\local-llm\media\models`。
3. 展开 Qwen / MiniMax 厂商，选择 Qwen-Image 2.1、Wan 2.2 或 H3 的量化/蒸馏档下载。
4. 下载完成会落到 `<媒体目录>/<家族 id>/<权重文件>`；插件不写入任何外部应用目录。

## 速度参考

本机：i5-10210U（4 核）、15.8GB 内存、MX250 2GB，CPU-only：

| 模型 | 量化 | 输出速度 |
|---|---|---:|
| Qwen3.5 0.8B | Q4_K_M | ~36 tok/s |
| Qwen3.8 2B | Q4_K_M | ~9.7 tok/s |
| Spark-X2.6 1.7B | Q4_K_M | ~3 tok/s @1M，~8.6 @64K |

2B 模型在 4 核 CPU 上已接近内存带宽上限；要更快请选 0.8B。

## 目录

```text
src/          插件服务端：目录、下载、运行时、网关、Harness 接入
lib/client.js 设置页 UI
assets/       图标
scripts/      本地探针与自测
```

## 已知限制

- **生图/生视频不在插件内推理**：插件负责下载并管理本地权重，保存到自己的媒体目录；媒体生成接口尚未接入。本机 MX250 2GB 只能下载/排队，Wan 14B、H3 级别需要 8GB+ 显存。
- **API 服务与内部网关分离**：内部网关固定 `127.0.0.1:18081` 给 Harness 用；对外 API 默认 `18082`，开启局域网后需要系统防火墙放行。
- Kimi K2.6 官方为 1T 总参 / 32B 激活，没有 2.8B 版本；目录中的 `Kimi-VL A3B` 是 16B 总参 / 2.8B 激活，不是 K2.6。
- Kimi-VL 目前只接文本部分，未接 mmproj 视觉投影。
- 超大模型（>内存）会回退到 mmap，速度受硬盘限制。
- 本轮按用户要求未适配 Harness 新版本；本机 Harness 尚未下载/更新。

## License

MIT
