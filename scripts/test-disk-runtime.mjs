// 磁盘流式引擎的运行时端到端测试：
// 用本机已下载的 0.8B 模型起 disktui，验证 buildDiskArgs 不再传 --ple、
// diskReady 要求模型真实加载、probeDiskinfer 不伪造 n_ctx、chat 能返回文本。
// 模型不存在时明确 SKIP，不伪造通过。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const modelPath = process.env.DSH_DISK_E2E_MODEL
  || 'D:\\llama-models\\qwen3.5-0.8b\\Q4_K_M\\Qwen3.5-0.8B-Q4_K_M.gguf';
if (!fs.existsSync(modelPath)) {
  console.log('DISK RUNTIME SKIP · 模型不存在：' + modelPath);
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-disk-e2e-'));
process.env.LOCAL_LLM_HOME = tmp; // 必须在 import settings 前设置，避免写用户 server.json
const { loadConfig } = await import('../src/settings.mjs');
const { startServer, stopServer, chat } = await import('../src/runtime.mjs');
const { detectDiskinfer } = await import('../src/diskinfer.mjs');

let checks = 0;
function ok(cond, label) {
  checks += 1;
  if (!cond) throw new Error('FAIL: ' + label);
}

const cfg = loadConfig();
// 默认包（--stratum-only）不带 diskinfer 运行时：明确 SKIP，不伪造通过。
const disk = detectDiskinfer(cfg, true);
if (!disk.installed || !disk.exe) {
  console.log('DISK RUNTIME SKIP · 当前包未内置 diskinfer 运行时');
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(0);
}
// 故意把全局引擎设成 llamacpp：Qwen4 这类 diskStream 模型应自动选 diskinfer，
// 不能因为用户上次用 llama.cpp 就把 23GB 模型塞进 mmap。
cfg.runtime.engine = 'llamacpp';
cfg.runtime.diskinferPath = disk.exe;
cfg.runtime.diskArenaMiB = 128;
cfg.runtime.diskMoe = false;
cfg.runtime.diskMaxCtx = 4096;
cfg.runtime.threads = 2;
cfg.runtime.ubatch = 128;
cfg.runtime.port = 18990;
cfg.runtime.timeoutSec = 60;
cfg.runtime.modelContexts = {};
const model = {
  path: modelPath,
  firstGguf: modelPath,
  name: 'Qwen3.5 0.8B',
  modelId: 'disk-e2e',
  familyId: 'qwen3.5-0.8b',
  quantId: 'Q4_K_M',
  contextLength: 262144,
  gb: 0.5,
  diskStream: true,
  engineHint: 'diskinfer',
};

let started = false;
try {
  const st = await startServer(cfg, model, { port: 18990, timeoutSec: 60 });
  started = true;
  ok(st.status === 'running', 'diskinfer 启动成功 | status=' + st.status + ' err=' + (st.error || ''));
  ok(st.engine === 'diskinfer', 'engine=diskinfer');
  ok(st.ctx === 4096, '上下文按 diskMaxCtx 落到 4096 | got=' + st.ctx);
  ok(st.capabilities?.supportsTools === false, '不宣称原生工具，走文本工具桥');
  const logText = fs.readFileSync(st.logFile, 'utf8');
  ok(logText.includes('--api-only'), '启动参数含 --api-only');
  ok(!logText.includes('--ple'), '启动参数不含 disktui 不支持的 --ple');
  ok(logText.includes('127.0.0.1'), '只绑定本机回环');

  const r = await chat(cfg, [{ role: 'user', content: '用一句话说明你是什么模型' }], { maxTokens: 24, timeoutMs: 120000 });
  ok(typeof r.text === 'string' && r.text.length > 0, 'chat 返回非空文本 | got=' + JSON.stringify(r.text).slice(0, 80));
  ok(Number(r.usage?.total_tokens) > 0, '返回 usage | got=' + JSON.stringify(r.usage));
  console.log(JSON.stringify({ checks, reply: r.text.slice(0, 60), usage: r.usage }));
} finally {
  if (started) {
    try { await stopServer(); } catch { /* ignore */ }
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
}
console.log('DISK RUNTIME TEST PASS');
