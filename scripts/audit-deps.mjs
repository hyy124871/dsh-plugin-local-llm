// B9-019：依赖漏洞扫描。当前插件无第三方运行时依赖，因此以锁文件为事实源：
// 1) package-lock.json 必须存在且与 package.json 版本一致；
// 2) 运行时依赖数必须为 0；若未来引入依赖，必须跑 `npm audit --omit=dev --audit-level=high`。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const lockPath = path.join(ROOT, 'package-lock.json');
if (!fs.existsSync(lockPath)) {
  console.error('AUDIT FAIL：缺少 package-lock.json');
  process.exit(1);
}
const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
if (lock.version !== pkg.version) {
  console.error('AUDIT FAIL：锁文件版本 ' + lock.version + ' 与 package.json ' + pkg.version + ' 不一致');
  process.exit(1);
}
const runtimeDeps = Object.keys(pkg.dependencies || {});
const locked = Object.keys(lock.packages || {}).filter((k) => k && !k.startsWith('node_modules/'));
if (!runtimeDeps.length && !locked.length) {
  console.log('AUDIT PASS：无第三方运行时依赖；锁文件版本 ' + lock.version);
  process.exit(0);
}
const r = spawnSync('npm', ['audit', '--omit=dev', '--audit-level=high', '--json'], {
  cwd: ROOT, encoding: 'utf8', timeout: 120000, shell: process.platform === 'win32',
});
let report = null;
try { report = JSON.parse(r.stdout || '{}'); } catch { /* ignore */ }
const high = Number(report?.metadata?.vulnerabilities?.high || 0) + Number(report?.metadata?.vulnerabilities?.critical || 0);
if (r.status !== 0 || high > 0) {
  console.error('AUDIT FAIL：高危/严重漏洞 ' + high + ' 个；' + (r.stderr || '').slice(0, 300));
  process.exit(1);
}
console.log('AUDIT PASS：运行时依赖 ' + runtimeDeps.length + ' 个，高危漏洞 0');
