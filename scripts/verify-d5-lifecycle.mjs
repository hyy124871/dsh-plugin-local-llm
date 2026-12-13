// D5 手工验收：用 14.6MB 的 tiny-real.gguf 启动真实 llama-server，
// 改投机/上下文/并发三组参数后重启，核对 serverStatus 与 /props。
// 不加载大模型，不写用户真实 server.json；只用于本机手工验证，不属于 CI。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXE = path.join(ROOT, 'assets', 'runtime', 'win-cpu', 'llama-server.exe');
const MODEL = process.env.DSH_TINY_GGUF || 'D:\\llama-models\\_probe\\tiny-real.gguf';
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-d5-lifecycle-'));
process.env.LOCAL_LLM_HOME = HOME;
console.log('HOME ' + HOME);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function getJson(port, pathname, apiKey = '') {
  return new Promise((resolve, reject) => {
    const headers = apiKey ? { authorization: 'Bearer ' + apiKey } : {};
    const req = http.get({ host: '127.0.0.1', port, path: pathname, timeout: 5000, headers }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error(pathname + ' 非 JSON: ' + raw.slice(0, 200))); }
      });
    });
    req.on('timeout', () => req.destroy(new Error(pathname + ' 超时')));
    req.on('error', reject);
  });
}
function assert(cond, message) { if (!cond) throw new Error(message); }
function checkArgs(args, label) {
  const has = (flag, value) => {
    const i = args.indexOf(flag);
    return i >= 0 && (value == null || String(args[i + 1]) === String(value));
  };
  assert(has('--spec-type', 'ngram-mod'), label + ' 缺少 --spec-type ngram-mod');
  assert(has('--ctx-checkpoints', '8'), label + ' 缺少 --ctx-checkpoints 8');
  assert(has('--parallel', '2'), label + ' 缺少 --parallel 2');
  assert(has('--fit', 'on'), label + ' 缺少 --fit on');
  assert(has('--fit-ctx', '1024'), label + ' 缺少 --fit-ctx 1024');
}

try {
  assert(fs.existsSync(EXE), '找不到 llama-server.exe: ' + EXE);
  assert(fs.existsSync(MODEL), '找不到探针 GGUF: ' + MODEL);
  const { defaults, writeConfig } = await import(pathToFileURL(path.join(ROOT, 'src', 'settings.mjs')).href);
  const rt = await import(pathToFileURL(path.join(ROOT, 'src', 'runtime.mjs')).href);
  const cfg = defaults();
  cfg.apiKey = 'sk-d5-test-secret';
  cfg.runtime.path = EXE;
  cfg.runtime.version = 'b12606';
  cfg.runtime.port = 18131;
  cfg.runtime.threads = 2;
  cfg.runtime.threadsBatch = 2;
  cfg.runtime.ctx = 256;
  cfg.runtime.kvCache = 'f16';
  cfg.runtime.modelSettings = { 'tiny-d5-lifecycle': { kvCache: 'f16' } };
  cfg.runtime.warmup = false;
  cfg.runtime.extraArgs = '';
  cfg.runtime.specType = 'off';
  cfg.runtime.fit = 'off';
  cfg.runtime.fitCtx = 256;
  cfg.runtime.parallelMode = 'manual';
  cfg.runtime.parallel = 1;
  cfg.runtime.ctxCheckpointsMode = 'manual';
  cfg.runtime.ctxCheckpoints = 0;
  cfg.lab.kvDisk = false;
  cfg.supply.profile = 'lean';
  writeConfig(cfg); // waitReady 会从磁盘重读 apiKey，必须和本次启动一致
  const model = {
    path: MODEL,
    firstGguf: MODEL,
    modelId: 'tiny-d5-lifecycle',
    name: 'tiny-d5-lifecycle',
    gb: fs.statSync(MODEL).size / 1024 ** 3,
  };

  const first = await rt.startServer(cfg, model, { ctx: 256, port: 18131, engine: 'llamacpp', warmup: false, timeoutSec: 30 });
  const firstProps = await getJson(first.port, '/props', cfg.apiKey);
  assert(first.status === 'running', '第一次启动未 running: ' + first.status + ' ' + (first.error || ''));
  assert(Number(firstProps.total_slots) === 1, '/props 首启槽位不是 1: ' + firstProps.total_slots);
  console.log('FIRST OK port=' + first.port + ' slots=' + firstProps.total_slots + ' n_ctx=' + firstProps.default_generation_settings.n_ctx);

  cfg.runtime.specType = 'ngram-mod';
  cfg.runtime.ngramMin = 48;
  cfg.runtime.ngramMax = 64;
  cfg.runtime.ngramMatch = 24;
  cfg.runtime.fit = 'on';
  cfg.runtime.fitCtx = 1024;
  cfg.runtime.ctxCheckpointsMode = 'manual';
  cfg.runtime.ctxCheckpoints = 8;
  cfg.runtime.parallelMode = 'manual';
  cfg.runtime.parallel = 2;
  writeConfig(cfg);

  const second = await rt.restartServer(cfg, model, { ctx: 256, port: 18131, engine: 'llamacpp', warmup: false, timeoutSec: 30 });
  const secondProps = await getJson(second.port, '/props', cfg.apiKey);
  const status = rt.serverStatus();
  checkArgs(status.args, 'serverStatus.args');
  assert(Number(status.totalSlots) === Number(secondProps.total_slots), '面板槽位 ' + status.totalSlots + ' 与 /props ' + secondProps.total_slots + ' 不一致');
  assert(Number(status.ctx) === Number(secondProps.default_generation_settings.n_ctx), '面板 ctx ' + status.ctx + ' 与 /props ' + secondProps.default_generation_settings.n_ctx + ' 不一致');
  const keyAt = status.args.indexOf('--api-key');
  assert(keyAt >= 0 && status.args[keyAt + 1] === '***', 'serverStatus.args 未遮蔽 api-key');
  assert(!status.args.includes(cfg.apiKey), 'serverStatus.args 泄露 api-key 明文');

  const saved = JSON.parse(fs.readFileSync(path.join(HOME, 'server.json'), 'utf8'));
  checkArgs(saved.args, 'server.json.args');
  const savedKeyAt = saved.args.indexOf('--api-key');
  assert(savedKeyAt >= 0 && saved.args[savedKeyAt + 1] === '***', 'server.json.args 未遮蔽 api-key');
  assert(!saved.args.includes(cfg.apiKey), 'server.json.args 泄露 api-key 明文');
  assert(Number(saved.totalSlots) === Number(secondProps.total_slots), 'server.json totalSlots 与 /props 不一致');

  console.log('SECOND OK port=' + second.port + ' slots=' + secondProps.total_slots + ' n_ctx=' + secondProps.default_generation_settings.n_ctx);
  console.log('ARGS ' + status.args.join(' '));
  console.log('D5 LIFECYCLE PASS');
} catch (e) {
  console.error('D5 LIFECYCLE FAIL: ' + (e && e.message));
  try {
    const logs = fs.readdirSync(path.join(HOME, 'logs')).filter((n) => /^server-.*\.log$/.test(n));
    for (const name of logs) {
      console.error('--- ' + name + ' ---');
      console.error(fs.readFileSync(path.join(HOME, 'logs', name), 'utf8').slice(-5000));
    }
  } catch { /* ignore */ }
  throw e;
} finally {
  try {
    const rt = await import(pathToFileURL(path.join(ROOT, 'src', 'runtime.mjs')).href);
    await rt.stopServer();
  } catch { /* ignore */ }
  await sleep(300);
  try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* ignore */ }
}
