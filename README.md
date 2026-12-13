# 本地模型 · 把 AI 装进自己的电脑

**DeepSeek Harness 的本地模型插件。** 不用注册云账号，不用把聊天内容发到别人的服务器；下载一个模型，就能在这台电脑上离线对话、写作、读文档、生成图片和短视频。

当前版本：`1.0.6-Beta`。插件显示名为 `本地模型 · 1.0.6 Beta`。

> 1.0.6 起内置两套可替换运行时：**Stratum 分层 GGUF**（文本推理）与 **Tela / MiniMax-H3**（视频生成）。两套都走外部本地目录，插件只负责检测、启动、状态和任务桥接，不复制它们的引擎与模型。

---

## 这是什么

- **离线可用**：模型文件下载到本机后，断网也能聊天、总结、写代码。
- **数据不出门**：对话、文档、生成结果都在你的电脑里；联网只用于下载模型和检查更新。
- **装好就能用**：常规模式自带 Windows 运行引擎（llama.cpp / Stratum），不需要装 Python、CUDA、ComfyUI；Tela 是可选的外部视频运行时，使用它自己目录里的 Python，不装也不影响常规模式。本地模型不用填 API Key，想接云端媒体时再填。
- **会看电脑配置**：根据内存和显存推荐合适的模型，配置不够时自动降档，不会硬塞一个跑不动的模型。
- **还能创作**：内置图片与视频引擎，输入一段描述就能生成图片；视频模型下载后可生成短片。

## 适合谁

- 想在自己的电脑上体验 AI，但不想把隐私内容上传到云端的人。
- 经常出差、断网，仍需要写作、翻译、整理资料的人。
- 想给孩子或家人一个“不联网也能用的 AI 助手”的人。
- 愿意折腾模型、量化、接口和本地部署的进阶用户。

## 五分钟上手

1. 安装插件（见下方“安装”）。
2. 打开 Harness，进入 **设置 → 本地模型**。
3. 点 **下载模型**，先选推荐档。一般电脑从 `Qwen3.5 0.8B` 或 `Qwen3.8 2B` 开始最稳。
4. 下载完成后点 **启动**，再点 **设为默认**。
5. 回到对话页，在模型下拉里选择 **本地模型**，就可以开始聊天了。

> 第一次加载模型会慢一些，之后会快很多。小模型在普通笔记本上也能跑，大模型需要更多内存或显存。

## 主要功能

### 对话与写作

- 下载、导入、切换本机模型；支持分片模型和多种量化档。
- 下载任务支持暂停/继续、实时速度与剩余时间、优先级和空闲时段计划；重启后不会偷跑流量。
- 模型库支持别名、收藏、备注评分、体检、CSV/JSON 清单导出，以及按最久未使用生成清理计划（收藏和运行中的不会被清理）。
- 自动适配电脑配置，给出“质量优先 / 均衡 / 省内存”三档方案。
- 长对话自动压缩，尽量不丢上下文；可查看当前对话占用了多少空间。
- 重要信息可以“钉住”，跨会话记忆默认关闭，开启后只注入最近 3 条；压缩历史只记字数与段名，不存正文。
- 可关闭“思考过程”，让小模型回答更快；也可保留，方便观察推理。

### 文档与资料

- 可以把一个文件夹建成资料库，让模型回答时参考里面的内容。
- 支持本地全文检索，不依赖云端向量服务。
- 对话里可以自动带上相关资料片段，适合说明书、笔记、项目文档。

### 图片与视频

- 内置图片生成引擎，输入描述即可生成图片；不需要 ComfyUI 或 Python。
- 支持图生图、参考图、首尾帧等玩法；视频模型下载后在模型下拉里选择。
- 生成结果保存在本机，可下载、收藏、复现。
- 可选接云端媒体 API：生图走 OpenAI 兼容的 `/images/generations`，带参考图走 `/images/edits`；生视频走通用异步任务（提交、轮询、下载）。
- 内置 40 个图片/视频玩法模板，填两三个空就能套用；生成记录会标上玩法名，画廊里能看出是本机还是云端生成。
- 2026-12 引擎升级到 `sd.cpp master-1232`：新增 **HunyuanVideo 1.5 T2V/I2V**（121 帧 720p、SSTA 加速）、**Ming-Image 0.2 Design**（2048×2048、RGBA 透明底）和 **SenseNova U1.6 Lite**（单文件 int8 实验档），全部走插件自带 `sd-cli`，不需要 ComfyUI 或 Python。
- **LongCat-Video / LongCat Avatar** 目前只做下载归档：sd.cpp 还没有 LongCat 视频架构，插件如实标「仅下载归档」，不伪装成可生成；LongCat-Image 已在 sd.cpp 支持范围内。
- **视频模型在哪下载**：设置 → 本地模型 → 更多 → **生图 / 视频模型** → 展开厂商（腾讯混元 / Qwen / MiniMax / 美团 LongCat / Stability）→ 点具体模型 → 「下载模型」。默认保存到 `%USERPROFILE%\.dsh\local-llm\media\models\<模型 id>`；例如 HunyuanVideo 1.5 T2V 为 4 个文件、27.2GB，页面会逐个显示文件名和体积。下载前先确认磁盘剩余空间。

### 驱动设置（按需下载 / 修复）

入口：**设置 → 本地模型 → 运行设置 → 驱动设置**。

- 一页显示 6 个驱动：**Strata / Stratum、Magnitude、llama.cpp、sd.cpp、FFmpeg、Tela**，带版本、路径、来源和安装状态。
- 默认包只内置 Stratum；llama.cpp、sd.cpp、FFmpeg 可直接点「下载 / 修复」，进度就在卡片里。
- Magnitude、Tela 需要安装包：可以粘贴 zip 下载链接，或选择本地 zip。只接受含目标可执行文件的包，解压后先校验，校验不过不会覆盖现有版本。
- 驱动装在 `%USERPROFILE%\.dsh\local-llm\runtime\`，不写系统目录；安装前会把旧目录改名为 `.old-*`，失败可回退。
- 装好后到「运行设置 → 速度与内存 → 运行引擎选择」切换文本引擎；媒体引擎在生成时自动使用。
- Magnitude 目前只完成安装与状态检测，还没有接成可选推理引擎；Tela 仍是外部运行时，增量升级包如果缺 `app/server.py` 会被拒绝。

### 离线引擎包（按引擎分开下载）

从 1.0.6-Beta 起，Release 里除了整包，还按引擎拆成独立 zip：

| 包 | 内容 | 大小 |
| --- | --- | ---: |
| `core` | 只含插件，不含引擎 | 1.5MB |
| `stratum` | 插件 + Stratum，默认推荐 | 16.8MB |
| `engine-stratum` | Strata / Stratum 分层 GGUF | 15.3MB |
| `engine-llamacpp-cpu` | llama.cpp CPU（b12606） | 25.7MB |
| `engine-llamacpp-vulkan` | llama.cpp Vulkan（b12606） | 39.6MB |
| `engine-sdcpp` | 新版 sd.cpp（生图 / 生视频） | 34.7MB |
| `engine-sdcpp-legacy` | 旧版 sd.cpp（兜底） | 32.3MB |
| `engine-disktui` | diskinfer / disktui 磁盘流式 | 2.4MB |
| `with-runtime` | 全部引擎 | 151.5MB |

- 引擎包解压到插件根目录（与 `package.json` 同一层），合并 `assets/runtime/...`；包内 `ENGINE-README.txt` 写了具体目标路径。
- `core` / `stratum` 是完整插件包，按原安装方式解压。
- Magnitude、Tela 需要你提供安装包，FFmpeg 走驱动页在线下载，所以没有内置离线包。

### 可替换运行时（1.0.6-Beta 起）

**Stratum 分层 GGUF（文本）**

- 在「性能与资源 → 运行引擎选择」里选「Stratum（分层 GGUF）」；路径留空时自动找插件内置 `assets/runtime/stratum/win-x64`、`C:\sb\build\bin`，也可以填 `stratum-server.exe`。
- 插件按 Stratum 的参数启动：`-m / --host / --port / -c / --parallel / --spec`，可选 `--kv-q4 / --no-kv-quant / --no-flash-attn / --no-cache`；不会把 llama.cpp 的 `--fit`、`--api-key` 等参数传过去。
- Stratum 没有 `/props`，面板里的上下文就按启动时 `-c` 显示，不伪装成实测；健康检查改读 `/health` 与 `/v1/models`。
- Stratum 的 OpenAI 接口不原生解析 `tools`，插件明确标成 `supportsTools:false`，工具调用走 Harness 的文本工具桥，避免误判。
- Stratum 默认加 `--no-cache`，避免上下文变短后旧 KV 位置残留导致 `decode 失败`；要复用前缀缓存需显式打开 `runtime.stratumCache=true`。`--spec` 只在显式打开 `runtime.speculative` 时追加。
- Strata 只适配 Qwen3.8-Flash、Qwen3.6-35B-A3B、Qwen4-35B-A3B、Ornith、HY-4、Inkling、Ling-3 等 MoE 家族；Qwen3.8-2B 这类稠密模型会自动回退 llama.cpp，并在日志写明原因，避免“深度求索中”长时间不出字。
- MinGW 构建的 exe 需要 `libstdc++-6.dll / libgcc_s_seh-1.dll / libwinpthread-1.dll`；插件会给本次子进程补 `C:\sb\mingw64\bin` 的 `PATH`，也可以把 DLL 放在 exe 同目录。

**Tela / MiniMax-H3（视频）**

- 在「媒体创作」里选「Tela 视频」，填写 `D:\tela-runtime` 与端口（默认 8770）；保存后可以启动、停止、检查状态。
- 插件调 Tela 的 `POST /api/jobs`、`GET /api/jobs/{id}`、`/api/health`，完成后把 `outputPath` / `outputUrl` 的产物下载到插件自己的媒体输出目录，最近生成和下载按钮照常可用。
- Tela 要求 NVIDIA `sm_80+`。MX 系列、GTX 10/16 系只能启动和看状态，真实生成会被 Tela 引擎拒绝；插件会在提交前给出明确原因，不伪造成功。
- Tela 的引擎、模型、Python 环境都留在原目录；插件不复制 500MB+ 的 `tela.exe` 和模型权重。

### 云端媒体 API（可选）

在「本地模型 → 媒体创作」里填写：

- `接口地址`：填到 `/v1`，例如 `https://api.openai.com/v1`。
- `API 密钥`：可以直接填，也可以放在环境变量 `DSH_MEDIA_API_KEY`；面板只显示掩码。
- `生图模型` / `生视频模型`：按供应商的模型 id 填；只填一个就只启用对应的能力。
- 生视频是通用异步接口：默认 `POST /videos` 提交，`GET /videos/{id}` 轮询，成功后从 `url` 或 `GET /videos/{id}/content` 下载；路径可以在配置里改。
- 云端生成不占本机显存，也不会停掉正在运行的文本模型；「纯本地模式」开启时会禁止云端生成。

### 给进阶用户

- 显存自适应：默认 `--fit on --fit-ctx 4096`，由运行时按空闲显存决定上下文与 offload 层数；显式设置 `ngl/ctx` 或在额外参数里手工写 `--fit` 时，插件自动让位并标注来源。
- 并发槽位：默认按显存分档 `--parallel`（≥12GB→4、≥8GB→2、其余 1），2 槽以上自动加 `--kv-unified`；网关 `maxConcurrent` 跟随服务端 `total_slots`。额外参数里手工写 `--parallel` 时完全以手工值为准，面板会标注“手工参数接管”。
- 长会话检查点：Spark-X2.6 这类滑窗模型默认加 `--ctx-checkpoints 8`，上下文滚过窗口时少重算；普通模型不追加。额外参数里手工写 `--ctx-checkpoints` 时插件不重复追加，面板会显示本次检查点数和来源。
- ngram 免草稿档：`--spec-type ngram-mod` 独立可选，不需要草稿权重；阈值 `n-min / n-max / n-match` 默认 48 / 64 / 24。只有「模型 < 2B + 长重复前缀」时才在面板给出建议，不会自动改配置；性能页明确标注“仅长重复文本有效”，并显示最近一次和累计的 drafts / 接受率。
- 性能页「推理参数 · 三组」：投机解码（类型 / n-min / n-max / n-match）、上下文（`--fit` / `--fit-ctx` / `--ctx-checkpoints`）、并发（`--parallel` / 网关 `maxConcurrent`）各自成组；每组显示「当前值 → 保存后值」、是否要重启、推荐来源，并可从 `server.json` 回显本次真实启动参数（鉴权值已脱敏）。本机可用 `node scripts/verify-d5-lifecycle.mjs` 复跑探针模型的生命周期验收。
- **速度参考（2026-12-13，Qwen3.5-0.8B Q4_K_M · 2048 ctx · 128 输出 · 3 次中位数，预热 1 次不计）**：

  | 后端 | 投机 | TTFT | 生成速度 | 常规题接受率 | 重复前缀接受率 | 内存 |
  |---|---|---:|---:|---:|---:|---|
  | CPU 4 线程 | 关 | 298.5 ms | 27.30 tok/s | — | — | RSS 1,020 MiB |
  | CPU 4 线程 | ngram-mod | 347.6 ms | 23.87 tok/s | 17.1% | 100%（125/125） | RSS 1,156 MiB |
  | MX250 Vulkan | 关 | 220.8 ms | 42.16 tok/s | — | — | 显存 607 MiB |
  | MX250 Vulkan | ngram-mod | 216.0 ms | 41.78 tok/s | 56.1% | 100%（125/125） | 显存 626 MiB |

  机器：i5-10210U / 16GB / MX250 2GB；llama.cpp b12606，GPU 用 `-ngl 99 --device Vulkan1 --fit off`。GPU 生成约为 CPU 的 1.54x，TTFT 低 26%。ngram-mod 只在重复前缀上明显有效，普通对话在 CPU 上反而慢 12.6%，所以默认关闭、按需开启。b12606 的 `/models` 不返回 `memory.effective`（即使 `--fit on`）；`/metrics` 需显式加 `--metrics`，但只有吞吐与投机计数，没有显存字段。表中显存/RSS 为进程实测，插件探针会标 `memory-unavailable`，不伪造数值。
- **prefill 提速（2026-12-13补记）**：长对话变慢的主因不是生成，而是每轮把整段历史重新 prefill 一遍。三处改动：
  - 压缩/精简后不再关掉 prompt cache。llama.cpp 的前缀匹配能处理“上一轮更长、这一轮变短”，只有真撞上 decode 失败才在 `cacheDegradeSec`（默认 120 秒）窗口内降级；Stratum 仍保守关缓存，`cacheBypassOnCompact: true` 可恢复旧行为。
  - 历史压缩改成「保头 + 删中段」（`compactHistoryMode: head-tail`，默认）：system 和最早几条不动，只删中段，尾段切点对齐到 user 边界。`drop-oldest` 仍是可选旧模式。
  - 历史预算默认 32000 → 12000 字（约 11K → 4K token）。

  实测（llama.cpp b12606 · Qwen3.5-0.8B Q4_K_M · CPU 4 线程 · 8192 窗口 · `node scripts/bench-cache-prompt.mjs`）：关缓存全量 4,367 token 要 13,520 ms；开缓存同前缀只算 4 token、85 ms；追加一轮 509 token、1,986 ms；prompt 变短时 476 token、1,498 ms 且返回 200（对照：关缓存 1,145 token、3,719 ms）。
- 局域网接口：手机或其他软件可以通过 Wi‑Fi 调用这台电脑上的模型。
- 模型压缩、文件拆分/合并、运行测速、回答对比、诊断包。
- 本地接口兼容 OpenAI 与 Ollama 的常用调用方式。

### 隐私

- 对话和文件默认只留在本机；图片生成默认写入 `AI-Generated=true` 元数据。
- 新增 **隐私与数据** 页：看各目录占用、清缓存/日志、导出数据清单、加密备份与恢复预览、导出脱敏迁移包、审计 CSV、最近出网记录。
- 可一键开启 **完全离线**（拦截下载、更新、目录刷新等全部出网动作）、**只读模式**（禁写/禁执行/禁下载）、**隐私模式**（不保存请求正文与生成参数历史）。
- 局域网接口默认关闭；开启后需要 API Key，并需二次确认风险，建议不要暴露到公网。
- 遥测默认关闭；只有手动打开并记录同意时间后才启用。
- 插件不会上传你的聊天内容、文档或生成结果。

## 安装

### 从本地安装包安装（1.0.6-Beta 推荐）

> 1.0.6-Beta 的 zip 从 GitHub Release 或本地构建目录获取；不要用 1.0.5 的 Release 覆盖。

1. 默认包：`dsh-plugin-local-llm-1.0.6-Beta-stratum.zip`（内置 Stratum 文本引擎；llama.cpp、sd.cpp、diskinfer 在设置页按需下载）。
2. 完整离线包：`dsh-plugin-local-llm-1.0.6-Beta-with-runtime.zip`（带齐 CPU/Vulkan/媒体/磁盘流式运行时，体积更大）。
3. 完全退出 `DeepSeek Harness.exe`。
4. 解压并覆盖到：

```text
%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-plugin-local-llm
```

5. 重新启动 Harness，进入 **设置 → 本地模型**。

`stratum` 包只内置 Stratum，适合先用小模型跑通；缺的运行时可在「设置 → 本地模型 → 运行设置 → 驱动设置」里单独下载。`with-runtime` 包适合离线或不想再下载引擎的用户。两个包都不含模型权重。

### 从源码安装

```powershell
cd "$env:USERPROFILE\.dsh\profiles\desktop"
# 未发布 tag 时：从本地工作副本安装最稳
npm install file:E:/dsh-plugin-local-llm
```

## 常见问题

**模型下载很慢？** 在“下载源”里选“自动”或国内镜像；失败会自动换源，已下载的部分支持续传。

**电脑能跑多大的模型？** 插件会根据内存和显存推荐。一般来说，16GB 内存从 0.8B～2B 开始，32GB 内存可以尝试 7B～14B；显存越大越流畅。

**为什么回答比云端慢？** 本地模型用的是你自己的 CPU/显卡，速度取决于硬件。小模型通常更快，大模型更聪明但更慢。

**必须联网吗？** 下载模型和检查更新需要联网；模型下载完成后，日常对话可以离线。

**会收集我的数据吗？** 不会。默认情况下聊天、文档和生成结果都保存在本机；只有你主动启用“云端媒体 API”时，图片/视频提示词和参考图才会发给你填写的供应商，插件本身不上传。

**可以给手机用吗？** 可以。打开“API 服务”和“允许局域网访问”，手机与电脑连同一个 Wi‑Fi，用页面显示的地址访问。只建议在家庭或可信局域网内开启。

## 技术说明（进阶）

<details>
<summary>点开查看实现细节</summary>

- 基于 `llama.cpp`，内置 Windows x64 CPU 与 Vulkan 运行引擎；支持 GGUF、分片、mmproj 视觉投影。
- 模型目录内置 44 个系列、12 个厂商：新增 **OpenAI gpt-oss 20B / 120B**（官方 MXFP4、工具调用）与 **Google Gemma 4 E2B / E4B / 12B / 31B**（官方 QAT 4-bit、多模态、256K 上下文）；下载页支持厂商筛选、本机可跑筛选、按体积/名称排序和能力徽标。
- 内置稳定扩散引擎，支持 SD、Qwen-Image、Wan、MiniMax H3 等图片/视频模型；云端媒体 API 与本地模型可并存。
- 图片/视频玩法是 40 个内置模板，支持搜索、分类、填空和补充要求；生成记录带 `recipeId/recipeTitle`。
- 本地网关兼容 OpenAI `chat.completions` 与 Ollama 常用接口，自动处理工具调用、上下文压缩和流式输出。
- 模型能力以运行时 `/props` 与 `/models` 实测为准，模型名只作兜底；启动就绪要求 `/props` 成功且 `total_slots > 0`。
- 启动耗时写入数据目录 `boot.json`，面板「速度与内存」可看分阶段耗时；面板/gateway 响应带 `X-Request-Id`。
- 配置原子写入；覆盖前保留 `config.json.bak`，损坏时优先从 `.bak` 恢复，坏文件改名为 `.corrupt-*`。
- 连接服务的 API Key 只存 `sha256(salt+key)`；旧明文配置首次读取自动迁移，主配置和 `.bak` 都不再留明文；新装不预置 Key，在面板点“随机生成”后只显示一次。
- 上下文预算按系统提示/历史/工具/回答预留四段展示；分段总量与 `estimatedTokens` 对齐。
- 设置页颜色统一走 `C` 变量并支持 `--dsl-llm-*` 覆盖；按钮统一 hover/focus/disabled/loading 态，异步操作自动进入忙碌态。
- 模型目录、KV 存档、生成队列、下载任务都保存在 `%USERPROFILE%\.dsh\local-llm`。
- 构建：`npm run pack` 生成带运行时安装包；`npm run portable` 生成便携目录。
- 稳定线自测：`npm run test:foundation`；媒体自测：`npm run test:media-api`、`npm run test:media-engine`、`npm run test:media-recipes`。
- 隐私与工程自测：`npm run test:privacy`（78 项）、`npm run test:security`（51 项）、`npm run test:b10`（25 项）、`npm run check:boundaries`；发布前跑 `npm run check:release`（21 项）。
- 1000 条升级点的真实完成度见 `docs/iteration/1000-ledger.md`，由 `npm run ledger` 从原始清单和状态表生成，不用手写百分比。

</details>

## 已知限制

- 主要是 Windows x64 验证环境；其他系统需要自备运行引擎。
- 视频生成在 CPU 上较慢，按分钟计时；大模型建议 8GB 以上显存。
- 本地模型的能力和速度取决于模型本身与电脑配置，不等同于云端大模型。
- 局域网接口仅建议在可信网络内开启，不要直接暴露到公网。

## 开源与许可

- 插件代码：MIT。
- 运行引擎：`llama.cpp`（MIT）、stable-diffusion.cpp 等，各自遵循上游许可。
- 模型权重来自 HuggingFace 等仓库，许可以模型仓库为准；本插件不附带模型文件。

## 目录

```text
src/           插件服务端
lib/client.js  设置页界面
assets/        图标与内置运行引擎
scripts/       打包、自测与维护脚本
docs/          版本记录与设计文档
```

