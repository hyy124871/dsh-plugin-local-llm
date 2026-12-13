#!/usr/bin/env node
// W2-D2：--parallel 分档、kv-unified、网关并发跟随、双并发槽位测试。不启动模型。
import assert from 'node:assert/strict';
import {
  parallelTier,
  parseParallelArgs,
  resolveParallelPlan,
  effectiveMaxConcurrent,
  parallelArgs,
  createSlotPool,
} from '../src/parallel.mjs';

let checks = 0;
async function ok(name, fn) {
  await fn();
  checks += 1;
  console.log(`  ok  ${name}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

await ok('显存分档：2GB -> 1，8GB -> 2，12GB+ -> 4', () => {
  assert.equal(parallelTier(2), 1);
  assert.equal(parallelTier(7.9), 1);
  assert.equal(parallelTier(8), 2);
  assert.equal(parallelTier(11.9), 2);
  assert.equal(parallelTier(12), 4);
  assert.equal(parallelTier(24), 4);
  assert.equal(parallelTier(0), 1);
});

await ok('auto 2GB：1 槽，不加 kv-unified', () => {
  const plan = resolveParallelPlan({ runtime: { parallelMode: 'auto' }, vramGB: 2 });
  assert.equal(plan.parallel, 1);
  assert.equal(plan.mode, 'auto');
  assert.equal(plan.kvUnified, false);
  assert.deepEqual(plan.args, []);
  assert.deepEqual(parallelArgs(plan), ['--parallel', '1']);
});

await ok('auto 8GB：2 槽 + --kv-unified', () => {
  const plan = resolveParallelPlan({ runtime: { parallelMode: 'auto' }, vramGB: 8 });
  assert.equal(plan.parallel, 2);
  assert.equal(plan.kvUnified, true);
  assert.deepEqual(plan.args, ['--kv-unified']);
  assert.deepEqual(parallelArgs(plan), ['--parallel', '2', '--kv-unified']);
});
await ok('auto 16GB：4 槽 + --kv-unified', () => {
  const plan = resolveParallelPlan({ runtime: { parallelMode: 'auto' }, vramGB: 16 });
  assert.equal(plan.parallel, 4);
  assert.equal(plan.kvUnified, true);
  assert.deepEqual(plan.args, ['--kv-unified']);
});

await ok('manual 模式按配置固定槽数', () => {
  const plan = resolveParallelPlan({ runtime: { parallelMode: 'manual', parallel: 3 }, vramGB: 2 });
  assert.equal(plan.parallel, 3);
  assert.equal(plan.mode, 'manual');
  assert.equal(plan.source, 'config');
  assert.equal(plan.kvUnified, true);
});

await ok('旧配置 parallel>1 视为手工值', () => {
  const plan = resolveParallelPlan({ runtime: { parallel: 2 }, vramGB: 2 });
  assert.equal(plan.parallel, 2);
  assert.equal(plan.source, 'legacy');
  assert.equal(plan.reason, 'legacy-explicit');
  assert.equal(plan.kvUnified, true);
});

await ok('手工 --parallel 4 优先，插件不重复追加', () => {
  const parsed = parseParallelArgs('--poll 100 --parallel 4');
  assert.equal(parsed.manual, true);
  assert.equal(parsed.parallel, 4);
  const plan = resolveParallelPlan({ runtime: { parallelMode: 'auto' }, vramGB: 16, extraArgs: '--poll 100 --parallel 4' });
  assert.equal(plan.parallel, 4);
  assert.equal(plan.source, 'manual');
  assert.deepEqual(plan.args, []);
});

await ok('手工 --parallel=2 / -np 2 / --kv-unified 被识别', () => {
  assert.equal(parseParallelArgs('--parallel=2').parallel, 2);
  assert.equal(parseParallelArgs('-np 2').parallel, 2);
  assert.equal(parseParallelArgs('--parallel 2 --kv-unified').kvUnified, true);
  assert.equal(parseParallelArgs('--parallel 2 --kv-unified=false').kvUnified, false);
});

await ok('parallel 夹在 1–8', () => {
  assert.equal(resolveParallelPlan({ runtime: { parallelMode: 'manual', parallel: 999 } }).parallel, 8);
  assert.equal(resolveParallelPlan({ runtime: { parallelMode: 'manual', parallel: -2 } }).parallel, 1);
});

await ok('diskinfer 固定 1 槽', () => {
  const plan = resolveParallelPlan({ runtime: { parallelMode: 'auto' }, vramGB: 24, engine: 'diskinfer' });
  assert.equal(plan.parallel, 1);
  assert.equal(plan.source, 'engine');
  assert.equal(plan.kvUnified, false);
});

await ok('网关 auto 跟随服务端 parallel', () => {
  const info = effectiveMaxConcurrent({ maxConcurrentMode: 'auto', maxConcurrent: 1 }, 2);
  assert.equal(info.value, 2);
  assert.equal(info.source, 'server');
});

await ok('网关 manual / 旧配置使用固定值', () => {
  assert.equal(effectiveMaxConcurrent({ maxConcurrentMode: 'manual', maxConcurrent: 3 }, 2).value, 3);
  assert.equal(effectiveMaxConcurrent({ maxConcurrent: 2 }, 4).value, 2);
  assert.equal(effectiveMaxConcurrent({ maxConcurrent: 1 }, 4).value, 4);
  assert.equal(effectiveMaxConcurrent({ maxConcurrentMode: 'auto' }, 0).value, 1);
});

await ok('双并发：limit=2 时两个请求都立即拿到槽，不被拒绝', async () => {
  const pool = createSlotPool();
  const a = await pool.acquire({ limit: 2, timeoutMs: 3000, label: 'a' });
  const b = await pool.acquire({ limit: 2, timeoutMs: 3000, label: 'b' });
  assert.equal(a, true);
  assert.equal(b, true);
  const stats = pool.stats();
  assert.equal(stats.running, 2);
  assert.equal(stats.waiting, 0);
  pool.release();
  pool.release();
  assert.equal(pool.stats().running, 0);
});

await ok('单槽排队：第二个请求等待后拿到槽，排队数归零', async () => {
  const pool = createSlotPool();
  const t0 = Date.now();
  assert.equal(await pool.acquire({ limit: 1, timeoutMs: 3000, label: 'first' }), true);
  let secondDone = false;
  const second = pool.acquire({ limit: 1, timeoutMs: 3000, label: 'second' }).then((got) => {
    secondDone = true;
    return got;
  });
  await sleep(160);
  assert.equal(secondDone, false, '第二个请求应在排队');
  assert.equal(pool.stats().waiting, 1);
  pool.release();
  assert.equal(await second, true);
  assert.equal(pool.stats().running, 1);
  assert.equal(pool.stats().waiting, 0);
  assert.ok(pool.stats().lastWaitMs >= 140, '排队等待时间应被记录');
  pool.release();
  assert.equal(pool.stats().running, 0);
  assert.ok(Date.now() - t0 >= 150);
});

console.log(`PARALLEL TEST PASS (${checks} checks)`);
