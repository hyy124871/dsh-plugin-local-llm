// Stratum 接入验收：不依赖 UI，直接走插件的 startServer/stopServer/adoptServer。
// 使用真实的 Qwen3.5-0.8B Q4_K_M 和真实 stratum-server.exe，只在本机手工跑。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODEL = process.env.DSH_STRATUM_MODEL || 'D:\\llama-models\\qwen3.5-0.8b\\Q4_K_M\\Qwen3.5-0.8B-Q4_K_M.gguf';
const EXE = process.env.DSH_STRATUM_EXE || 'C:\\sb\\build\\bin\\stratum-server.exe';
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-stratum-'));
process.env.LOCAL_LLM_HOME = HOME;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

async function json(port, pathname, init) {
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, init);
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body };
}

try {
  assert(fs.existsSync(MODEL), '找不到测试模型: ' + MODEL);
  assert(fs.existsSync(EXE), '找不到 stratum-server.exe: ' + EXE);
  const { defaults, writeConfig } = await import(pathToFileURL(path.join(ROOT, 'src', 'settings.mjs')).href);
  const rt = await import(pathToFileURL(path.join(ROOT, 'src', 'runtime.mjs')).href);
  const cfg = defaults();
  cfg.runtime.engine = 'stratum';
  cfg.runtime.stratumPath = EXE;
  cfg.runtime.port = 18161;
  cfg.runtime.ctx = 2048;
  cfg.runtime.parallel = 1;
  cfg.runtime.specType = 'ngram-mod';
  cfg.runtime.parallelMode = 'manual';
  cfg.runtime.timeoutSec = 90;
  cfg.runtime.warmup = false;
  cfg.supply.profile = 'lean';
  writeConfig(cfg);
  const model = {
    path: MODEL,
    firstGguf: MODEL,
    modelId: 'qwen3.5-0.8b-q4km',
    name: 'Qwen3.5-0.8B Q4_K_M',
    contextLength: 32768,
    capabilities: { nativeContextLength: 32768 },
  };

  const first = await rt.startServer(cfg, model, { ctx: 2048, port: 18161, engine: 'stratum', timeoutSec: 90 });
  assert(first.status === 'running', 'Stratum 未进入 running: ' + first.status + ' ' + (first.error || ''));
  assert(first.engine === 'stratum', 'server.engine 不是 stratum: ' + first.engine);
  assert(Number(first.ctx) === 2048, 'server.ctx 不是 2048: ' + first.ctx);
  assert(Number(first.totalSlots) === 1, 'server.totalSlots 不是 1: ' + first.totalSlots);
  assert(first.supportsTools === false, 'Stratum 不应声称原生 tools');
  assert(Array.isArray(first.args) && first.args.includes('--spec'), 'server.args 缺少 --spec');
  assert(first.args.includes('stratum-server') === false, 'server.args 不应包含完整 exe 路径');
  console.log('FIRST OK pid=' + first.pid + ' port=' + first.port + ' ctx=' + first.ctx + ' slots=' + first.totalSlots);
  console.log('HEALTH ' + JSON.stringify((await json(first.port, '/health')).body));
  const props = await json(first.port, '/props');
  assert(props.status === 404 || props.status === 405, '/props 应不存在或不允许，实际 ' + props.status);

  const chat = await json(first.port, '/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'qwen3.5-0.8b-q4km',
      messages: [{ role: 'user', content: '只回复两个字：正常' }],
      max_tokens: 16,
      temperature: 0,
    }),
  });
  assert(chat.status === 200, 'chat HTTP ' + chat.status + ': ' + JSON.stringify(chat.body).slice(0, 300));
  const text = chat.body?.choices?.[0]?.message?.content || '';
  assert(text.trim().length > 0, 'chat 没有返回文本');
  console.log('CHAT OK ' + JSON.stringify(text.slice(0, 80)));

  const status = rt.serverStatus();
  assert(status.engine === 'stratum', 'serverStatus.engine 不是 stratum');
  assert(Number(status.ctx) === 2048, 'serverStatus.ctx 不是 2048: ' + status.ctx);
  assert(status.args.includes('--parallel') && status.args[status.args.indexOf('--parallel') + 1] === '1', 'args 缺少 --parallel 1');
  console.log('STATUS ' + JSON.stringify({ engine: status.engine, ctx: status.ctx, slots: status.totalSlots, pid: status.pid, supportsTools: status.supportsTools }));
  console.log('ARGS ' + status.args.join(' '));

  const saved = JSON.parse(fs.readFileSync(path.join(HOME, 'server.json'), 'utf8'));
  assert(saved.engine === 'stratum', 'server.json engine 不是 stratum');
  assert(Number(saved.ctx) === 2048, 'server.json ctx 不是 2048');
  assert(saved.args.includes('--spec'), 'server.json args 缺少 --spec');
  console.log('SAVED OK ' + JSON.stringify({ engine: saved.engine, ctx: saved.ctx, slots: saved.totalSlots }));

  const adoptedLive = await rt.adoptServer(cfg);
  assert(adoptedLive && adoptedLive.engine === 'stratum', '运行中 adoptServer 没接管成 Stratum');
  assert(Number(adoptedLive.ctx) === 2048, '接管后 ctx 不是 2048: ' + adoptedLive.ctx);
  assert(Number(adoptedLive.totalSlots) === 1, '接管后 slots 不是 1: ' + adoptedLive.totalSlots);
  console.log('ADOPT LIVE OK ' + JSON.stringify({ engine: adoptedLive.engine, ctx: adoptedLive.ctx, slots: adoptedLive.totalSlots, pid: adoptedLive.pid }));

  await rt.stopServer();
  assert(rt.serverStatus().status !== 'running', 'stopServer 后仍在 running');
  console.log('STOP OK');

  const adopted = await rt.adoptServer(cfg);
  // 停止后不应接管到旧实例；这里只验证 adoptServer 不会误判 Stratum 为 llama。
  assert(!adopted || adopted.engine === 'stratum', 'adoptServer 把 Stratum 误判为其他引擎');
  console.log('ADOPT EMPTY OK');
  console.log('STRATUM VERIFY PASS');
} catch (e) {
  console.error('STRATUM VERIFY FAIL: ' + (e && e.stack || e));
  try {
    for (const name of fs.readdirSync(path.join(HOME, 'logs')).filter((n) => n.endsWith('.log'))) {
      const text = fs.readFileSync(path.join(HOME, 'logs', name), 'utf8');
      if (text.trim()) console.error('--- ' + name + ' ---\n' + text.slice(-4000));
    }
  } catch { /* ignore */ }
  process.exitCode = 1;
} finally {
  try {
    const rt = await import(pathToFileURL(path.join(ROOT, 'src', 'runtime.mjs')).href);
    await rt.stopServer();
  } catch { /* ignore */ }
  await sleep(300);
  try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* ignore */ }
}
