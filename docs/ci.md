# CI 与发布流程

## 流水线

`.github/workflows/ci.yml` 在 `windows-latest` + Node 22 上运行：

1. `node scripts/check-boundaries.mjs`：模块边界与循环依赖。
2. `node scripts/test-privacy.mjs`：A10 隐私与合规纯函数。
3. `node scripts/test-b10.mjs`：导入图、技术债、覆盖率解析、假引擎。
4. `node scripts/test-client-compat.mjs`：旧快照与新版页面渲染。
5. `node scripts/release-check.mjs`：21 项发布检查，生成 `docs/release-checklist.md`。

CI 只做检查，不自动发布、不创建 Release、不推送安装包。发布仍需人工确认。

## 本地等价命令

```powershell
node scripts/check-boundaries.mjs
node scripts/test-privacy.mjs
node scripts/test-b10.mjs
node scripts/test-client-compat.mjs
node scripts/release-check.mjs
```

## 发布前人工步骤

1. 跑 `node scripts/release-check.mjs`，确认 21/21。
2. 更新 `CHANGELOG.md` 与版本号（`package.json`、`BUILD.json`）。
3. 跑 `npm run pack` 生成安装包；如需可复现构建，记录 `BUILD.json` 与 zip 的 sha256。
4. 按 `docs/release-checklist.md` 逐项勾选；需要回滚时用 `scripts/rollback.ps1`。
5. 未经明确“发布”指令，不推送 GitHub、不创建公开 Release。

## 已知缺口

- 尚无 Playwright E2E 与真实 GPU 矩阵；兼容矩阵中标“未实测”的组合不做发布承诺。
- 可复现构建尚未固定 zip 时间戳，两次打包 sha256 可能不同。
- 灰度发布依赖分发渠道，当前仓库不提供。
