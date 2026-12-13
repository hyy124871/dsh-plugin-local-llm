# 安装「本地模型」插件

当前版本：`1.0.6-Beta`（GitHub Release 与本地 zip 均可用）。

## 你需要什么

- DeepSeek Harness Desktop。
- Windows 10/11 64 位（当前主要验证环境）。
- 建议 16GB 内存；8GB 内存也能跑小模型，只是会慢一些。
- 安装包自带运行引擎，不需要另装 Python、CUDA 或 ComfyUI。

## 推荐安装：默认包或完整包

1. 打开 [最新 Release](https://github.com/hyy124871/dsh-plugin-local-llm/releases/latest)。
2. 优先下载 `dsh-plugin-local-llm-1.0.6-Beta-stratum.zip`（默认包，内置 Stratum 文本引擎）；需要完全离线时再下 `dsh-plugin-local-llm-1.0.6-Beta-with-runtime.zip`（完整离线包，含 CPU/Vulkan/媒体/磁盘流式运行时）。
3. 完全退出 `DeepSeek Harness.exe`。
4. 解压并覆盖到下面的目录（没有就新建）：

```text
%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-plugin-local-llm
```

5. 启动 Harness，打开 **设置 → 插件**，确认「本地模型」已启用。
6. 进入 **设置 → 本地模型**，下载一个模型并启动。

默认包只带 Stratum，llama.cpp / sd.cpp / FFmpeg 在「设置 → 本地模型 → 运行设置 → 驱动设置」按需下载；Magnitude / Tela 可在同页选择 zip 安装包。完整包带齐 CPU / Vulkan / 图片视频 / 新版 sd.cpp 引擎，解压后较大。两个包都不含模型权重。

## 从 GitHub 安装

> 1.0.6-Beta 已发布 GitHub Release，tag 为 `v1.0.6-Beta`；`#v1.0.5` 只对应旧版，不要用它装新版。

已发布 tag 的情况下：

```powershell
cd "$env:USERPROFILE\.dsh\profiles\desktop"
# 只对已存在的 Release tag 有效；1.0.6-Beta 也可用下面的本地 zip / 源码目录安装
npm install github:hyy124871/dsh-plugin-local-llm#<已发布tag>
```

## 从源码目录安装

适合开发者：

```powershell
cd "$env:USERPROFILE\.dsh\profiles\desktop"
npm install file:C:/Users/<你>/.../dsh-plugin-local-llm
```

也可以建立目录链接（Windows junction）：

```powershell
cmd /c mklink /J "%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-plugin-local-llm" "C:\Users\<你>\...\dsh-plugin-local-llm"
```

## 第一次使用

1. 打开 **设置 → 本地模型 → 下载模型**。
2. 选择推荐档下载。普通笔记本建议先试 `Qwen3.5 0.8B` 或 `Qwen3.8 2B`。
3. 下载完成后点 **启动**，再点 **设为默认**。
4. 回到对话页，在模型下拉里选择 **本地模型**。

## 遇到问题

- **插件不显示**：检查 profile 的 `package.json` 里 `dsh.bundles` 是否包含 `dsh-plugin-local-llm`。
- **启动失败**：查看 `%USERPROFILE%\.dsh\local-llm\logs\server-*.log`。
- **回答很慢**：换更小的模型，或在“运行设置”里选择省内存方案。
- **局域网连不上**：确认手机和电脑在同一 Wi‑Fi，并在 Windows 防火墙里允许专用网络访问。
- **页面状态异常**：在“关于”页打开数据目录，或导出诊断包反馈。

## 升级

完全退出 Harness 后，用新包覆盖插件目录即可。模型、配置、聊天记录和生成结果都在数据目录里，不会被覆盖包删除。

