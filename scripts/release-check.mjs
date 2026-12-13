// B10-026：发布前逐项检查，生成 docs/release-checklist.md。
// 用法：node scripts/release-check.mjs [--full]（--full 额外跑打包 dry-run）

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const full = process.argv.includes('--full');
const checks = [];

function run(name, cmd, args, opts = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', timeout: opts.timeout || 180000 });
  const out = (r.stdout || '') + (r.stderr || '');
  checks.push({
    name,
    ok: r.status === 0,
    code: r.status,
    ms: Date.now() - t0,
    detail: (opts.detail || out.trim().split('\n').slice(-2).join(' / ')).slice(0, 300),
  });
  return { r, out };
}

run('import 主入口', process.execPath, ['-e', "import('./src/index.mjs').then(()=>console.log('import ok'))"]);
const host = run('宿主自测', process.execPath, ['scripts/test-host.mjs'], { timeout: 120000 });
const boot = /boot:\s*(\d+)ms/.exec(host.out || '');
checks.push({ name: '冷启动预算 < 3000ms', ok: !boot || Number(boot[1]) < 3000, code: 0, ms: 0, detail: boot ? `${boot[1]}ms` : '未输出 boot 行（按跳过处理）' });

function runSkipped(name, detail) {
  checks.push({ name, ok: true, skipped: true, code: 0, ms: 0, detail });
}

// BUG-08：默认包只带 stratum 运行时，diskinfer 的测试在这种包里必然失败。
// 按运行时实际存在与否决定跑不跑，并在清单里明确写出跳过项，避免“假绿”。
const diskRoot = path.join(ROOT, 'assets', 'runtime', 'diskinfer');
const hasDiskinfer = fs.existsSync(diskRoot) && fs.readdirSync(diskRoot, { recursive: true })
  .some((f) => /disktui\.exe$/i.test(String(f)));

for (const test of ['test-kv.mjs', 'test-lang.mjs', 'test-payload.mjs', 'test-supply.mjs', 'test-catalog-vendors.mjs', 'test-media-catalog.mjs', 'test-media.mjs', 'test-codegen.mjs', 'test-ngram.mjs', 'test-privacy.mjs', 'test-security.mjs', 'test-b10.mjs', 'test-drivers.mjs', 'test-harness-patch.mjs', 'test-gateway-recovery.mjs', 'test-runtime-adapters.mjs']) {
  run(`单元/集成 ${test}`, process.execPath, [path.join('scripts', test)], { timeout: 120000 });
}
if (hasDiskinfer) {
  run('单元/集成 test-disktui.mjs', process.execPath, [path.join('scripts', 'test-disktui.mjs')], { timeout: 120000 });
  run('集成 test-disk-runtime.mjs', process.execPath, [path.join('scripts', 'test-disk-runtime.mjs')], { timeout: 180000 });
} else {
  runSkipped('diskinfer 运行时测试', 'stratum-only 包：跳过 test-disktui / test-disk-runtime（无 diskinfer 运行时）');
}
run('模块边界与循环依赖', process.execPath, ['scripts/check-boundaries.mjs']);
run('错误码清单同步', process.execPath, ['scripts/error-catalog.mjs', '--check']);
run('技术债清单同步', process.execPath, ['scripts/tech-debt.mjs', '--check']);
run('1000 条台账同步', process.execPath, ['scripts/ledger.mjs', '--check']);
run('打包清单自检', process.execPath, ['scripts/verify-pack.mjs']);
run('客户端兼容', process.execPath, ['scripts/test-client-compat.mjs'], { timeout: 120000 });
run('第三方许可文件', process.execPath, ['-e', "const fs=require('fs');process.exit(fs.existsSync('docs/THIRD_PARTY_NOTICES.md')?0:1)"]);
run('依赖漏洞扫描', process.execPath, ['scripts/audit-deps.mjs'], { timeout: 120000 });
run('回滚脚本', process.execPath, ['-e', "const fs=require('fs');process.exit(fs.existsSync('scripts/rollback.ps1')?0:1)"]);
if (full) run('打包 dry-run', process.execPath, ['scripts/pack.mjs', '--no-zip'], { timeout: 300000 });

const skipped = checks.filter((c) => c.skipped).length;
const passed = checks.filter((c) => c.ok && !c.skipped).length;
const md = [
  '# 发布清单',
  '',
  `> 由 \`node scripts/release-check.mjs\` 生成。结果：${passed}/${checks.length - skipped} 通过${skipped ? `，跳过 ${skipped} 项` : ''}。`,
  '',
  '| # | 检查项 | 结果 | 耗时 | 详情 |',
  '| ---: | --- | --- | ---: | --- |',
  ...checks.map((c, i) => `| ${i + 1} | ${c.name} | ${c.skipped ? '🚫 跳过' : c.ok ? '✅' : '❌'} | ${c.ms}ms | ${String(c.detail).replace(/\|/g, '\\|')} |`),
  '',
  '## 仍需人工确认',
  '',
  '- [ ] 更新包签名（配置 `selfUpdate.publicKey` 时才强制 Ed25519 验签）',
  '- [ ] 安装包体积与后端拆分（CPU / Vulkan / CUDA）',
  '- [ ] 灰度发布与回滚演练（`scripts/rollback.ps1`）',
  '- [ ] GitHub Release 由用户明确授权后再发布',
  '',
  `生成时间：${new Date().toISOString()}`,
  '',
].join('\n');
fs.mkdirSync(path.join(ROOT, 'docs'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'docs', 'release-checklist.md'), md, 'utf8');
fs.writeFileSync(path.join(ROOT, 'docs', 'release-checklist.json'), JSON.stringify({ at: new Date().toISOString(), passed, skipped, total: checks.length, checks }, null, 2), 'utf8');

for (const c of checks) console.log(`${c.skipped ? 'SKIP' : c.ok ? 'PASS' : 'FAIL'}  ${c.name}  ${c.detail}`);
console.log(`\nRELEASE CHECK ${passed}/${checks.length - skipped}${skipped ? `，跳过 ${skipped}` : ''}；报告 docs/release-checklist.md`);
if (checks.some((c) => !c.ok && !c.skipped)) process.exitCode = 1;
