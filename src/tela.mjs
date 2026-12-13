// Tela / MiniMax-H3 本地视频运行时适配层。
//
// Tela 是独立的 Python 标准库 HTTP 服务，底层调 tela.exe（C++/CUDA）。插件不复制
// 它 500MB+ 的引擎和模型，只负责：找目录、拉起服务、读健康状态、提交任务、把产物
// 下载到插件自己的媒体输出目录。视频生成仍受 Tela 的 GPU 架构闸门约束（sm_80+）。

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { DATA_DIR, ensureDir, logDir } from './settings.mjs';

export const TELA_DEFAULT_PORT = 8770;
let telaProc = null;
let telaOwned = false;
let telaPort = 0;
let lastTelaError = '';

function asDir(p) {
  try { return p && fs.statSync(p).isDirectory() ? path.resolve(p) : ''; } catch { return ''; }
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

export function detectTela(cfg = {}) {
  const configured = String(cfg.media?.tela?.path || process.env.DSH_TELA_PATH || '').trim();
  const candidates = [
    configured,
    path.join(DATA_DIR, 'runtime', 'tela'),
    'D:\\tela-runtime',
  ].filter(Boolean);
  let dir = '';
  for (const cand of candidates) {
    const d = asDir(cand);
    if (d && isFile(path.join(d, 'app', 'server.py')) && isFile(path.join(d, 'engine', 'tela.exe'))) {
      dir = d;
      break;
    }
  }
  const python = String(cfg.media?.tela?.pythonPath || process.env.DSH_TELA_PYTHON || 'python').trim() || 'python';
  return {
    installed: Boolean(dir),
    engine: 'tela',
    dir,
    serverPy: dir ? path.join(dir, 'app', 'server.py') : '',
    engineExe: dir ? path.join(dir, 'engine', 'tela.exe') : '',
    modelsDir: dir ? path.join(dir, 'models') : '',
    outputsDir: dir ? path.join(dir, 'outputs') : '',
    python,
    port: Number(cfg.media?.tela?.port) || TELA_DEFAULT_PORT,
    version: dir ? 'tela 0.5.18' : '',
  };
}

export function telaBaseURL(cfg = {}) {
  const info = detectTela(cfg);
  const port = telaPort || info.port;
  return `http://127.0.0.1:${port}`;
}

async function fetchJson(cfg, pathname, init = {}, timeoutMs = 2500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(telaBaseURL(cfg) + pathname, { ...init, signal: ctrl.signal });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch { body = text; }
    return { ok: res.ok, status: res.status, body };
  } catch (e) {
    return { ok: false, status: 0, body: null, error: e?.message || String(e) };
  } finally {
    clearTimeout(timer);
  }
}

export async function telaHealth(cfg = {}, timeoutMs = 1800) {
  return fetchJson(cfg, '/api/health', {}, timeoutMs);
}

export async function telaStatus(cfg = {}) {
  const info = detectTela(cfg);
  const health = info.installed ? await telaHealth(cfg) : { ok: false, status: 0 };
  const h = health.ok && health.body && typeof health.body === 'object' ? health.body : null;
  const gpu = h?.gpu || null;
  let blocked = '';
  if (h && gpu && gpu.supported === false) {
    blocked = `当前显卡 ${gpu.name || ''}（${gpu.arch || '未知架构'}）不满足 Tela 的 sm_80+ 要求，真实视频生成会被引擎拒绝。`;
  } else if (info.installed && !h) {
    blocked = `Tela 服务未运行；端口 ${info.port} 上还没有 /api/health。`;
  } else if (!info.installed) {
    blocked = '没有找到 Tela 运行时目录（需要 app/server.py 与 engine/tela.exe）。';
  }
  return {
    installed: info.installed,
    path: info.dir,
    serverPy: info.serverPy,
    engineExe: info.engineExe,
    port: telaPort || info.port,
    running: Boolean(h?.ok),
    health: h,
    engineVersion: h?.engineVersion || info.version,
    engineAvailable: Boolean(h?.engineAvailable),
    gpu,
    gpuSupported: gpu?.supported !== false && Boolean(gpu),
    suggestedPreset: h?.suggestedPreset || '',
    models: Array.isArray(h?.models) ? h.models : [],
    jobs: Number(h?.jobs) || 0,
    blocked,
    owned: telaOwned,
    lastError: lastTelaError,
  };
}

/** 拉起 Tela 服务。已经健康时直接复用，不会重复起进程。 */
export async function ensureTela(cfg = {}, { timeoutMs = 30000 } = {}) {
  const info = detectTela(cfg);
  if (!info.installed) throw new Error('没有找到 Tela 运行时：请在媒体页填写 D:\\tela-runtime 或设置 DSH_TELA_PATH');
  const existing = await telaHealth(cfg);
  if (existing.ok && existing.body?.ok) {
    telaPort = Number(existing.body.port) || info.port;
    return { started: false, health: existing.body, port: telaPort };
  }
  ensureDir(logDir());
  const logFile = path.join(logDir(), `tela-${Date.now()}.log`);
  const out = fs.createWriteStream(logFile, { flags: 'a' });
  out.write(`# ${new Date().toISOString()} ${info.python} app/server.py cwd=${info.dir}\n`);
  const env = {
    ...process.env,
    TELA_NO_BROWSER: '1',
    TELA_RUNTIME_PORT: String(info.port),
    TELA_RUNTIME_QUIET: '1',
  };
  let child;
  try {
    child = spawn(info.python, ['app/server.py'], {
      cwd: info.dir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });
  } catch (e) {
    throw new Error('Tela 启动失败：' + e.message);
  }
  telaProc = child;
  telaOwned = true;
  telaPort = info.port;
  const wire = (stream) => {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => out.write(chunk));
  };
  wire(child.stdout);
  wire(child.stderr);
  child.on('exit', (code, signal) => {
    out.write(`# exit code=${code} signal=${signal || ''}\n`);
    if (telaProc === child) {
      telaProc = null;
      telaOwned = false;
    }
  });
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const h = await telaHealth(cfg, 1500);
    last = h;
    if (h.ok && h.body?.ok) {
      telaPort = Number(h.body.port) || info.port;
      return { started: true, health: h.body, port: telaPort, logFile };
    }
    if (!telaProc) break;
    await new Promise((r) => setTimeout(r, 400));
  }
  const tail = (() => { try { return fs.readFileSync(logFile, 'utf8').slice(-1500); } catch { return ''; } })();
  lastTelaError = `Tela 在 ${Math.round(timeoutMs / 1000)} 秒内没有就绪${tail ? '：' + tail : ''}`;
  try { child.kill(); } catch { /* ignore */ }
  throw new Error(lastTelaError);
}

export async function stopTela(cfg = {}) {
  if (!telaProc) return { ok: true, stopped: false };
  const port = telaPort || detectTela(cfg).port;
  try { await fetchJson(cfg, '/api/shutdown', { method: 'POST' }, 1500); } catch { /* ignore */ }
  await new Promise((r) => setTimeout(r, 300));
  try { telaProc.kill(); } catch { /* ignore */ }
  telaProc = null;
  telaOwned = false;
  return { ok: true, stopped: true, port };
}

function pickExt(outputName, mode) {
  const ext = path.extname(String(outputName || '')).toLowerCase();
  if (ext === '.mp4' || ext === '.webm' || ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp') return ext;
  return mode === 'image' ? '.png' : '.mp4';
}

function safeName(name) {
  return String(name || '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
}

/**
 * 提交一个 Tela 任务并等待完成，把产物下载到插件媒体输出目录。
 * 返回结构对齐 media-engine 的本地生成结果。
 */
export async function generateTelaMedia(cfg, body = {}, outputDir, { onProgress } = {}) {
  const status = await telaStatus(cfg);
  if (!status.installed) throw new Error(status.blocked || 'Tela 未安装');
  if (status.gpu && status.gpu.supported === false) throw new Error(status.blocked);
  if (!status.running) await ensureTela(cfg);
  const health = (await telaHealth(cfg)).body || {};
  if (health.gpu?.supported === false) {
    throw new Error(`当前显卡 ${health.gpu.name || ''}（${health.gpu.arch || '未知架构'}）不满足 Tela 的 sm_80+ 要求，已拒绝生成。`);
  }
  const t0 = Date.now();
  const mode = body.mode === 'video' ? 'video' : 'image';
  const preset = String(body.preset || cfg.media?.tela?.preset || 'auto');
  const selectedPreset = preset === 'auto' ? (health.suggestedPreset || '3gb') : preset;
  const width = Math.max(64, Math.min(2048, Math.round(Number(body.width) || (mode === 'video' ? 640 : 512))));
  const height = Math.max(64, Math.min(2048, Math.round(Number(body.height) || (mode === 'video' ? 384 : 512))));
  const frames = Math.max(1, Math.min(1024, Math.round(Number(body.frames) || (mode === 'video' ? 49 : 1))));
  const payload = {
    mode,
    prompt: String(body.prompt || '').slice(0, 4000),
    negative_prompt: String(body.negative || body.negativePrompt || '').slice(0, 2000),
    width,
    height,
    frames,
    seed: Number.isFinite(Number(body.seed)) ? Number(body.seed) : -1,
    steps: Math.max(1, Math.min(150, Math.round(Number(body.steps) || (mode === 'video' ? 8 : 20)))),
    cfg: Math.max(0, Math.min(30, Number(body.cfg) || 7)),
    preset: selectedPreset,
  };
  if (body.checkpoint || cfg.media?.tela?.checkpoint) payload.checkpoint = String(body.checkpoint || cfg.media.tela.checkpoint);
  const submit = await fetchJson(cfg, '/api/jobs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }, 10000);
  if (!submit.ok || !submit.body?.ok) {
    throw new Error('Tela 提交任务失败：' + (submit.body?.error || `HTTP ${submit.status}`));
  }
  let job = submit.body.job;
  const jobId = String(job?.id || '');
  if (!jobId) throw new Error('Tela 没有返回任务 id');
  const pollMs = Math.max(400, Number(cfg.media?.tela?.pollMs) || 1200);
  const maxWaitMs = Math.max(30000, Number(cfg.media?.tela?.timeoutMs) || 30 * 60 * 1000);
  const deadline = Date.now() + maxWaitMs;
  let lastPercent = -1;
  while (Date.now() < deadline) {
    const cur = await fetchJson(cfg, `/api/jobs/${encodeURIComponent(jobId)}`, {}, 5000);
    if (!cur.ok || !cur.body) throw new Error(`Tela 查询任务失败：HTTP ${cur.status}`);
    job = cur.body;
    const pct = Number(job.progress) || 0;
    if (pct !== lastPercent) {
      lastPercent = pct;
      onProgress?.({ percent: pct, stage: String(job.stage || ''), status: String(job.status || '') });
    }
    if (job.status === 'completed') break;
    if (job.status === 'failed' || job.status === 'cancelled') {
      throw new Error(`Tela 任务${job.status === 'cancelled' ? '已取消' : '失败'}：${job.error || job.stage || ''}`);
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  if (job?.status !== 'completed') throw new Error('Tela 任务超时（' + Math.round(maxWaitMs / 1000) + ' 秒）');
  const outputPath = String(job.outputPath || '');
  const outputUrl = String(job.outputUrl || '');
  if (!outputPath && !outputUrl) throw new Error('Tela 任务完成但没有返回产物');
  ensureDir(outputDir);
  const ext = pickExt(job.outputName || outputPath, mode);
  const name = `tela-${Date.now()}-${safeName(job.outputName || 'output') || 'output'}${path.extname(job.outputName || '') ? '' : ext}`;
  const target = path.join(outputDir, name);
  if (outputPath && isFile(outputPath)) {
    fs.copyFileSync(outputPath, target);
  } else if (outputUrl) {
    const url = outputUrl.startsWith('http') ? outputUrl : telaBaseURL(cfg) + outputUrl;
    const res = await fetch(url);
    if (!res.ok || !res.body) throw new Error('下载 Tela 产物失败：HTTP ' + res.status);
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(target));
  } else {
    throw new Error('Tela 产物路径不存在：' + outputPath);
  }
  const st = fs.statSync(target);
  return {
    name,
    kind: mode,
    backend: 'tela',
    remote: false,
    familyId: mode === 'video' ? 'tela-video' : 'tela-image',
    modelName: `Tela ${health.engineVersion || 'MiniMax-H3'}`,
    seed: job.request?.seed ?? payload.seed,
    width: Number(job.request?.width) || width,
    height: Number(job.request?.height) || height,
    frames: mode === 'video' ? (Number(job.request?.frames) || frames) : 0,
    fps: Number(body.fps) || (mode === 'video' ? 8 : 0),
    seconds: mode === 'video' ? Math.round(((Number(job.request?.frames) || frames) / (Number(body.fps) || 8)) * 10) / 10 : 0,
    steps: Number(job.request?.steps) || payload.steps,
    elapsedMs: Date.now() - t0,
    bytes: st.size,
    jobId,
    outputPath: target,
  };
}

export function telaRuntimeState() {
  return { owned: telaOwned, port: telaPort, running: Boolean(telaProc), lastError: lastTelaError };
}
