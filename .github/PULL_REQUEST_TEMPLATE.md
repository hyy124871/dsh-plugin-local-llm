# 提交与 PR 约定

## 提交前缀

| 前缀 | 用途 |
| --- | --- |
| `feat:` | 新功能 |
| `fix:` | 修复缺陷 |
| `perf:` | 性能优化 |
| `refactor:` | 不改变行为的重构 |
| `docs:` | 文档 |
| `test:` | 测试 |
| `chore:` | 构建、依赖、杂项 |

示例：`feat(privacy): 增加加密备份与恢复预览`

## PR 审查清单

- [ ] 错误处理：新增失败路径有明确提示，不吞异常。
- [ ] 资源释放：定时器、子进程、文件句柄、HTTP 连接在退出路径释放。
- [ ] 日志脱敏：不记录 API Key、Token、Cookie、Authorization、对话正文。
- [ ] 参数来源：外部输入经过类型/范围校验；路径经过边界检查；命令不经 shell。
- [ ] 兼容性：旧版 Harness 快照缺字段时页面不崩；新增动作有客户端兜底。
- [ ] 测试：新增行为有测试；`node scripts/release-check.mjs` 通过。

## 合并门槛

CI 必须通过 `check-boundaries`、`test-privacy`、`test-b10`、`test-client-compat`、`release-check`。发布相关改动还需更新 `CHANGELOG.md` 与 `docs/release-checklist.md`。
