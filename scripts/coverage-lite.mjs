// B10-001/033：用 Node 内置 V8 覆盖率跑指定测试，输出按模块的字节覆盖率。
// 用法：node scripts/coverage-lite.mjs [--all] [--threshold=60]
// 默认只跑纯函数相关测试，避免每次几分钟。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { coverageSummary } from './lib/eng-tools.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const all = args.includes('--all');
const thresholdArg = args.find((a) => a.startsWith('--threshold='));
const threshold = thresholdArg ? Number(thresholdArg.split('=')[1]) : 60;

const pureTests = [
  'test-fit.mjs', 'test-budget.mjs', 'test-compact.mjs', 'test-tokens.mjs',
  'test-foundation.mjs', 'test-ngram.mjs', 'test-privacy.mjs', 'test-security.mjs', 'test-supply.mjs',
  'test-payload.mjs', 'test-lang.mjs',
];
const tests = all
  ? fs.readdirSync(path.join(ROOT, 'scripts')).filter((f) => /^test-.*\.mjs$/.test(f))
  : pureTests;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsl-cov-'));
const results = [];
try {
  for (const test of tests) {
    const file = path.join(ROOT, 'scripts', test);
    if (!fs.existsSync(file)) continue;
    const r = spawnSync(process.execPath, [file], {
      cwd: ROOT,
      env: { ...process.env, NODE_V8_COVERAGE: dir },
      encoding: 'utf8',
      timeout: 180000,
    });
    results.push({ test, code: r.status, ok: r.status === 0 });
    if (r.status !== 0) console.log(`FAIL ${test}: ${(r.stderr || r.stdout || '').slice(-400)}`);
  }
  const summary = coverageSummary(dir, path.join(ROOT, 'src'));
  const targetModules = ['fit.mjs', 'budget.mjs', 'compact.mjs', 'tokens.mjs', 'errors.mjs', 'privacy.mjs', 'security.mjs'];
  const targets = summary.files.filter((f) => targetModules.includes(path.basename(f.file)));
  console.log('\n函数覆盖率（低到高）：');
  for (const row of summary.files.slice(0, 25)) console.log(`  ${String(row.percent).padStart(5)}%  ${row.file} (${row.hit}/${row.functions})`);
  console.log(`\n总函数覆盖率：${summary.totalPercent}%（${summary.hitFunctions}/${summary.functions}）`);
  console.log('目标模块：');
  let below = 0;
  for (const name of targetModules) {
    const row = targets.find((f) => path.basename(f.file) === name);
    if (!row) { console.log(`  ${name}: 未覆盖（测试未加载）`); below += 1; continue; }
    const mark = row.percent >= 80 ? 'OK' : row.percent >= threshold ? 'WARN' : 'LOW';
    if (row.percent < 80) below += 1;
    console.log(`  ${name}: ${row.percent}% ${mark}`);
  }
  const md = [
    '# 覆盖率报告',
    '',
    `- 生成时间：${new Date().toISOString()}`,
    `- 测试：${tests.join('、')}`,
    `- 总函数覆盖率：${summary.totalPercent}%（${summary.hitFunctions}/${summary.functions}）`,
    '',
    '| 文件 | 函数覆盖率 | 已执行 / 函数数 |',
    '| --- | ---: | ---: |',
    ...summary.files.map((r) => `| \`${r.file}\` | ${r.percent}% | ${r.hit} / ${r.functions} |`),
    '',
    '> 覆盖率按函数是否至少执行一次统计（V8 range count），不等同于行覆盖率；用于发现长期没人执行的模块。',
    '',
  ].join('\n');
  fs.mkdirSync(path.join(ROOT, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'docs', 'coverage.md'), md, 'utf8');
  console.log(`\n报告：docs/coverage.md；低于 80% 的目标模块 ${below} 个`);
  if (results.some((r) => !r.ok)) process.exitCode = 1;
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
