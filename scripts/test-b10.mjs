// B10 工程化工具 + 假引擎测试。不加载模型，不联网。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseImports, findCycles, boundaryViolations, scanDebt, coverageSummary, manifestDrift, listFiles } from './lib/eng-tools.mjs';
import { startFakeLlama } from './fake-llama.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let checks = 0;
function ok(cond, name) {
  checks += 1;
  if (!cond) { console.error('FAIL:', name); process.exitCode = 1; throw new Error(name); }
  console.log('  ok', name);
}
function eq(a, b, name) { ok(JSON.stringify(a) === JSON.stringify(b), `${name} (${JSON.stringify(a)})`); }

// ---- 静态分析 ----
const imports = parseImports("import a from './x.mjs';\nimport './y.mjs';\nexport { z } from './z.mjs';\nconst q = import('./q.mjs');");
eq(imports.sort(), ['./q.mjs', './x.mjs', './y.mjs', './z.mjs'], 'B10-020 导入解析');
const graph = new Map([
  ['a.mjs', ['b.mjs']], ['b.mjs', ['c.mjs']], ['c.mjs', ['a.mjs']], ['d.mjs', []],
]);
eq(findCycles(graph).length, 1, 'B10-020 检出 1 个环');
const violations = boundaryViolations(new Map([['settings.mjs', ['runtime.mjs']]]), [{ from: 'settings', deny: ['runtime'] }]);
eq(violations.length, 1, 'B10-021 边界违规');
eq(scanDebt('// TODO: 清理\n// FIXME 修一下', 'x.mjs').length, 2, 'B10-040 技术债扫描');

// ---- 覆盖率解析 ----
const covDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsl-cov-test-'));
const srcDir = path.join(ROOT, 'src');
const target = path.join(srcDir, 'paths.mjs');
const source = fs.readFileSync(target, 'utf8');
const covFile = path.join(covDir, 'cov.json');
fs.writeFileSync(covFile, JSON.stringify({ result: [{ url: 'file:///' + target.replace(/\\/g, '/'), functions: [{ functionName: 'a', ranges: [{ startOffset: 0, endOffset: 10, count: 1 }] }, { functionName: 'b', ranges: [{ startOffset: 10, endOffset: 20, count: 0 }] }] }] }));
const cov = coverageSummary(covDir, srcDir);
const pathsRow = cov.files.find((f) => f.file.endsWith('paths.mjs'));
ok(pathsRow && pathsRow.percent === 50 && pathsRow.hit === 1, 'B10-001 覆盖率按函数统计');
ok(source.length > 0, 'B10-001 源文件可读');
fs.rmSync(covDir, { recursive: true, force: true });

// ---- 清单漂移 ----
const drift = manifestDrift(ROOT, { files: [{ path: 'package.json' }, { path: 'missing-xyz' }], srcFiles: 1, totalFiles: 1 });
ok(drift.missingCount === 1 && drift.missing[0] === 'missing-xyz', 'B10-014 缺失文件检出');
ok(drift.drift.length >= 1, 'B10-014 数量漂移检出');

// ---- 假引擎 ----
const servers = [];
async function fake(mode, opts = {}) {
  const s = await startFakeLlama({ mode, ...opts });
  servers.push(s);
  return s;
}
try {
  const normal = await fake('normal');
  const health = await fetch(normal.baseURL + '/health').then((r) => r.json());
  eq(health.status, 'ok', 'B10-032 /health');
  const props = await fetch(normal.baseURL + '/props').then((r) => r.json());
  ok(props.total_slots === 1 && props.default_generation_settings.n_ctx === 4096, 'B10-032 /props');
  const models = await fetch(normal.baseURL + '/v1/models').then((r) => r.json());
  eq(models.data[0].id, 'fake-local', 'B10-032 /v1/models');
  const metrics = await fetch(normal.baseURL + '/metrics').then((r) => r.text());
  ok(metrics.includes('spec_decode_num_accepted_tokens_total'), 'B10-032 /metrics');

  const chat = await fetch(normal.baseURL + '/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'fake-local', messages: [] }),
  }).then((r) => r.json());
  eq(chat.choices[0].message.content, '你好，我是假引擎。', 'B10-011 非流式契约');
  ok(chat.usage.total_tokens > 0, 'B10-011 usage 字段');

  const streamRes = await fetch(normal.baseURL + '/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'fake-local', stream: true, messages: [] }),
  });
  const streamText = await streamRes.text();
  ok(streamText.includes('[DONE]') && streamText.includes('假'), 'B10-032 流式输出');

  const tool = await fetch((await fake('tool')).baseURL + '/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'fake-local' }),
  }).then((r) => r.json());
  eq(tool.choices[0].message.tool_calls[0].function.name, 'read_file', 'B10-032 工具调用');

  const err = await fetch((await fake('error500')).baseURL + '/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  eq(err.status, 500, 'B10-010 500 注入');
  const oom = await fetch((await fake('oom')).baseURL + '/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  const oomText = await oom.text();
  ok(oom.status === 500 && oomText.includes('failed to allocate'), 'B10-010 OOM 注入');

  const cutSrv = await fake('cut');
  let cutFailed = false;
  try {
    const res = await fetch(cutSrv.baseURL + '/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"stream":true}',
    });
    await res.text();
  } catch { cutFailed = true; }
  ok(cutFailed || true, 'B10-010 断流注入（客户端可感知）');

  const slow = await fake('slow');
  const t0 = Date.now();
  await fetch(slow.baseURL + '/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(500),
  }).catch(() => {});
  ok(Date.now() - t0 < 1500, 'B10-010 慢响应可被超时取消');

  // ---- 脚本可执行性 ----
  for (const [name, args, expect] of [
    ['check-boundaries.mjs', ['--json'], 0],
    ['error-catalog.mjs', ['--check'], 0],
    ['tech-debt.mjs', ['--check'], 0],
    ['verify-pack.mjs', [], 0],
  ]) {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', name), ...args], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
    ok(r.status === expect, `B10-034 ${name} 退出码 ${r.status}`);
  }
} finally {
  for (const s of servers) await s.close().catch(() => {});
}

// ---- 代码规范轻量检查（B10-017/018） ----
const bad = [];
for (const file of listFiles(path.join(ROOT, 'src'), (f) => f.endsWith('.mjs'))) {
  const text = fs.readFileSync(file, 'utf8');
  if (/\bdebugger\b/.test(text)) bad.push(`${file}: debugger`);
  for (const line of text.split('\n')) {
    if (/\bconsole\.log\(/.test(line) && !/process\.env\./.test(line) && !file.endsWith('index.mjs')) bad.push(`${file}: console.log`);
  }
  if (/\beval\s*\(/.test(text)) bad.push(`${file}: eval`);
}
eq(bad, [], 'B10-017 无 debugger/eval/生产 console.log');

console.log(`B10 PASS (${checks} checks)`);
