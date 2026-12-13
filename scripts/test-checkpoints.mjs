#!/usr/bin/env node
// W2-D3：--ctx-checkpoints 只对滑窗模型默认开启；手工参数优先。不启动模型。
import assert from 'node:assert/strict';
import {
  DEFAULT_CTX_CHECKPOINTS,
  MAX_CTX_CHECKPOINTS,
  isSlidingWindowModel,
  parseCheckpointArgs,
  resolveCheckpointPlan,
  checkpointArgs,
} from '../src/checkpoints.mjs';

let checks = 0;
async function ok(name, fn) {
  await fn();
  checks += 1;
  console.log(`  ok  ${name}`);
}

const sparkMeta = {
  arch: 'spark2_5',
  slidingWindow: 512,
  slidingWindowPattern: [true, true, true, false, true, true, true, false],
};
const plainMeta = { arch: 'qwen3', slidingWindow: 0, slidingWindowPattern: null };

await ok('Spark 元数据识别为滑窗模型', () => {
  assert.equal(isSlidingWindowModel({ name: 'Spark-X2.6 1.7B', modelId: 'local-spark' }, sparkMeta), true);
  assert.equal(isSlidingWindowModel({ name: 'Qwen3.5-0.8B', modelId: 'local-qwen' }, plainMeta), false);
});

await ok('元数据缺失时按 Spark 名称/架构兜底', () => {
  assert.equal(isSlidingWindowModel({ name: 'Spark-X2.6 1.7B' }, {}), true);
  assert.equal(isSlidingWindowModel({ name: 'spark-x2.6' }, {}), true);
  assert.equal(isSlidingWindowModel({ name: 'Qwen3.8 2B' }, {}), false);
  assert.equal(isSlidingWindowModel({ name: 'GLM-5.3 Flash DGX Spark Q2 蒸馏版' }, {}), false);
});

await ok('auto 模式：Spark 默认 8 个检查点', () => {
  const plan = resolveCheckpointPlan({ runtime: { ctxCheckpointsMode: 'auto' }, meta: sparkMeta, model: { name: 'Spark' } });
  assert.equal(plan.checkpoints, DEFAULT_CTX_CHECKPOINTS);
  assert.equal(plan.source, 'auto');
  assert.equal(plan.reason, 'sliding-window');
  assert.equal(plan.sliding, true);
  assert.deepEqual(plan.args, ['--ctx-checkpoints', '8']);
  assert.deepEqual(checkpointArgs(plan), ['--ctx-checkpoints', '8']);
});

await ok('auto 模式：普通模型不追加参数', () => {
  const plan = resolveCheckpointPlan({ runtime: { ctxCheckpointsMode: 'auto' }, meta: plainMeta, model: { name: 'Qwen3.8 2B' } });
  assert.equal(plan.checkpoints, 0);
  assert.equal(plan.source, 'default');
  assert.equal(plan.reason, 'not-sliding-window');
  assert.equal(plan.sliding, false);
  assert.deepEqual(plan.args, []);
});

await ok('manual 模式按配置固定值', () => {
  const plan = resolveCheckpointPlan({
    runtime: { ctxCheckpointsMode: 'manual', ctxCheckpoints: 4 },
    meta: sparkMeta,
    model: { name: 'Spark' },
  });
  assert.equal(plan.checkpoints, 4);
  assert.equal(plan.source, 'config');
  assert.equal(plan.reason, 'manual');
  assert.deepEqual(plan.args, ['--ctx-checkpoints', '4']);
});

await ok('manual 0 表示关闭检查点', () => {
  const plan = resolveCheckpointPlan({
    runtime: { ctxCheckpointsMode: 'manual', ctxCheckpoints: 0 },
    meta: sparkMeta,
    model: { name: 'Spark' },
  });
  assert.equal(plan.checkpoints, 0);
  assert.deepEqual(plan.args, []);
  assert.deepEqual(checkpointArgs(plan), []);
});

await ok('manual 值夹在 0–64', () => {
  assert.equal(resolveCheckpointPlan({ runtime: { ctxCheckpointsMode: 'manual', ctxCheckpoints: 999 } }).checkpoints, MAX_CTX_CHECKPOINTS);
  assert.equal(resolveCheckpointPlan({ runtime: { ctxCheckpointsMode: 'manual', ctxCheckpoints: -1 } }).checkpoints, 0);
});

await ok('手工 --ctx-checkpoints 优先且不重复追加', () => {
  const parsed = parseCheckpointArgs('--poll 100 --ctx-checkpoints 12');
  assert.equal(parsed.manual, true);
  assert.equal(parsed.checkpoints, 12);
  const plan = resolveCheckpointPlan({
    runtime: { ctxCheckpointsMode: 'auto' },
    extraArgs: '--poll 100 --ctx-checkpoints 12',
    meta: sparkMeta,
    model: { name: 'Spark' },
  });
  assert.equal(plan.checkpoints, 12);
  assert.equal(plan.source, 'manual');
  assert.equal(plan.reason, 'extra-args');
  assert.deepEqual(plan.args, []);
  assert.deepEqual(checkpointArgs(plan), []);
});

await ok('三个别名 --swa-checkpoints / -ctxcp / =写法都能识别', () => {
  assert.equal(parseCheckpointArgs('--swa-checkpoints 6').checkpoints, 6);
  assert.equal(parseCheckpointArgs('-ctxcp 3').checkpoints, 3);
  assert.equal(parseCheckpointArgs('--ctx-checkpoints=2').checkpoints, 2);
  assert.equal(parseCheckpointArgs('--ctx-checkpoints=999').checkpoints, MAX_CTX_CHECKPOINTS);
});

await ok('diskinfer 固定关闭检查点', () => {
  const plan = resolveCheckpointPlan({
    runtime: { ctxCheckpointsMode: 'auto' },
    meta: sparkMeta,
    model: { name: 'Spark' },
    engine: 'diskinfer',
  });
  assert.equal(plan.checkpoints, 0);
  assert.equal(plan.source, 'engine');
  assert.equal(plan.reason, 'diskinfer');
  assert.equal(plan.sliding, false);
  assert.deepEqual(plan.args, []);
});

await ok('非 Spark 的滑窗元数据也按滑窗处理', () => {
  const meta = { arch: 'other-swa', slidingWindow: 1024, slidingWindowPattern: [true, false] };
  const plan = resolveCheckpointPlan({ runtime: { ctxCheckpointsMode: 'auto' }, meta, model: { name: 'Other' } });
  assert.equal(plan.checkpoints, 8);
  assert.equal(plan.reason, 'sliding-window');
});

console.log(`CHECKPOINT TEST PASS (${checks} checks)`);
