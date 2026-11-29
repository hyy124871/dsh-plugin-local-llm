# 本地模型 · dsh-plugin-local-llm

给 **DeepSeek Harness** 的本地模型插件：下载或导入 GGUF，用 **llama.cpp** 在本机运行，再通过内置 OpenAI 兼容网关接入 Harness 模型下拉。无需手填 API Key。

当前版本：`1.0.0`（正式版）。

## 1.0.0 正式版

- **本地 GGUF**：多源下载、断点续传、本地导入、自选模型目录；内置 Windows CPU llama.cpp 运行时，装好即用。
- **硬件自适应**：按显存/内存给出 `质量优先 / 均衡 / 省显存` 三档，自动决定 GPU 层数、上下文长度和 KV 量化。
- **兼容网关**：OpenAI/Ollama 兼容接口、工具桥、JSON Schema 校验、统一错误码、SSE 与 TTFT 统计。
- **本地创作**：内置 stable-diffusion.cpp，支持 SD、Qwen-Image、Wan、MiniMax H3 图片与视频，不依赖 ComfyUI/Python/云 API。
- **网页与代码**：当前模型直接写 HTML 或源码，插件只做清理、补全和落盘，不使用固定模板。
- **可观测性**：`/metrics` 输出 Prometheus 指标，`/stats` 返回 JSON 快照；支持局域网 API 服务。

## 功能

- **模型管理**：Qwen、Kimi、Spark、GLM-5.3、Llama、MiniCPM 等 GGUF 多源下载；支持本地文件导入、自选模型目录；厂商分组默认全部折叠，可一键展开/收起。
- **局域网 API**：设置页新增「API 服务」，可开关、改端口、随机生成/查看 API Key，同时提供 OpenAI 与 Ollama 兼容接口；默认只在本机监听，开启后允许局域网设备调用。
- **媒体模型**：SD-Turbo（本机 2GB 显存可跑）、SD1.5（图片模型，AnimateDiff 运动模块只作实验归档），以及 Qwen-Image 2.1、Wan 2.2、MiniMax H3 等高档位模型；权重下载到插件自己的 `media/models/<家族 id>/` 目录。
- **本地创作**：插件自带 stable-diffusion.cpp 推理引擎（Windows Vulkan x64，约 30MB，首次生成自动下载并解压），不依赖 ComfyUI / Python / 云 API；在「本地创作」页输入提示词即可真实生图。视频需要先下载 MiniMax H3 或 Wan 权重，再在 Harness 模型下拉选择；AnimateDiff 只作为实验归档，不出现在视频模型下拉。
- **网页生成**：网页请求由**当前选中的本地模型直接编写 HTML/CSS/JS 代码**，插件只做代码围栏清理、缺失闭合标签补全和最小文档外壳包装，不再使用固定主题模板；输出到 `media/outputs/page-*.html` 并返回可打开链接。
- **思考过程可见**：本地网关默认把模型的 `reasoning_content` 透传给 Harness，对话里显示「思考」折叠块；可在「生成」页关闭，改走直答。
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

解压 `dsh-plugin-local-llm-1.0.0.zip` 到：

```text
%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-plugin-local-llm
```

或在 profile 的 `package.json` 中使用 `link:` 指向源码目录。

### 从 GitHub 安装

```powershell
cd "$env:USERPROFILE\.dsh\profiles\desktop"
npm install github:hyy124871/dsh-plugin-local-llm#v1.0.0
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
5. 模型名可以用 `/v1/models` 返回的 `id`（短名，如 `qwen3.8-2b-distill-q4_k_m`）、`canonical_id`（如 `local-qwen3.8-2b-distill-q4_k_m`），也可以直接用显示名（如 `Qwen3.8 2B Distill · Q4_K_M · 4-bit`）；API 会统一映射到同一个模型。

### 在对话框里生图 / 生视频

1. 模型下拉的「本地模型」分组只显示**已经下载完成**的媒体模型：SD-Turbo 显示「SD-Turbo」，SD1.5 显示「SD1.5」，Qwen-Image 下载完成后显示原模型名；MiniMax H3、Wan 等视频权重下载完成后才会自动出现，没下载的条目不显示。
2. 选中模型后直接在输入框写提示词（视频建议写成「生成视频：画面描述」）并发送；回复里会出现图片或视频链接。
3. **发送时可附图片**：图片模型全部支持以图生图——SD-Turbo / SD1.5 走 `-i` + `--strength`，Qwen-Image 2.1 走参考图 `-r`（它的 `--strength` 不控制保真度）。视频按架构区分：Wan 2.2 TI2V 5B / Wan 2.2 I2V 14B 用单图首帧；MiniMax H3 FL2VA 可只给首帧，也可给首帧+尾帧两张；H3 Ref2VA 用 `-r` 参考图（最多附 2 张）；Wan 2.1 T2V、Wan 2.2 T2V 14B 是纯文生视频，Harness 会只给 text 能力；Wan Animate 需要参考视频+角色图，不能只靠一张图片。附件元信息（`Image ... sha256 ...`）会被网关剥离，不会混进画面提示词。
4. 输入框左侧不再放「生图 / 生视频」按钮，避免和普通对话混淆。
5. 生成时输入框上方的消息流里会出现浅蓝色「正在思考」折叠块：载入模型时显示流光进度，采样后显示真实步骤百分比、引擎日志和已用时间；完成后同一位置显示结果、文件名和下载按钮。进度只取引擎真实百分比，不再用墙钟时间估到 94%，百分比统一取整显示。生成完成后底部状态卡约 2.4 秒自动收起，聊天里的结果卡保留。
6. 网关只把**真实用户消息**当画面提示词，自动跳过 `runtime-context`、`skill-catalog`、`time-context`；`time-context` 里的 `Asia/Shanghai` 会被 SD-Turbo 误条件成地图。用户没有明确要黑白/素描时，自动追加 `color photograph, natural colors`，避免默认出灰调照片。
7. **速度默认值按模型走**：SD-Turbo 文生图 4 步、≤384 小图图生图 2 步；SD1.5 12 步；Qwen-Image 基线 20 步、Turbo/Lightning 8 步；Wan 4-step LoRA 档 4 步；H3 Turbo 8 步、H3 Ref2VA Turbo 4 步；Wan 视频默认 16 帧 / 16fps，H3 默认 22 帧 / 24fps（满足 H3 的 `(N-5) % 17 == 0` 约束）。512 图生图仍保持 4 步，避免 SD-Turbo 把结构画成绒毛/噪点。蒸馏档和 LoRA 档会比基线少很多采样步，这是当前真实的提速来源；模型没下载时仍不会出片。

### 本地创作（真实生图 / 生视频）

1. 设置 → 本地模型 → 本地创作。
2. 先点「准备引擎（约 30MB）」；这是插件自带的 `stable-diffusion.cpp` Windows Vulkan 运行时，不需要另外安装 ComfyUI 或 Python。
3. 点「下载 SD-Turbo 4.9GB」。SD-Turbo 4 步出 512×512 图。
4. 视频模型需要先在「下载模型」里下载对应权重（H3 约 34.5GB、Wan 2.2 5B 约 16.9GB、Wan 2.1 1.3B 约 9.4GB），然后回到 Harness 模型下拉选中它，发送「生成视频：…」。未下载时网关会直接返回“还没下载完整”，不会假装生成。
5. 结果会保存到 `%USERPROFILE%\.dsh\local-llm\media\outputs`；可下载或打开最近生成。

> 本机 MX250 2GB 实测：SD-Turbo 512×512 / 4 步约 2 分 8 秒；384×384 / 2 步约 1 分 39 秒。512×512 / 2 步虽然约 1 分 42 秒，但会把猫画成绒毛/噪点，因此 2 步快速档只给 ≤384 小图。AnimateDiff 视频档在本机 2GB 显存 / CPU 上会退化成彩色噪点，已从视频下拉移除；SD1.5 仍作为图片模型保留。Qwen-Image 20B / Wan 14B / H3 33B 需要更大显存或长时间 CPU 推理，不建议在 2GB 显存机器上直接跑。

### 思考过程

设置 → 本地模型 → 生成 → 「显示思考过程」默认开启。开启后 Harness 对话里会出现「思考」折叠块；网关会给 reasoning 设 512 token 预算，避免小模型把正文吃空。关闭后网关强制 `reasoning_effort=none`，走直答。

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

- **本地推理只覆盖小模型**：插件内置的 stable-diffusion.cpp 已能真实跑 SD-Turbo 生图；视频只接入 MiniMax H3 / Wan 系列，AnimateDiff 作为实验归档、不再作为视频生成模型。Qwen-Image 20B / Wan 14B / H3 33B 需要大显存或长时间 CPU 推理，本机 MX250 2GB 不跑。视频在 CPU 上按「分钟」计时，默认约 1 秒（Wan 16 帧 / 16fps、H3 22 帧 / 24fps），优先保证能出片。
- **API 服务与内部网关分离**：内部网关固定 `127.0.0.1:18081` 给 Harness 用；对外 API 默认 `18082`，开启局域网后需要系统防火墙放行。
- Kimi K2.6 官方为 1T 总参 / 32B 激活，没有 2.8B 版本；目录中的 `Kimi-VL A3B` 是 16B 总参 / 2.8B 激活，不是 K2.6。
- Kimi-VL 目前只接文本部分，未接 mmproj 视觉投影。
- 超大模型（>内存）会回退到 mmap，速度受硬盘限制。
- 本轮按用户要求未适配 Harness 新版本；本机 Harness 尚未下载/更新。

## License

MIT

