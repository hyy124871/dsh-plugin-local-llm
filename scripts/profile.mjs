// B10-038：一键采集 CPU profile。默认跑 test-host，产物在 docs/profiles。
// 用法：node scripts/profile.mjs [scripts/test-host.mjs]

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = process.argv[2] || 'scripts/test-host.mjs';
const dir = path.join(ROOT, 'docs', 'profiles');
fs.mkdirSync(dir, { recursive: true });
const before = new Set(fs.readdirSync(dir));
const r = spawnSync(process.execPath, ['--cpu-prof', `--cpu-prof-dir=${dir}`, path.join(ROOT, target)], {
  cwd: ROOT, encoding: 'utf8', timeout: 300000,
});
const created = fs.readdirSync(dir).filter((f) => !before.has(f) && f.endsWith('.cpuprofile'));
console.log(r.stdout?.slice(-500) || '');
if (r.status !== 0) console.error(r.stderr?.slice(-1000) || `退出码 ${r.status}`);
console.log(`PROFILE ${r.status === 0 ? 'OK' : 'FAIL'}：${created.length} 个文件`);
for (const f of created) console.log('  docs/profiles/' + f);
console.log('打开方式：Chrome DevTools → Performance → Load profile，或 https://speedscope.app 拖入。');
if (r.status !== 0 || !created.length) process.exitCode = 1;
