// /props 能力探针自测：成功、三态失败、in-flight 去重、缓存与 build_info 失效。
// 用临时 LOCAL_LLM_HOME，绝不碰用户真实 probe-cache.json。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-probe-test-'));
process.env.LOCAL_LLM_HOME = home;
process.env.DSH_LOCAL_LLM_TEST = '1';

const { probeLlamaServer, readProbeCache, clearProbeCache, PROBE_CACHE_FILE } = await import('../src/probe.mjs');
const { capabilitiesFor, effectiveCapabilities } = await import('../src/capabilities.mjs');

const modelId = 'local-qwen3.5-0.8b-q4_k_m';
const modelPath = path.join(home, 'Qwen3.5-0.8B-Q4_K_M.gguf');
fs.writeFileSync(modelPath, 'test-model');

const propsPayload = {
  default_generation_settings: { n_ctx: 65536, n_ctx_train: 262144 },
  chat_template_caps: {
    supports_tools: true,
    supports_tool_choice: true,
    supports_parallel_tool_calls: true,
    supports_system_role: true,
    supports_string_content: true,
    supports_object_arguments: true,
    supports_reasoning_effort: true,
    supports_structured_output: true,
    supports_json_schema: true,
    reasoning_effort_levels: ['low', 'medium', 'high'],
    reasoning_effort_rejected: ['minimal'],
  },
  build_info: 'b12606-test',
  total_slots: 2,
  modalities: { vision: true, video: false, audio: false },
};

let mode = 'ok';
let propsHits = 0;
const srv = http.createServer((req, res) => {
  if (req.url === '/props') {
    propsHits += 1;
    if (mode === 'slow') {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(propsPayload));
        }
      }, 1200);
      return;
    }
    if (mode === 'bad') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('not json');
      return;
    }
    if (mode === '500') {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('server exploded');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(propsPayload));
    return;
  }
  if (req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      object: 'list',
      data: [{
        id: modelId,
        object: 'model',
        status: { value: 'loaded' },
        architecture: { input_modalities: ['text', 'image'] },
      }],
    }));
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('not found');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;

const base = capabilitiesFor(
  { name: 'Qwen3.5 0.8B', paramsB: 0.8 },
  { id: 'Q4_K_M', bits: 4, gb: 0.5 },
  { modelId, contextLength: 262144 },
);
assert.equal(base.source, 'gguf');
assert.equal(base.supportsTools, false, '基线：0.8B 不应由参数量宣称原生工具');

// 1) 成功：/props + /models 实测覆盖静态能力
const ok = await probeLlamaServer({ port, modelId, modelPath, baseCapabilities: base, timeoutMs: 2000 });
assert.equal(ok.ok, true);
assert.equal(ok.source, 'probe');
assert.equal(ok.nCtx, 65536);
assert.equal(ok.nCtxTrain, 262144);
assert.equal(ok.buildInfo, 'b12606-test');
assert.equal(ok.modelStatus, 'loaded');
assert.deepEqual(ok.inputModalities, ['text', 'image']);
assert.equal(ok.capabilities.source, 'probe');
assert.equal(ok.capabilities.capabilitySource, 'probe');
assert.equal(ok.capabilities.supportsTools, true, 'D1 验收：0.8B 的 supportsTools 必须从 false 变 true');
assert.equal(ok.capabilities.contextLength, 65536);
assert.equal(ok.capabilities.nativeContextLength, 262144);
assert.equal(ok.capabilities.supportsVision, true);
assert.equal(ok.capabilities.supportsStructured, true);
assert.equal(ok.capabilities.supportsReasoningEffort, true);
assert.equal(ok.capabilities.totalSlots, 2);
assert.equal(ok.capabilities.buildInfo, 'b12606-test');

// 1b) service/gateway 用的 effectiveCapabilities 也要能接住 probe 结果
const liveOk = effectiveCapabilities(base, {
  ok: true,
  source: 'probe',
  ctx: ok.nCtx,
  supportsTools: ok.supportsTools,
  supportsReasoningEffort: ok.supportsReasoningEffort,
  supportsStructured: ok.supportsStructured,
  chatTemplateCaps: ok.chatTemplateCaps,
  buildInfo: ok.buildInfo,
  capabilities: ok.capabilities,
});
assert.equal(liveOk.source, 'probe');
assert.equal(liveOk.supportsTools, true);
assert.equal(liveOk.contextLength, 65536);
assert.equal(liveOk.buildInfo, 'b12606-test');

// 2) 缓存：key 含 build_info，命中时不重新发 /props
assert.equal(fs.existsSync(PROBE_CACHE_FILE), true, 'probe-cache.json 应已写入');
const cache = JSON.parse(fs.readFileSync(PROBE_CACHE_FILE, 'utf8'));
const keys = Object.keys(cache.entries || {});
assert.equal(keys.length > 0, true);
assert.equal(keys.some((k) => k.includes('b12606-test')), true, '缓存 key 应包含 build_info');
const cached = readProbeCache({ modelId, buildInfo: 'b12606-test', modelPath });
assert.ok(cached, '同 build_info + 同模型文件应命中缓存');
assert.equal(readProbeCache({ modelId, buildInfo: 'b12606-next', modelPath }), null, 'build_info 变化应让缓存自动失效');
mode = 'slow';
const before = propsHits;
const cachedRun = await probeLlamaServer({ port, modelId, modelPath, baseCapabilities: base, buildInfo: 'b12606-test', timeoutMs: 2000 });
assert.equal(cachedRun.ok, true);
assert.equal(cachedRun.cached, true);
assert.equal(propsHits, before, '缓存命中不应再请求 /props');
mode = 'ok';

// 3) 失败三态：超时 / 非 JSON / 未启动，都要回退 heuristic
mode = 'slow';
const timedOut = await probeLlamaServer({ port, modelId: 'timeout-model', modelPath, baseCapabilities: base, timeoutMs: 300 });
assert.equal(timedOut.ok, false);
assert.equal(timedOut.reason, 'timeout');
assert.equal(timedOut.source, 'heuristic');
assert.equal(timedOut.capabilities.source, 'heuristic');
assert.equal(timedOut.capabilities.capabilitySource, 'heuristic');
assert.equal(timedOut.capabilities.probeReason, 'timeout');
const liveFallback = effectiveCapabilities(base, {
  ok: false,
  source: 'heuristic',
  reason: 'timeout',
  capabilities: timedOut.capabilities,
});
assert.equal(liveFallback.source, 'heuristic');
assert.equal(liveFallback.capabilitySource, 'heuristic');
assert.equal(liveFallback.supportsTools, false);

mode = 'bad';
const badJson = await probeLlamaServer({ port, modelId: 'bad-json-model', modelPath, baseCapabilities: base, timeoutMs: 2000 });
assert.equal(badJson.ok, false);
assert.equal(badJson.reason, 'non-json');
assert.equal(badJson.capabilities.source, 'heuristic');

mode = '500';
const serverError = await probeLlamaServer({ port, modelId: 'http-500-model', modelPath, baseCapabilities: base, timeoutMs: 2000 });
assert.equal(serverError.ok, false);
assert.equal(serverError.reason, 'non-json');
assert.equal(serverError.httpStatus, 500);
assert.equal(serverError.capabilities.source, 'heuristic');
mode = 'ok';

// 4) 未启动：端口没有监听
const probePortServer = http.createServer(() => {});
await new Promise((r) => probePortServer.listen(0, '127.0.0.1', r));
const closedPort = probePortServer.address().port;
await new Promise((r) => probePortServer.close(r));
const notStarted = await probeLlamaServer({ port: closedPort, modelId: 'not-started-model', modelPath, baseCapabilities: base, timeoutMs: 2000 });
assert.equal(notStarted.ok, false);
assert.equal(notStarted.reason, 'not-started');
assert.equal(notStarted.capabilities.source, 'heuristic');

// 5) in-flight 去重：同端口同模型并发只打一次 /props
mode = 'ok';
propsHits = 0;
const [a, b] = await Promise.all([
  probeLlamaServer({ port, modelId: 'dedupe-model', modelPath, baseCapabilities: base, timeoutMs: 2000 }),
  probeLlamaServer({ port, modelId: 'dedupe-model', modelPath, baseCapabilities: base, timeoutMs: 2000 }),
]);
assert.equal(a.ok, true);
assert.equal(b.ok, true);
assert.equal(propsHits, 1, '同模型并发探测应 in-flight 去重，只发一次 /props');

srv.close();
clearProbeCache();
fs.rmSync(home, { recursive: true, force: true });
console.log('PROBE SELFTEST PASS');
process.exit(0);
