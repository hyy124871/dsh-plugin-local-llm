# 发布清单

> 由 `node scripts/release-check.mjs` 生成。结果：30/30 通过。

| # | 检查项 | 结果 | 耗时 | 详情 |
| ---: | --- | --- | ---: | --- |
| 1 | import 主入口 | ✅ | 880ms | import ok |
| 2 | 宿主自测 | ✅ | 10248ms | imported removed / SELFTEST PASS |
| 3 | 冷启动预算 < 3000ms | ✅ | 0ms | 338ms |
| 4 | 单元/集成 test-kv.mjs | ✅ | 321ms | {"checks":6,"kv1m":3.5,"kv64k":1.8,"fallback":23.6,"recommended":"lean"} / KV TEST PASS |
| 5 | 单元/集成 test-lang.mjs | ✅ | 292ms | {"checks":12} / LANG TEST PASS |
| 6 | 单元/集成 test-payload.mjs | ✅ | 552ms | {"checks":37} / PAYLOAD TEST PASS |
| 7 | 单元/集成 test-supply.mjs | ✅ | 305ms | {"checks":54,"profiles":["quality:131072/5GB","balanced:65536/2.1GB","lean:16384/1.6GB"],"recommended":"lean"} / SUPPLY TEST PASS |
| 8 | 单元/集成 test-catalog-vendors.mjs | ✅ | 306ms | CATALOG VENDORS PASS (641 checks, 44 families) |
| 9 | 单元/集成 test-media-catalog.mjs | ✅ | 224ms | {"checks":410,"families":19} / MEDIA CATALOG PASS |
| 10 | 单元/集成 test-media.mjs | ✅ | 308ms | {"checks":8} / MEDIA TEST PASS |
| 11 | 单元/集成 test-codegen.mjs | ✅ | 183ms | {"checks":21,"languages":17} / CODEGEN TEST PASS |
| 12 | 单元/集成 test-ngram.mjs | ✅ | 205ms | test-ngram PASS · 20 checks |
| 13 | 单元/集成 test-privacy.mjs | ✅ | 1347ms |   ok A10-011 默认白名单含 HF / PRIVACY PASS (80 checks) |
| 14 | 单元/集成 test-security.mjs | ✅ | 262ms | SECURITY PASS (55 checks) |
| 15 | 单元/集成 test-b10.mjs | ✅ | 2559ms |   ok B10-017 无 debugger/eval/生产 console.log ([]) / B10 PASS (25 checks) |
| 16 | 单元/集成 test-drivers.mjs | ✅ | 19619ms | DRIVERS TEST PASS (15 checks) |
| 17 | 单元/集成 test-harness-patch.mjs | ✅ | 283ms |  / 8 checks PASS, 0 FAIL |
| 18 | 单元/集成 test-gateway-recovery.mjs | ✅ | 363ms | {"checks":37} / GATEWAY RECOVERY TEST PASS |
| 19 | 单元/集成 test-runtime-adapters.mjs | ✅ | 615ms | RUNTIME ADAPTERS PASS {"stratum":"1.0.0-dev","stratumExe":true,"tela":"D:\\tela-runtime","args":15} |
| 20 | 单元/集成 test-disktui.mjs | ✅ | 647ms | DISKTUI TEST PASS · 82 checks |
| 21 | 集成 test-disk-runtime.mjs | ✅ | 8311ms | {"checks":9,"reply":"我是 Qwen3.5，由阿里巴巴集团旗下的通义实验室研发的超大规模语言模型，具备强大的逻辑推理","usage":{"completion_tokens":24,"prompt_tokens":18,"total_tokens":42}} / DISK RUNTIME TEST PASS |
| 22 | 模块边界与循环依赖 | ✅ | 221ms | 循环依赖：0 / 边界违规：0 |
| 23 | 错误码清单同步 | ✅ | 187ms | ERROR CATALOG OK |
| 24 | 技术债清单同步 | ✅ | 234ms | TECH DEBT OK |
| 25 | 1000 条台账同步 | ✅ | 199ms | LEDGER CHECK OK 1000 条；已完成 114，部分完成 30，未开始 856 |
| 26 | 打包清单自检 | ✅ | 183ms | 实际数量：src 54 / lib 1 / scripts 77 / assets 175 / PACK MANIFEST OK |
| 27 | 客户端兼容 | ✅ | 206ms | {"version":"1.0.0-preview","apiService":false,"mediaFamilies":0,"rootType":"div","rootChildren":5,"budgetLevels":3} / CLIENT COMPAT PASS |
| 28 | 第三方许可文件 | ✅ | 123ms |  |
| 29 | 依赖漏洞扫描 | ✅ | 130ms | AUDIT PASS：无第三方运行时依赖；锁文件版本 1.0.6-Beta |
| 30 | 回滚脚本 | ✅ | 123ms |  |

## 仍需人工确认

- [ ] 更新包签名（配置 `selfUpdate.publicKey` 时才强制 Ed25519 验签）
- [ ] 安装包体积与后端拆分（CPU / Vulkan / CUDA）
- [ ] 灰度发布与回滚演练（`scripts/rollback.ps1`）
- [ ] GitHub Release 由用户明确授权后再发布

生成时间：2026-12-13T03:01:57.956Z
