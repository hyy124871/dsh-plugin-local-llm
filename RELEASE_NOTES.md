# 1.0.6-Beta

1.0.6 的 Bug 审查修复版。审查确认 11 个问题（4 个高严重度），这一版逐条落地并补了回归测试；因为改到了只读模式、驱动安装、首 token 预算等核心路径，先以 **Beta** 发布，建议装完先跑 `node scripts/release-check.mjs`。

## 界面

- 补齐 OpenAI、Google、SenseNova、Ming（蚂蚁百灵）、美团 LongCat、Microsoft、Stability AI 的官方厂商标识，统一处理成 128×128 透明 PNG 并内嵌，模型列表不再出现首字母占位块；媒体页 `Tencent` 统一映射到混元图标。

## 分开下载

引擎不再只能下 151MB 的整包，可以按需选：

| 包 | 内容 | 大小 |
| --- | --- | ---: |
| `...-core.zip` | 只含插件，不含任何引擎；已有引擎或准备手动装引擎时用 | 1.5MB |
| `...-stratum.zip` | 插件 + Stratum，默认推荐；装完即可跑文本模型 | 16.8MB |
| `...-engine-stratum.zip` | 只含 Strata / Stratum 分层 GGUF 引擎 | 15.3MB |
| `...-engine-llamacpp-cpu.zip` | 只含 llama.cpp CPU（b12606） | 25.7MB |
| `...-engine-llamacpp-vulkan.zip` | 只含 llama.cpp Vulkan（b12606） | 39.6MB |
| `...-engine-sdcpp.zip` | 只含新版 sd.cpp，生图 / 生视频 | 34.7MB |
| `...-engine-sdcpp-legacy.zip` | 只含旧版 sd.cpp，仅作兜底 | 32.3MB |
| `...-engine-disktui.zip` | 只含 diskinfer / disktui 磁盘流式 | 2.4MB |
| `...-with-runtime.zip` | 全部引擎一次装完 | 151.5MB |

- 引擎包解压到**插件根目录**（与 `package.json` 同一层），合并 `assets` 目录即可；包内 `ENGINE-README.txt` 写了目标路径。
- `core` / `stratum` 是完整插件包，直接按原来的安装方式解压。
- `SHA256SUMS.txt` 里是以上所有包的校验值。
- Magnitude、Tela、FFmpeg 没有内置二进制：Magnitude/Tela 需要你提供安装包，FFmpeg 走驱动页在线下载，因此没有单独的离线包。

## 修复

- **BUG-01 只读模式失效（P0）**：`WRITE_ACTIONS` 黑名单与真实 `action()` 对不上（24 条里 10 条不存在），只拦住 14 个动作。改成 `READ_ACTIONS` 白名单 + 默认拒绝；回归测试直接扫描 `service.mjs` 的 154 个真实 case，凡不在白名单必须被拦。
- **BUG-04 驱动装坏不恢复（P0）**：`cpSync` 中途失败时 `dest` 已存在，旧回滚条件永远为假。改为先装到 `.incoming-*`、校验可执行文件、再原子换名；失败清 incoming 并恢复 `.old-*`。顺带绕开 Node 22 在中文用户目录下 `cpSync` 报 `EIO Access is denied` 的问题。
- **BUG-02 首 token 预算漏算 tools（P1）**：预算只算 `messages`，32 个工具约 2.4 万 token 仍只给 60 秒。现在 `messages + tools` 一起算。
- **BUG-03 纯 tool_calls 流被误杀（P1）**：首 token 判定只认正文/思考。现在 `delta.tool_calls` 也算首 token。
- **BUG-08 自检假绿（P1）**：`release-check` 漏跑 `test-disktui` / `test-disk-runtime`。现在按是否内置 diskinfer 动态决定，stratum-only 包明确显示「跳过」；两个测试脚本在缺运行时时自己 SKIP，不再报红。
- **BUG-05 缓存降级跨模型泄漏（P2）**：降级窗口从全局改为绑 `modelId:port`，切模型立即恢复缓存。
- **BUG-06 Stratum 路径误判（P2）**：白名单不再匹配整条磁盘路径，只看 family/name/modelId 与文件名主干。
- **BUG-07 未成年人模式空转（P2）**：网关在模型启动前真正扫描用户输入（未成年人模式默认词表），命中返回 400；`mediaGenerate` / `mediaQueueAdd` / `audioTts` / `audioShift` 在未成年人模式下直接拦截；面板文案同步改成实际行为。
- **BUG-09 回滚脚本非事务（P2）**：先复制到 `.incoming-*` 并校验，再换名；换名失败原目录不动，换名后校验失败自动从 `before-rollback-*` 恢复。
- **BUG-10 `--cache-reuse` 无效仍传（P3）**：量化 KV 下不再传，启动状态里的 `notes` 会说明原因。
- **BUG-11 清理计数与死参数（P3）**：目录按真实文件数计数；`keepRecentMs` 接上 `privacy.cacheKeepRecentHours`（0–720 小时），清理时可保留最近文件。

## 安装

- 覆盖安装前先退出 Harness，删除旧插件目录再解压，避免残留文件；配置在 `~/.dsh/local-llm/config.json`，不会被覆盖。
- 默认包 `dsh-plugin-local-llm-1.0.6-Beta-stratum.zip`；完整离线包 `dsh-plugin-local-llm-1.0.6-Beta-with-runtime.zip`。
- 回归：`release-check` 全绿（stratum-only 会显式跳过 1 项 diskinfer 测试），另有 `test-security` 55、`test-privacy` 80、`test-drivers` 15、`test-gateway-recovery` 37。

---

# 1.0.6

长对话变慢的主因是每轮把历史重新 prefill 一遍，不是生成。这一版把 prefill 路径改掉，并顺手把版本号收口到 1.0.6。

## 本次更新

- **压缩/精简后不再关掉 prompt cache**：llama.cpp 的前缀匹配能处理“上一轮更长、这一轮变短”，关缓存等于每轮全量 prefill。现在默认保留 `cache_prompt`，只有真撞上 decode 失败才在 `cacheDegradeSec`（默认 120 秒）窗口内降级；Stratum 仍保守关缓存，`cacheBypassOnCompact: true` 可恢复旧行为。
- **历史压缩改成前缀稳定**：保留 system 与最早几条、只删中段（`compactHistoryMode: head-tail`，默认），尾段切点对齐到 user 边界。`drop-oldest` 仍是可选旧模式。
- **history 预算 32000 → 12000 字**（约 11K → 4K token）。
- **默认引擎回到 llama.cpp**：真实配置 `runtime.engine` 从 `stratum` 改为 `llamacpp`，稠密模型不再每次先试 Stratum 再回退；要用真 MoE 时在「驱动设置」里切回 Stratum。
- 版本号 `1.0.6`，显示名「本地模型 · 1.0.6」。

## 实测

llama.cpp b12606 / Qwen3.5-0.8B Q4_K_M / CPU 4 线程 / 8192 窗口，`node scripts/bench-cache-prompt.mjs`：

| 场景 | prefill token | 耗时 |
|---|---:|---:|
| 关缓存，全量 | 4,367 | 13,520 ms |
| 开缓存，同前缀 | 4 | 85 ms |
| 开缓存，追加一轮 | 509 | 1,986 ms |
| 开缓存，再追加一轮 | 56 | 432 ms |
| 开缓存，prompt 变短 | 476 | 1,498 ms |
| 关缓存，prompt 变短（对照） | 1,145 | 3,719 ms |

prompt 变短时返回 200、无 `inconsistent sequence positions`，变短后再变长 slot 也没坏。仓库回归 `release-check` 28/28 通过。

## 2.0 内测（内部构建，内容已并入 1.0.6）

把文本与视频运行时做成可替换的两层：文本可切到 **Stratum 分层 GGUF**，视频可切到 **Tela / MiniMax-H3**。两套都保留外部目录，插件负责检测、启动、状态和任务桥接。

### 新增

- **Stratum 文本运行时**：`src/stratum.mjs`，翻译 `-m / --port / -c / --parallel / --spec` 等参数；用 `/health` + `/v1/models` 探针，不伪装 `/props`；没有原生 tools 时走文本工具桥。
- **Tela 视频运行时**：`src/tela.mjs`，拉起 `app/server.py`，读 `/api/health`，提交 `/api/jobs` 并轮询，把产物下载到插件媒体目录；面板可启动、停止、检查状态。
- 插件内置 `assets/runtime/stratum/win-x64`（5 个 exe + MinGW 运行库 + NOTICE），Stratum 不依赖 `C:\sb` 也能启动。
- 性能页引擎下拉新增 Stratum；媒体页新增 Tela 按钮、路径/端口/状态卡。
- 版本与显示名统一为 `2.0.0-internal` / `本地模型 · 2.0.0 内测`。
- **新厂商**：OpenAI `gpt-oss-20b` / `gpt-oss-120b` 官方 MXFP4 GGUF（工具调用、推理）；Google `gemma-4-E2B/E4B/12B/31B` 官方 QAT 4-bit GGUF（多模态、256K 上下文）。目录从 38 个系列扩到 44 个，厂商从 10 个扩到 12 个。
- **下载页界面**：新增厂商筛选 chip、只看本机能跑、按厂商/体积/名称排序、系列/厂商/压缩档/可跑数量统计，以及上下文长度和工具/视觉/音频/推理能力徽标；默认展开第一个厂商。
- **媒体引擎升级**：sd.cpp `master-1195` → `master-1232`，新增 HunyuanVideo 1.5 720p T2V/I2V（121 帧、Qwen2.5-VL + ByT5 双编码器）、Ming-Image 0.2 Design（int8、2048×2048、RGBA）和 SenseNova U1.6 Lite（单文件 int8 实验档）。全部走插件自带 `sd-cli`，不装 ComfyUI。
- **打包/回滚修复**：`pack.mjs` 打入完整 `docs/` 和 `package-lock.json`，新增 `--stratum-only` 默认包（只内置 Stratum，llama.cpp / sd.cpp / diskinfer 按需下载）；`rollback.ps1` 改真实数据目录 `~/.dsh/local-llm`，只认 `plugin-*` 完整备份，覆盖前先复制现场；`INSTALL.md`/`README.md` 统一 2.0 内测；401 文案区分未创建 Key / Key 无效。
- **驱动设置页**：设置 → 本地模型 → 运行设置 → 驱动设置，统一 Strata / Stratum、Magnitude、llama.cpp、sd.cpp、FFmpeg、Tela 六个驱动的状态与安装；llama.cpp / sd.cpp / FFmpeg 可一键下载，Magnitude / Tela 支持 zip 链接或本地包，解压校验通过才覆盖，失败保留旧版本。
- **sd.cpp 选择修复**：低显存机器不再强制回退 `sd-legacy` 1106；优先新版 `master-1232`，否则新视频模型会出现「驱动已升级、实际跑旧引擎」。macOS / Linux 的 sd.cpp 仍按原平台探测。

### 修复

- Stratum 1.0.0-dev 的前缀 KV 复用会在上下文变短时留下旧位置，导致 500 `decode 失败`；默认改为 `--no-cache`，`--spec` 只在显式 `speculative` 时启用。
- 新增 Strata 适配白名单：Qwen3.8-2B 等稠密模型自动回退 llama.cpp，避免“深度求索中”几分钟无输出；MoE 家族仍走 Stratum。
- 网页生成不再切换两套 system prompt，重试保持同前缀；客户端断开时中止上游，避免 slot 被幽灵生成占用。
- 网页 body 输出上限收紧到 700（重试 900 / 600），Qwen3.8 2B 实测 100.6 秒生成 3,120 字节 HTML，返回 200。
- 首 token 超时改为动态预算：常规仍 60 秒，切换模型/刚启动 5 分钟内 300 秒，长 prompt 按 token 数放宽，上限 600 秒；实测 81.8 秒长上下文成功，不再误报“60 秒没有产出首字”。

### 性能（2026-12-13 prefill 升级）

- **不再在压缩后关掉 prompt cache**：llama.cpp 的 LCP 前缀匹配能处理“上一轮更长、这一轮变短”，关缓存等于每轮全量 prefill。现在默认保留 `cache_prompt`，只有真撞上 decode 失败才在 `cacheDegradeSec`（默认 120 秒）窗口内降级；Stratum 仍保守关缓存，`cacheBypassOnCompact: true` 可恢复旧行为。
- **压缩改成前缀稳定**：history 超预算时保留 system 与最早几条、只删中段（`compactHistoryMode: head-tail`，默认），尾段切点对齐到 user 边界。`drop-oldest` 仍是可选旧模式。
- **history 预算 32000 → 12000 字**（约 11K → 4K token）。
- 真实 llama.cpp b12606 / Qwen3.5-0.8B Q4_K_M / 4 线程 CPU 实测（`scripts/bench-cache-prompt.mjs`）：

| 场景 | 实际 prefill token | prefill 耗时 |
|---|---:|---:|
| 关缓存，全量 | 4,367 | 13,520 ms |
| 开缓存，同前缀 | 4 | 85 ms |
| 开缓存，追加一轮 | 509 | 1,986 ms |
| 开缓存，再追加一轮 | 56 | 432 ms |
| 关缓存，同长度对照 | 4,464 | 13,711 ms |
| 开缓存，prompt 变短 | 476 | 1,498 ms（HTTP 200，无位置错乱） |
| 关缓存，prompt 变短对照 | 1,145 | 3,719 ms |
| 开缓存，变短后再变长 | 3,247 | 10,393 ms（slot 未损坏） |

### 验证

- `node scripts/verify-stratum.mjs`：真实 Stratum + Qwen3.5-0.8B 启动、对话、接管、停止全通过。
- `node scripts/verify-tela.mjs`：真实 Tela 服务启动；本机 MX250 `sm_61` 被 `sm_80+` 闸门拒绝，未伪造生成。
- `node scripts/test-runtime-adapters.mjs`：参数翻译、探针、Tela 任务桥单测通过。
- `node scripts/test-catalog-vendors.mjs`：44 个系列、12 个厂商、641 项字段校验通过；OpenAI/Gemma 仓库与量化档匹配规则通过。
- `node scripts/test-media-catalog.mjs`：19 个媒体家族、410 项字段校验通过；HunyuanVideo/Ming/SenseNova 组件与 LongCat 归档标记通过。
- `node scripts/test-media.mjs`：H3 帧数吸附、ffmpeg 路径解析通过。

### 限制

- Tela 真实出片需要 NVIDIA `sm_80+` 和 MiniMax-H3 权重；当前机器不满足。
- Stratum 的 `tools` 原生支持尚未验证，先按文本工具桥处理。
- 2026-12-13 已把真实配置的 `runtime.engine` 从 `stratum` 改成 `llamacpp`；要跑真 MoE（Qwen3.6-35B-A3B / Qwen4-35B-A3B 等）时，在「驱动设置」里切回 Stratum 再重启模型。
- prefill 实测只覆盖 0.8B Q4_K_M + CPU 4 线程 + 8192 窗口；2B、长上下文、并发与 Vulkan 后端未单独复测。

# 1.0.5

首个面向大众的公开版本。重点不是堆功能，而是让第一次使用的人能看懂、能跑通，同时修掉会打断使用的几个问题。

## 修复

- **一直“查找文件”停不下来**：本地小模型连续查找文件时容易陷入循环。现在同一轮请求中查找达到 4 次，会自动收起查找工具，并明确要求模型停止查找、直接继续任务；不会再无限重复 `glob`。
- **“收起过程”按钮**：已关闭该功能，不再在输入框旁注入按钮，也不会强制隐藏对话过程。
- **对话记忆存档**：保存、列表、恢复、清空统一到同一个目录，按模型分开存放；重启后不再出现“面板 0 条、恢复必失败”。
- **生成队列**：排队时输入的图片会一起保存；插件重启后不会自动开工，可手动继续；中断任务和上次成功记录分开保存。
- **模型压缩**：会先读取模型真实的压缩类型，已经是压缩档的模型不再重复压缩；取消或失败会自动清理半成品。
- **大模型文件拆分/合并**：合并前检查分片是否齐全；失败或取消会清理本次产物，并提示释放了多少空间。
- **视觉模型投影文件**：同一家族的多个压缩档共用一份视觉投影，不再每个档位重复下载。
- **隐私**：设置页不再返回明文 API Key，只显示掩码。

## 重写

- README 改成面向普通用户的介绍：先讲“能做什么、怎么用、隐私如何”，技术细节折叠到进阶区。
- 安装说明改成三步式，补上常见问题和升级说明。
- 设置页、工具箱、模型页、创作页的标题和说明改成更直白的说法：
  - “实验室”改为“高级工具箱”
  - “KV 会话槽”改为“对话记忆存档”
  - “GGUF 分片/合并”改为“大模型文件拆分/合并”
  - “RAG”改为“文档资料库”
  - “供给层显存方案”改为“这台电脑的推荐方案”
  - 其他技术参数保留原名，但补上“做什么用”的说明。

## 安装

下载 `dsh-plugin-local-llm-1.0.5-with-runtime.zip`，完全退出 Harness 后解压覆盖插件目录，再启动。

## 测试

`scripts/test-*.mjs` 共 24 个全部通过；包含新增的“查找文件循环”回归用例。

---

## 历史版本

- **2.2.0**：第三批审查收口，KV 目录、媒体队列、GGUF/量化安全、mmproj 共享。
- **2.1.0**：流式超时、RAG/RepoMap/Replay 性能、Schema、量化白名单。
- **2.0.1**：长过程与长时间写入修复。
- **1.0.0**：首个正式版，模型下载、启动、网关、图片/视频生成。
