# 驱动设置与按需下载

入口：**设置 → 本地模型 → 运行设置 → 驱动设置**。

## 六个驱动

| 驱动 | 用途 | 默认包 | 安装方式 |
| --- | --- | --- | --- |
| Strata / Stratum | 分层 GGUF 文本推理 | 内置 | 缺失时选 `stratum-server.zip` |
| Magnitude | 大 MoE 调优 / 专家预取 | 不带 | 粘贴 zip 链接或选本地 zip；需含 `magnitude-server.exe` / `magnitude.exe` |
| llama.cpp | 常规文本推理 | 不带 | 点「下载 / 修复」，从官方 release 拉 CPU 构建 |
| sd.cpp | 生图 / 生视频 | 不带 | 点「下载 / 修复」，拉 Vulkan x64 构建 |
| FFmpeg | 视频合成 / 抽音轨 | 不带 | 点「下载 / 修复」 |
| Tela | MiniMax-H3 视频 | 不带 | 粘贴 zip 链接或选本地 zip；目录需含 `app/server.py` + `engine/tela.exe` |

## 离线引擎包

Release 里按引擎拆了独立 zip，解压到**插件根目录**（与 `package.json` 同一层）合并 `assets` 即可：

| 包 | 目标目录 |
| --- | --- |
| `engine-stratum.zip` | `assets/runtime/stratum` |
| `engine-llamacpp-cpu.zip` | `assets/runtime/win-cpu` |
| `engine-llamacpp-vulkan.zip` | `assets/runtime/win-vulkan` |
| `engine-sdcpp.zip` | `assets/runtime/media/sd` |
| `engine-sdcpp-legacy.zip` | `assets/runtime/media/sd-legacy` |
| `engine-disktui.zip` | `assets/runtime/diskinfer` |

- `core.zip` 只含插件不含引擎；`stratum.zip` 是插件 + Stratum 默认包；`with-runtime.zip` 是全部引擎整包。
- 每个引擎包内的 `ENGINE-README.txt` 有目标路径和适用场景。
- Magnitude、Tela 没有内置二进制，仍需在驱动页粘贴链接或选本地 zip；FFmpeg 走驱动页在线下载。

## 安装位置

- 全部落在 `%USERPROFILE%\.dsh\local-llm\runtime\`。
- 不写系统目录，不改 PATH；只有 Stratum（MinGW 构建）会在子进程里临时补 DLL 目录。
- zip 先解压到 `.staging-<驱动>-<时间戳>`；校验到目标可执行文件后才替换正式目录。
- 替换前旧目录改名为 `<驱动>.old-<时间戳>`；替换失败会尝试恢复；成功后删除旧目录。
- 安装包上限 1.5GB；下载先写 `.part`，完成后改名。

## 切换引擎

- 文本：**设置 → 本地模型 → 运行设置 → 速度与内存 → 运行引擎选择**，可选常规（llama.cpp）/ 硬盘直读 / Stratum。
- Stratum 只对 Qwen3.8-Flash、Qwen3.6-35B-A3B、Qwen4-35B-A3B、Ornith、HY-4、Inkling、Ling-3 等 MoE 家族生效；Qwen3.8-2B 等稠密模型会自动回退 llama.cpp，日志会写“已回退 llama.cpp”。
- Stratum 默认关闭前缀 KV 缓存（`--no-cache`），因为 1.0.0-dev 在上下文变短后会报 `inconsistent sequence positions`；要极限速度可显式设置 `runtime.stratumCache=true`，但可能再次出现 decode 失败。`--spec` 只在显式打开 `runtime.speculative` 时启用。
- 媒体：生成时自动使用 `assets/runtime/media/sd`；只有新版缺失时才退回 `sd-legacy`。
- Magnitude 当前只做安装和状态检测，还没有接成可选 `runtime.engine`；页面不会把它显示成“可运行”。
- Tela 仍在「媒体创作 → Tela」里启动，要求 NVIDIA `sm_80+`；不满足时只显示状态，不伪造生成。

## 常见失败

- **没有安装包**：Magnitude / Tela 不带官方地址，需要你提供 zip 链接或本地包；这是有意的，不猜下载地址。
- **安装包里没有目标文件**：会拒绝覆盖，旧版本保留。检查 zip 解压后是否在根目录或一层子目录里含所需 exe / `server.py`。
- **Stratum 找不到**：默认包应内置；若被删除，重装默认包或在驱动页选择 `stratum-server.zip`。
- **下载卡住 / HTTP 403**：llama.cpp / sd.cpp / FFmpeg 走外网，失败会在卡片里显示原因；可重试或换网络。

## 回滚

- 插件整体回滚：`scripts/rollback.ps1`，只接受 `backups\plugin-*` 且含完整插件树的备份。
- 单个驱动回滚：驱动目录旁的 `<驱动>.old-<时间戳>` 是上次覆盖前的现场；停掉 Harness 后改回原名即可。
- 不自动删除模型、不自动卸载正在使用的插件；需要发布或覆盖 Release 时先取得明确授权。
