// 宿主契约自测：mock ctx + 真 HTTP 路由 + 工具注册。
// 用 LOCAL_LLM_HOME 指到 temp 目录，绝不碰用户真实配置。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-local-llm-test-'));
process.env.LOCAL_LLM_HOME = home;
process.env.DSH_LOCAL_LLM_TEST = '1';

const tools = [];
globalThis.harness = {
  defineTool(options) {
    tools.push(options);
    return options;
  },
};

const { apply } = await import('../src/index.mjs');
let route = null;
const effects = [];
const ctx = {
  tools: {
    register(t) {
      return () => {};
    },
  },
  effect(fn, label) {
    const d = fn();
    effects.push({ label, d });
  },
  inject(names, cb) {
    if (names.includes('webServer')) cb({ webServer: { register(opts) { route = opts; return () => {}; } } });
  },
};

apply(ctx);
await new Promise((r) => setTimeout(r, 300));
if (!tools.length) throw new Error('工具没有注册');
if (!tools.some((t) => t && t.name === 'local_llm_lab')) throw new Error('实验室工具没有注册');
if (!route) throw new Error('HTTP 路由没有注册');
console.log('tool:', tools[0].name, '| params:', Object.keys(tools[0].parameters).join(','));

const srv = http.createServer((req, res) => route.handler(req, res));
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + srv.address().port;
const get = async () => {
  const r = await fetch(base + '/api/local-llm/config');
  const rid = r.headers.get('x-request-id');
  if (!rid || !/^[a-z0-9]{8}$/i.test(rid)) throw new Error('缺少稳定的 X-Request-Id: ' + rid);
  const j = await r.json();
  if (!r.ok || j.ok === false) throw new Error('GET failed: ' + JSON.stringify(j).slice(0, 200));
  return j;
};
const post = async (body) => {
  const r = await fetch(base + '/api/local-llm/config', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok || j.ok === false) throw new Error('POST failed: ' + JSON.stringify(j).slice(0, 300));
  return j;
};

const s = await get();
// B1-001：启动诊断文件与 snapshot 都要有可读的分阶段耗时。
let boot = s.boot;
for (let i = 0; i < 20 && !boot; i++) {
  await new Promise((r) => setTimeout(r, 100));
  boot = (await get()).boot;
}
if (!boot || !boot.stages || typeof boot.totalMs !== 'number') {
  throw new Error('snapshot 缺少 boot 启动耗时: ' + JSON.stringify(boot || null).slice(0, 200));
}
if (typeof boot.stages.configRead !== 'number' || typeof boot.stages.gatewayStart !== 'number') {
  throw new Error('boot.stages 缺少关键阶段: ' + JSON.stringify(boot.stages));
}
console.log('boot:', boot.totalMs + 'ms', Object.keys(boot.stages).join(','));
// D5：面板「上下文预算」依赖 snapshot.budget；未运行时应是 0 上限 + 明确说明，而不是假数字。
if (!s.budget || typeof s.budget.total !== 'number' || typeof s.budget.advice !== 'string' || typeof s.budget.label !== 'string') {
  throw new Error('snapshot 缺少 budget 视图: ' + JSON.stringify(s.budget || null).slice(0, 200));
}
if (s.budget.total !== 0 || s.budget.level !== 'unknown') {
  throw new Error('未启动模型时预算不应伪造上限: ' + JSON.stringify(s.budget).slice(0, 200));
}
console.log('budget:', s.budget.total, s.budget.level, '|', s.budget.label);
console.log('GET ok | hw:', s.hardware.cpu.cores + 'C/' + s.hardware.cpu.threads + 'T', s.hardware.ramGB + 'GB', s.hardware.primaryGpu?.name, s.hardware.vramGB + 'GB');
console.log('recommended:', s.recommended && s.recommended.name, s.recommended && s.recommended.label, '| families:', s.families.length);

const st = await post({ action: 'state' });
console.log('POST state ok | server:', st.server.status);
await post({ patch: { modelsDir: path.join(home, 'models') } });
console.log('modelsDir -> temp');

const toolResult = await tools[0].execute({ action: 'recommend' });
console.log('tool recommend |', toolResult.summary);

const patched = await post({ patch: { source: 'hf' } });
console.log('patch source ->', patched.config.source);
await post({ patch: { source: 'hf-mirror' } });

const custom = await post({ action: 'addCustom', name: 'Test Tiny', repo: 'unsloth/Qwen3.8-27B-GGUF', quant: 'UD-IQ1_S', match: 'UD-IQ1_S', gb: 5.8 });
console.log('custom added ->', custom.families.length, 'families');
const cleaned = await post({ action: 'removeCustom', id: custom.families[custom.families.length - 1].id });
console.log('custom removed ->', cleaned.families.length, 'families');

// 导入：本地假文件走完整 importer 流程，不联网、不等待大文件下载
const modelsDir = path.join(home, 'models');
fs.mkdirSync(modelsDir, { recursive: true });
const tiny = path.join(modelsDir, 'tiny-probe.gguf');
fs.writeFileSync(tiny, Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(1020)]));
const imported = await post({ action: 'import', path: tiny });
console.log('imported:', imported.count, imported.added && imported.added[0] && imported.added[0].id);
const importedId = imported.added[0].id;
const afterImport = await get();
const impRec = (afterImport.config.importedModels || []).find((m) => m.id === importedId || m.modelId === importedId);
console.log('scan imported:', Boolean(impRec), impRec && impRec.gb + 'GB');
await post({ action: 'removeImported', id: importedId, deleteFiles: false });
console.log('imported removed');

srv.close();
// 插件 boot() 会启动内置网关和 API 服务；测试结束后必须显式停掉，
// 否则进程会一直挂在 18082，后续 smoke-api 永远等不到端口。
try {
  const api = await import('../src/api-service.mjs');
  api.stopApiService();
  const gw = await import('../src/gateway.mjs');
  if (typeof gw.stopGateway === 'function') await gw.stopGateway();
} catch { /* 测试清理失败不掩盖真实断言 */ }
fs.rmSync(home, { recursive: true, force: true });
console.log('SELFTEST PASS');
process.exit(0);
