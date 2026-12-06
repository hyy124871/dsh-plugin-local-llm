// D3 上下文真值自测：/props 实测优先、GGUF 声明只作对比、探针失败明确回退来源。
// 前半段是纯函数；后半段用 mock llama-server 走真实 adoptServer 接管链路。
// 全程用临时 LOCAL_LLM_HOME，不启动 llama-server，不碰用户真实 server.json。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ctx-test-'));
process.env.LOCAL_LLM_HOME = home;
process.env.DSH_LOCAL_LLM_TEST = '1';

const { resolveContextView, contextViewFromServer, formatContextLabel, CONTEXT_SOURCE } = await import('../src/context.mjs');
const { adoptServer, serverStatus } = await import('../src/runtime.mjs');

let checks = 0;
function check(name, fn) {
  fn();
  checks += 1;
  console.log(`[ok] ${name}`);
}
async function checkAsync(name, fn) {
  await fn();
  checks += 1;
  console.log(`[ok] ${name}`);
}

// 1) 验收场景：Spark 声明 1M，16GB 机器实际只起 65536
check('Spark 1M -> 探针 65536，声明保留 1048576', () => {
  const view = resolveContextView({
    requestedCtx: 1048576,
    metaContextLength: 1048576,
    probed: { ok: true, nCtx: 65536, nCtxTrain: 1048576 },
  });
  assert.equal(view.effective, 65536);
  assert.equal(view.declared, 1048576);
  assert.equal(view.source, CONTEXT_SOURCE.PROBE);
  assert.equal(view.adjusted, true, '请求 1M、实际 64K，必须标记已校正');
  assert.equal(formatContextLabel(view), '实际 65536（GGUF 声明 1048576）');
});

check('面板不再把 1M 当实际值', () => {
  const label = formatContextLabel(resolveContextView({
    requestedCtx: 1048576,
    metaContextLength: 1048576,
    probed: { ok: true, nCtx: 65536, nCtxTrain: 1048576 },
  }));
  assert.ok(!label.startsWith('实际 1048576'), label);
  assert.ok(label.includes('实际 65536'), label);
});

// 2) 探针值与请求值一致：不算校正
check('探针值等于请求值时不标记校正', () => {
  const view = resolveContextView({
    requestedCtx: 65536,
    metaContextLength: 262144,
    probed: { ok: true, nCtx: 65536, nCtxTrain: 262144 },
  });
  assert.equal(view.effective, 65536);
  assert.equal(view.adjusted, false);
  assert.equal(formatContextLabel(view), '实际 65536（GGUF 声明 262144）');
});

// 3) llama.cpp 自己往下压：请求 64K、实际 32K
check('运行时自我下调到 32768 时以探针为准', () => {
  const view = resolveContextView({
    requestedCtx: 65536,
    metaContextLength: 262144,
    probed: { ok: true, nCtx: 32768, nCtxTrain: 262144 },
  });
  assert.equal(view.effective, 32768);
  assert.equal(view.adjusted, true);
  assert.equal(formatContextLabel(view), '实际 32768（GGUF 声明 262144）');
});

// 4) n_ctx_train 比元数据更大时，声明取两者最大
check('n_ctx_train 大于 GGUF 元数据时取最大声明', () => {
  const view = resolveContextView({
    requestedCtx: 131072,
    metaContextLength: 131072,
    probed: { ok: true, nCtx: 65536, nCtxTrain: 262144 },
  });
  assert.equal(view.effective, 65536);
  assert.equal(view.declared, 262144);
});

// 5) 探针失败三态之一：回退启动值，来源标 metadata
check('探针超时回退启动值并标注未探针', () => {
  const view = resolveContextView({
    requestedCtx: 16384,
    metaContextLength: 1048576,
    probed: { ok: false, reason: 'timeout' },
  });
  assert.equal(view.effective, 16384);
  assert.equal(view.declared, 1048576);
  assert.equal(view.source, CONTEXT_SOURCE.METADATA);
  assert.equal(view.reason, 'timeout');
  assert.equal(formatContextLabel(view), '实际 16384（GGUF 声明 1048576）（未探针，来自启动值）');
});

check('探针失败且无请求值时用 fallbackCtx', () => {
  const view = resolveContextView({
    requestedCtx: 0,
    fallbackCtx: 8192,
    metaContextLength: 32768,
    probed: { ok: false, reason: 'not-started' },
  });
  assert.equal(view.effective, 8192);
  assert.equal(view.source, CONTEXT_SOURCE.METADATA);
});

check('探针完全不可用且无启动值时用声明值兜底', () => {
  const view = resolveContextView({ metaContextLength: 32768 });
  assert.equal(view.effective, 32768);
  assert.equal(view.source, CONTEXT_SOURCE.METADATA);
  assert.equal(formatContextLabel(view), '实际 32768（未探针，来自启动值）');
});

check('探针成功但缺 n_ctx 时也回退，不伪造实测', () => {
  const view = resolveContextView({
    requestedCtx: 32768,
    metaContextLength: 262144,
    probed: { ok: true, nCtx: 0, nCtxTrain: 262144 },
  });
  assert.equal(view.effective, 32768);
  assert.equal(view.source, CONTEXT_SOURCE.METADATA);
});

// 6) 声明与实际相同：不重复括号
check('声明等于实际时不重复展示声明', () => {
  const label = formatContextLabel({
    effective: 65536, declared: 65536, source: CONTEXT_SOURCE.PROBE,
  });
  assert.equal(label, '实际 65536');
});

check('没有有效上下文时明确未知', () => {
  assert.equal(formatContextLabel({ effective: 0, declared: 0 }), '上下文未知');
});

// 7) 从 server.json 还原（重启插件后不重新探测也能说清来源）
check('server.json 有 ctxSource=probe 时还原实测文案', () => {
  const view = contextViewFromServer({
    ctx: 65536,
    nativeContextLength: 262144,
    ctxSource: 'probe',
    probeSource: 'probe',
  }, 262144);
  assert.equal(view.effective, 65536);
  assert.equal(view.declared, 262144);
  assert.equal(view.source, CONTEXT_SOURCE.PROBE);
  assert.equal(formatContextLabel(view), '实际 65536（GGUF 声明 262144）');
});

check('旧 server.json 没有 ctxSource 时按 probeSource 兼容', () => {
  const view = contextViewFromServer({
    ctx: 65536,
    nativeContextLength: 262144,
    probeSource: 'probe',
  }, 262144);
  assert.equal(view.source, CONTEXT_SOURCE.PROBE);
});

check('server.json 记录 metadata 来源时保持未探针文案', () => {
  const view = contextViewFromServer({
    ctx: 8192,
    nativeContextLength: 262144,
    ctxSource: 'metadata',
    probeReason: 'timeout',
  }, 262144);
  assert.equal(view.source, CONTEXT_SOURCE.METADATA);
  assert.equal(view.reason, 'timeout');
  assert.ok(formatContextLabel(view).includes('未探针'));
});

check('server.json 的 ctxRequested 与 ctx 不同则标记校正', () => {
  const view = contextViewFromServer({
    ctx: 65536,
    ctxRequested: 262144,
    nativeContextLength: 262144,
    ctxSource: 'probe',
  }, 262144);
  assert.equal(view.adjusted, true);
  assert.equal(view.requested, 262144);
});

check('声明值永远不低于实际值', () => {
  const a = resolveContextView({
    requestedCtx: 65536,
    metaContextLength: 16384,
    probed: { ok: true, nCtx: 65536 },
  });
  assert.ok(a.declared >= a.effective, `${a.declared} < ${a.effective}`);
  const b = contextViewFromServer({ ctx: 65536, nativeContextLength: 16384 }, 16384);
  assert.ok(b.declared >= b.effective, `${b.declared} < ${b.effective}`);
});

// 8) 数值清洗：字符串、负数、NaN 不让面板显示脏值
check('脏输入被清洗为正整数', () => {
  const view = resolveContextView({
    requestedCtx: '65536',
    metaContextLength: '-1',
    probed: { ok: true, nCtx: '32768.4' },
  });
  assert.equal(view.effective, 32768);
  assert.equal(view.declared, 32768);
  const clean = resolveContextView({ requestedCtx: NaN, metaContextLength: 0 });
  assert.equal(clean.effective, 0);
});

// 9) R1 14B 真实形态：用户选 128K，CPU 回退只起 8K
check('R1 14B 128K 请求在 CPU 回退到 8192', () => {
  const view = resolveContextView({
    requestedCtx: 131072,
    metaContextLength: 131072,
    probed: { ok: true, nCtx: 8192, nCtxTrain: 131072 },
  });
  assert.equal(view.effective, 8192);
  assert.equal(view.adjusted, true);
  assert.equal(formatContextLabel(view), '实际 8192（GGUF 声明 131072）');
});

// 10) 真实接管链路：mock llama-server 的 /props 说 65536，落盘 server.json 写着 1M
const modelPath = path.join(home, 'Spark-X2.6-1.7B-Q4_K_M.gguf');
fs.writeFileSync(modelPath, 'test-model');
const propsPayload = {
  default_generation_settings: { n_ctx: 65536, n_ctx_train: 1048576 },
  chat_template_caps: { supports_tools: true, supports_system_role: true, supports_string_content: true },
  build_info: 'b12606-ctx-test',
  total_slots: 1,
  modalities: { vision: false, video: false, audio: false },
};
let propsMode = 'ok';
const srv = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  if (req.url === '/props') {
    if (propsMode === 'fail') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{"error":"boom"}');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(propsPayload));
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end('{}');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
const serverFile = path.join(home, 'server.json');
function writeSaved(ctx = 1048576) {
  fs.writeFileSync(serverFile, JSON.stringify({
    pid: process.pid,
    port,
    modelPath,
    modelName: 'Spark-X2.6-1.7B-Q4_K_M',
    modelId: 'local-spark-x2.6-1.7b-q4_k_m',
    ctx,
    ctxRequested: 1048576,
    nativeContextLength: 1048576,
    probeSource: 'probe',
    capabilities: {},
    ngl: 0,
    threads: 4,
  }), 'utf8');
}

await checkAsync('adoptServer 以 /props 的 65536 覆盖落盘的 1M', async () => {
  writeSaved(1048576);
  const adopted = await adoptServer({ apiKey: 'test-key', runtime: {} });
  assert.ok(adopted, '应成功接管 mock 服务');
  assert.equal(adopted.ctx, 65536);
  assert.equal(adopted.ctxSource, 'probe');
  assert.equal(adopted.ctxRequested, 1048576);
  assert.equal(adopted.ctxAdjusted, true);
  assert.equal(adopted.nativeContextLength, 1048576);
  assert.equal(formatContextLabel(contextViewFromServer(adopted, 1048576)), '实际 65536（GGUF 声明 1048576）');
});

await checkAsync('serverStatus 暴露探针后的 state.ctx', () => {
  const st = serverStatus();
  assert.equal(st.ctx, 65536);
  assert.equal(st.ctxSource, 'probe');
});

await checkAsync('探针 500 时回退落盘值并标 metadata', async () => {
  propsMode = 'fail';
  writeSaved(1048576);
  const adopted = await adoptServer({ apiKey: 'test-key', runtime: {} });
  assert.ok(adopted);
  assert.equal(adopted.ctx, 1048576);
  assert.equal(adopted.ctxSource, 'metadata');
  assert.equal(adopted.ctxAdjusted, false);
  assert.ok(formatContextLabel(contextViewFromServer(adopted, 1048576)).includes('未探针'));
  propsMode = 'ok';
});

await new Promise((r) => srv.close(r));
fs.rmSync(home, { recursive: true, force: true });

console.log(JSON.stringify({ checks }));
console.log('CTX TEST PASS');

