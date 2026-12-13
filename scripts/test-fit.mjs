#!/usr/bin/env node
// W2-D1：fit 参数策略 + /models.memory 归一测试。不启动模型。
import assert from 'node:assert/strict';
import { resolveFitPlan, parseFitArgs, summarizeMemory, hasManualFit } from '../src/fit.mjs';

let checks = 0;
function ok(name, fn) {
  fn();
  checks += 1;
  console.log(`  ok  ${name}`);
}

const baseRuntime = { fit: 'auto', fitCtx: 4096, fitTarget: '', ngl: -1, ctx: 1048576, extraArgs: '' };

ok('默认 auto 生成 --fit on --fit-ctx 4096', () => {
  const plan = resolveFitPlan({ runtime: baseRuntime });
  assert.equal(plan.mode, 'on');
  assert.equal(plan.source, 'auto');
  assert.deepEqual(plan.args, ['--fit', 'on', '--fit-ctx', '4096']);
});

ok('显式 ngl -> --fit off', () => {
  const plan = resolveFitPlan({ runtime: { ...baseRuntime, ngl: 24 } });
  assert.equal(plan.mode, 'off');
  assert.equal(plan.reason, 'explicit-ngl');
  assert.deepEqual(plan.args, ['--fit', 'off']);
});

ok('显式 ctx -> --fit off', () => {
  const plan = resolveFitPlan({ runtime: { ...baseRuntime, ctx: 262144 } });
  assert.equal(plan.mode, 'off');
  assert.equal(plan.reason, 'explicit-ctx');
});

ok('按模型覆盖 ctx -> --fit off', () => {
  const plan = resolveFitPlan({ runtime: baseRuntime, modelSettings: { ctx: 65536 } });
  assert.equal(plan.mode, 'off');
  assert.equal(plan.reason, 'explicit-ctx');
});

ok('手工 --fit off 优先且不追加插件参数', () => {
  const extraArgs = '--poll 100 --prio 2 --fit off';
  const plan = resolveFitPlan({ runtime: baseRuntime, extraArgs });
  assert.equal(plan.mode, 'off');
  assert.equal(plan.source, 'manual');
  assert.deepEqual(plan.args, []);
  assert.equal(hasManualFit(extraArgs), true);
});

ok('手工 --fit on --fit-ctx 8192 被识别', () => {
  const parsed = parseFitArgs('--fit on --fit-ctx 8192');
  assert.equal(parsed.manual, true);
  assert.equal(parsed.mode, 'on');
  assert.equal(parsed.fitCtx, 8192);
  const plan = resolveFitPlan({ runtime: baseRuntime, extraArgs: '--fit on --fit-ctx 8192' });
  assert.equal(plan.source, 'manual');
  assert.equal(plan.fitCtx, 8192);
  assert.deepEqual(plan.args, []);
});

ok('runtime.fit=on 可覆盖显式 ngl，但仍尊重手工 --fit', () => {
  const forced = resolveFitPlan({ runtime: { ...baseRuntime, fit: 'on', ngl: 24 } });
  assert.equal(forced.mode, 'on');
  assert.equal(forced.source, 'config');
  const manual = resolveFitPlan({ runtime: { ...baseRuntime, fit: 'on', ngl: 24 }, extraArgs: '--fit off' });
  assert.equal(manual.source, 'manual');
  assert.equal(manual.mode, 'off');
});

ok('fitCtx 夹在 1024–131072', () => {
  const low = resolveFitPlan({ runtime: { ...baseRuntime, fitCtx: 1 } });
  assert.equal(low.fitCtx, 1024);
  const high = resolveFitPlan({ runtime: { ...baseRuntime, fitCtx: 999999 } });
  assert.equal(high.fitCtx, 131072);
});

ok('/models.memory.effective 合并 host/device 字节', () => {
  const mem = {
    status: 'measured',
    effective: {
      n_ctx: 2048,
      devices: [
        { kind: 'host', name: 'Host', model: 13425408, context: 14155776, compute: 71225344 },
        { kind: 'device', name: 'Vulkan0', model: 1048576, context: 2097152, compute: 0 },
      ],
    },
  };
  const view = summarizeMemory(mem);
  assert.equal(view.available, true);
  assert.equal(view.source, 'effective');
  assert.equal(view.nCtx, 2048);
  assert.equal(view.bytes, 13425408 + 14155776 + 71225344 + 1048576 + 2097152);
  assert.equal(view.gb, Math.round((view.bytes / 1024 ** 3) * 100) / 100);
});

ok('memory 缺失不伪造 0GB 可用', () => {
  const view = summarizeMemory(null);
  assert.equal(view.available, false);
  assert.equal(view.source, 'none');
});

console.log(`FIT TEST PASS (${checks} checks)`);
