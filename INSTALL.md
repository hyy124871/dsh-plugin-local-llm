# 安装「本地模型」插件

当前版本：`1.0.5`。

## 你需要什么

- DeepSeek Harness Desktop。
- Windows 10/11 64 位（当前主要验证环境）。
- 建议 16GB 内存；8GB 内存也能跑小模型，只是会慢一些。
- 安装包自带运行引擎，不需要另装 Python、CUDA 或 ComfyUI。

## 推荐安装：下载完整包

1. 打开 [最新 Release](https://github.com/hyy124871/dsh-plugin-local-llm/releases/latest)。
2. 下载 `dsh-plugin-local-llm-1.0.5-with-runtime.zip`。
3. 完全退出 `DeepSeek Harness.exe`。
4. 解压并覆盖到下面的目录（没有就新建）：

```text
%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-plugin-local-llm
```

5. 启动 Harness，打开 **设置 → 插件**，确认「本地模型」已启用。
6. 进入 **设置 → 本地模型**，下载一个模型并启动。

完整包解压后大约 350MB，包含 CPU / Vulkan / 图片视频引擎。仓库同时提供不含运行时的精简包，适合已经自备引擎的用户。

## 从 GitHub 安装

```powershell
cd "$env:USERPROFILE\.dsh\profiles\desktop"
npm install github:hyy124871/dsh-plugin-local-llm#v1.0.5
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
