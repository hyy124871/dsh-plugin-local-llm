// 黄金回归集：每次升级 llama.cpp、量化档或供给层后跑一遍。
// 覆盖宿主契约、供给规划、工具桥、代码生成、客户端兼容；不做真实联网。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cases = [
  ['宿主契约', 'test-host.mjs'],
  ['供给规划', 'test-supply.mjs'],
  ['显存估算', 'test-kv.mjs'],
  ['上下文预算', 'test-payload.mjs'],
  ['三段压缩', 'test-compact.mjs'],
  ['上下文预算视图', 'test-budget.mjs'],
  ['精确计数', 'test-tokens.mjs'],
  ['上下文真值', 'test-ctx.mjs'],
  ['能力探针', 'test-probe.mjs'],
  ['语言识别', 'test-lang.mjs'],
  ['媒体参数', 'test-media.mjs'],
  ['工具桥', 'test-bridge.mjs'],
  ['代码生成', 'test-codegen.mjs'],
  ['客户端兼容', 'test-client-compat.mjs'],
];
const results = [];
for (const [name, file] of cases) {
  const started = Date.now();
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', file)], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120000,
  });
  const ms = Date.now() - started;
  const ok = r.status === 0;
  results.push({ name, file, ok, ms, code: r.status });
  const tail = String(r.stdout || '').split(/\r?\n/).filter(Boolean).slice(-2).join(' | ');
  if (!ok) {
    console.error(`[FAIL] ${name} (${file}) ${ms}ms\n${tail}\n${String(r.stderr || '').slice(-400)}`);
  } else {
    console.log(`[ok] ${name} (${file}) ${ms}ms ${tail}`);
  }
}
const failed = results.filter((x) => !x.ok);
console.log(JSON.stringify({ total: results.length, failed: failed.length, results }));
if (failed.length) process.exit(1);
console.log('GOLDEN REGRESSION PASS');
