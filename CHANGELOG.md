# 变更日志

格式参考 Keep a Changelog，版本号遵循语义化版本（破坏性升 major，新增升 minor，修复升 patch）。

## 1.0.6-Beta - 2026-12-13

### 界面

- 厂商图标补齐：OpenAI、Google、SenseNova、Ming（蚂蚁百灵）、美团 LongCat、Microsoft、Stability AI 全部换成官方标识的 128×128 透明 PNG 并内嵌进 `lib/client.js`，不再退化成首字母色块；媒体页的 `Tencent` 统一映射到混元图标。
- 客户端兼容测试新增图标回归：目录/媒体页用到的厂商必须命中内嵌 PNG。

### 打包

- 新增 `scripts/pack-engines.mjs`，把 Stratum、llama.cpp CPU/Vulkan、sd.cpp 新版/旧版、diskinfer 拆成独立离线包；Release 同时提供 core、stratum 默认包和全部引擎整包，并附 `SHA256SUMS.txt`。

### 修复

- 只读模式改为 `READ_ACTIONS` 白名单 + 默认拒绝；补扫真实 154 个 `action()` case 的回归测试，修掉 `privacyCleanCache`、`apiServiceCreateKey`、`kvClear`、`setEngine` 等在只读模式下仍能执行的问题。
- 驱动安装改为 `.incoming-*` 校验后原子换名，失败无条件恢复 `.old-*`；复制改用逐文件实现，绕开 Node 22 中文用户目录下 `fs.cpSync` 的 `EIO Access is denied`。
- 首 token 预算把 `tools` 计入（32 工具请求不再被 60 秒误杀）；`delta.tool_calls` 计入首 token。
- 缓存降级窗口绑定 `modelId:port`，切模型不再继承上一模型的 120 秒关缓存。
- Stratum 白名单不再用整条 `model.path` 匹配，只看结构字段和文件名主干。
- 未成年人模式与敏感词接入真实链路：网关入口拦截命中输入，图片/视频/音频生成在未成年人模式下直接拒绝。
- `release-check` 按是否内置 diskinfer 动态跑测试；stratum-only 明确显示跳过项，`test-disktui` / `test-disk-runtime` 缺运行时自行 SKIP。
- `rollback.ps1` 改为先复制校验再换名，失败从 `before-rollback-*` 恢复，不再先清空插件目录。
- 量化 KV 下不再传无效的 `--cache-reuse`，启动状态 `notes` 给出原因；缓存清理按真实文件数计数，并支持 `privacy.cacheKeepRecentHours` 保留最近文件。
- 版本号与显示名改为 `1.0.6-Beta` / `本地模型 · 1.0.6 Beta`。

## 1.0.6 - 2026-12-13

### 新增

- 隐私与数据页：数据分区统计、缓存/日志清理、数据清单导出、加密备份与恢复预览、迁移包脱敏导出、审计 CSV、出网记录、敏感词开关、未成年人模式、AI 生成标识。
- 显示与无障碍页：大字号、高对比、减少动画三个开关；RTL 预览；键盘与屏幕阅读器说明。
- 安全：Key 生命周期、局域网风险确认、命令白名单、工具路径沙箱、只读模式、权限探测、运行时文件哈希、隐私模式。
- 工程：模块边界与循环依赖检查、函数覆盖率、错误码/技术债/兼容矩阵/第三方许可文档、假引擎、回滚脚本、发布检查。
- 模型目录新增 OpenAI gpt-oss 20B/120B 官方 MXFP4、Google Gemma 4 E2B/E4B/12B/31B 官方 QAT 4-bit；下载页新增厂商筛选、只看本机可跑、按体积/名称排序、能力徽标和数量统计。
- 媒体引擎升级到 `sd.cpp master-1232`，新增 HunyuanVideo 1.5 T2V/I2V、Ming-Image 0.2 Design、SenseNova U1.6 Lite 单文件实验档；全部走自带 `sd-cli`，不引入 ComfyUI。
- 打包脚本把整个 `docs/` 纳入 zip，修复包内 `release-check`/`test-b10`/`ledger` 因文档缺失连锁失败；新增 `--stratum-only` 默认包（只内置 Stratum，其余运行时按需下载），并把 `package-lock.json` 打进包，修复解压后依赖审计缺锁文件。
- 设置页新增「运行设置 → 驱动设置」：Strata / Stratum、Magnitude、llama.cpp、sd.cpp、FFmpeg、Tela 六个驱动的状态、版本、路径与按需下载 / zip 安装；安装先解压校验再替换，失败保留旧版本。
- 回滚脚本改用真实数据目录 `~/.dsh/local-llm`，增加备份白名单、入口/边界校验和回滚前现场复制。
- API 401 文案区分「还没创建过 Key」和「Key 不存在/被禁用/过期」；安装文档统一到 2.0 内测并移除未发布 tag 的安装命令。

### 修复

- 错误提示不再直接暴露 `ECONNREFUSED`、`fetch failed` 等原始文本，改为可操作的中文说明。
- 图片生成默认写入 AI 生成标识；关闭开关时保持原图。
- 修复低显存机器强制回退旧 `sd-legacy` 导致「已升级 sd.cpp 却仍跑 1106、新视频模型不认识」的问题；现在优先新版 `master-1232`，旧版只做新版缺失兜底。
- 修复本地网页/代码生成偶发 500 `decode 失败`：Stratum 默认 `--no-cache`，不再隐式 `--spec`；补 `inconsistent sequence positions` 识别、slot 无法 erase 时重启 server 清 KV，以及同 prompt 重试。
- 修复 `local-media-image` 切换时 65536 headroom 压缩失败：媒体模型也写入逐模型 `modelPolicies`，按 512 completion / 1024 headroom。
- 修复网页生成第二段改用整页 system prompt 导致同一 slot 前缀变短、直接触发 decode 失败；改为同 prompt 只调整输出上限。
- 修复网页生成客户端超时后模型仍在后台跑满 token、slot `inflight=1` 不释放；补 `res.once('close')` → `upstream.dshAbort()`。
- 修复 Qwen3.8-2B 等稠密模型被错误交给 Stratum 导致“深度求索中”数分钟不出字：新增 Strata 支持模型白名单，不适配时自动回退 llama.cpp 并记录日志。
- 修复切换模型后的首个长上下文请求被固定 60 秒首 token 超时误杀：冷启动 5 分钟内放宽到 300 秒，长 prompt 按 token 数动态放宽、上限 600 秒；实测 81.8 秒长上下文正常产出。
- 修复压缩/精简后无条件关掉 `cache_prompt` 导致每轮全量 prefill：默认保留缓存，只有真撞上 decode 失败才在 `cacheDegradeSec`（默认 120 秒）窗口内降级；Stratum 仍保守关缓存，`cacheBypassOnCompact` 可恢复旧行为。
- 上下文压缩改为前缀稳定：history 超预算时保留 system 与最早几条、只删中段（`compactHistoryMode=head-tail`，默认），尾段切点对齐到 user 边界，避免“没有提问的回答”；`drop-oldest` 保留为可选旧模式。
- history 预算默认从 32000 字收到 12000 字（约 11K → 4K token），本机 CPU 实测 prefill 从 13.5 秒降到 4.4 秒量级。

## 1.0.5

首个面向大众的公开版本：离线对话、文档问答、图片与视频生成；修复查找文件循环、对话记忆存档、生成队列、模型压缩与分片合并等问题；设置页不再返回明文 API Key。

## 历史版本

- 2.2.0：第三批审查收口，KV 目录、媒体队列、GGUF/量化安全、mmproj 共享。
- 2.1.0：流式超时、RAG/RepoMap/Replay 性能、Schema、量化白名单。
- 2.0.1：长过程与长时间写入修复。
- 1.0.0：首个正式版，模型下载、启动、网关、图片/视频生成。
