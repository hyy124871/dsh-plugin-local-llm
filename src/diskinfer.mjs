// diskinfer 磁盘流式引擎适配层。
//
// diskinfer 是 llama.cpp 的一个 fork：权重留在硬盘上，计算图执行到某个节点时
// 才把需要的张量读进固定大小的 arena，算完即卸载。它不使用系统虚拟内存 / mmap
// 的“按页换入”，所以 16GB 机器也能跑 23GB+ 的 Qwen4-35B-A3B。
//
// 本模块只做三件事：找 disktui.exe、把插件的运行参数翻译成 disktui 参数、
// 调用它自己的 /health 与 /v1/models 做探测。HTTP 代理仍由 gateway 负责。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from './settings.mjs';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DISKINFER_VERSION = '1.1.0';
export const DISKINFER_UPSTREAM = 'llama.cpp 16f090f';
export const DISKINFER_DEFAULT_ARENA_MB = 2048;
export const DISKINFER_MIN_ARENA_MB = 64;
export const DISKINFER_MAX_ARENA_MB = 16384;
export const DISKINFER_DEFAULT_CTX = 65536;

const ENGINE_ALIASES = new Map([
  ['llamacpp', 'llamacpp'],
  ['llama.cpp', 'llamacpp'],
  ['llama', 'llamacpp'],
  ['diskinfer', 'diskinfer'],
  ['disk-infer', 'diskinfer'],
  ['disk', 'diskinfer'],
  ['disktui', 'diskinfer'],
  ['stratum', 'stratum'],
  ['stratum-gguf', 'stratum'],
  ['strat', 'stratum'],
]);

export function normalizeEngine(value) {
  const key = String(value || '').trim().toLowerCase();
  if (ENGINE_ALIASES.has(key)) return ENGINE_ALIASES.get(key);
  if (key.startsWith('disk')) return 'diskinfer';
  if (key.startsWith('stratum') || key === 'strat') return 'stratum';
  return 'llamacpp';
}

export function isDiskinferExe(p) {
  const name = path.basename(String(p || '')).toLowerCase();
  return name === 'disktui.exe' || name === 'disktui' || name === 'diskinfer.exe';
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function findExeIn(dir, depth = 4) {
  if (!dir) return '';
  try {
    if (!fs.existsSync(dir)) return '';
    if (fs.statSync(dir).isFile()) return isDiskinferExe(dir) ? path.resolve(dir) : '';
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isFile() && isDiskinferExe(full)) return path.resolve(full);
    }
    if (depth <= 1) return '';
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const hit = findExeIn(path.join(dir, ent.name), depth - 1);
      if (hit) return hit;
    }
  } catch { /* ignore */ }
  return '';
}

function bundledDir() {
  return path.join(
    PLUGIN_ROOT,
    'assets',
    'runtime',
    'diskinfer',
    process.platform === 'win32' ? 'win-x64' : process.platform === 'darwin' ? 'macos' : 'linux',
  );
}

function desktopCandidates() {
  const home = process.env.USERPROFILE || os.homedir();
  return [
    path.join(home, 'Desktop', 'diskinfer-desktop', 'diskinfer-desktop-main', 'windows', 'studio', 'engine'),
    path.join(home, 'Desktop', 'diskinfer-desktop', 'windows', 'studio', 'engine'),
    path.join(home, 'Desktop', 'diskinfer-desktop'),
  ];
}

let detectCache = { at: 0, key: '', info: null };

/**
 * 找 disktui：显式路径 > 环境变量 > 插件内置 > 数据目录 > 桌面源码树。
 * 返回的 exe 一定存在；找不到时 installed=false，不抛异常。
 */
export function detectDiskinfer(cfg = {}, force = false) {
  const explicit = String(cfg.runtime?.diskinferPath || '').trim();
  const cacheKey = explicit + '|' + (process.env.DSH_DISKINFER_PATH || '');
  if (!force && detectCache.info && Date.now() - detectCache.at < 5 * 60 * 1000 && detectCache.key === cacheKey) {
    return detectCache.info;
  }
  const candidates = [
    explicit,
    String(process.env.DSH_DISKINFER_PATH || '').trim(),
    bundledDir(),
    path.join(DATA_DIR, 'runtime', 'diskinfer'),
    ...desktopCandidates(),
  ];
  let exe = '';
  for (const cand of candidates) {
    if (!cand) continue;
    if (isFile(cand) && isDiskinferExe(cand)) { exe = path.resolve(cand); break; }
    const hit = findExeIn(cand, 4);
    if (hit) { exe = hit; break; }
  }
  const info = exe
    ? {
        installed: true,
        engine: 'diskinfer',
        exe,
        dir: path.dirname(exe),
        version: DISKINFER_VERSION,
        build: 'diskinfer-' + DISKINFER_VERSION,
        upstream: DISKINFER_UPSTREAM,
        source: explicit && path.resolve(explicit) === exe ? 'configured'
          : exe.startsWith(bundledDir()) ? 'bundled'
            : exe.includes(`${path.sep}.dsh${path.sep}`) ? 'data'
              : 'desktop',
      }
    : { installed: false, engine: 'diskinfer', exe: null, dir: null, version: '', build: '', upstream: DISKINFER_UPSTREAM, source: '' };
  detectCache = { at: Date.now(), key: cacheKey, info };
  return info;
}

export function resetDiskinferCache() {
  detectCache = { at: 0, key: '', info: null };
}

function modelSizeGB(model = {}) {
  const gb = Number(model.gb) || 0;
  if (gb > 0) return gb;
  try {
    const bytes = fs.statSync(model.path).size;
    return Math.round((bytes / 1024 ** 3) * 10) / 10;
  } catch {
    return 0;
  }
}

/**
 * arena 是 diskinfer 一次最多驻留的张量/专家块内存。它必须大过“单个张量”或
 * “单层被选中的专家块”，但没必要等于整个模型。
 * 自动值按模型体积的 10% 估，512MB 起步；上限同时受物理内存 40% 约束。
 */
export function diskArenaMiB(cfg = {}, model = {}, hw = {}) {
  const explicit = Number(cfg.runtime?.diskArenaMiB) || 0;
  if (explicit > 0) {
    return Math.round(Math.min(DISKINFER_MAX_ARENA_MB, Math.max(DISKINFER_MIN_ARENA_MB, explicit)));
  }
  const gb = modelSizeGB(model);
  const ramGB = Number(hw.ramGB) || Math.round(os.totalmem() / 1024 ** 3);
  const auto = gb > 0 ? Math.max(512, gb * 0.10 * 1024) : DISKINFER_DEFAULT_ARENA_MB;
  const cap = Math.max(512, Math.min(DISKINFER_MAX_ARENA_MB, ramGB * 0.40 * 1024));
  const mb = Math.min(cap, Math.max(DISKINFER_MIN_ARENA_MB, auto));
  return Math.round(mb / 128) * 128;
}

export function diskContextCap(cfg = {}, model = {}) {
  const configured = Number(cfg.runtime?.diskMaxCtx) || DISKINFER_DEFAULT_CTX;
  const native = Number(model.contextLength || model.nativeContextLength) || 0;
  const cap = Math.max(2048, Math.min(1048576, configured));
  return native > 0 ? Math.min(cap, native) : cap;
}

const PLE_RE = /(engram|per[-_]layer|perlayer|\bple\b|n[-_]?gram|-0000[2-9]-of-)/i;
const AUX_RE = /(mmproj|imatrix|mtp|dspark|projector)/i;

/** 找出 Qwen4 的第二个 GGUF（engram / PLE 表），启动时用 --ple 传入。 */
export function findPleShards(model = {}) {
  const main = String(model.path || '');
  const dir = path.dirname(main);
  const out = [];
  try {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile() || !/\.gguf$/i.test(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (path.resolve(full) === path.resolve(main)) continue;
      if (AUX_RE.test(ent.name)) continue;
      if (PLE_RE.test(ent.name)) out.push(full);
    }
  } catch { /* directory may not exist in tests */ }
  // 已知 Qwen4 模型目录里除主文件外只有一个非 mmproj/MTP 的 GGUF，它就是 PLE。
  const isQwen4 = /qwen4/i.test(String(model.familyId || model.familyName || model.modelId || ''));
  if (isQwen4 && out.length === 0) {
    try {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!ent.isFile() || !/\.gguf$/i.test(ent.name)) continue;
        const full = path.join(dir, ent.name);
        if (path.resolve(full) === path.resolve(main) || AUX_RE.test(ent.name)) continue;
        out.push(full);
      }
    } catch { /* ignore */ }
  }
  return out.sort((a, b) => {
    try { return fs.statSync(b).size - fs.statSync(a).size; } catch { return a.localeCompare(b); }
  });
}

/**
 * 把插件参数翻译成 disktui 参数。只翻译 diskinfer 真正支持的项：
 * -c 上下文、-t 线程、-ub 微批、--arena 内存竞技场、--moe 专家快路径。
 *
 * Qwen4 的第二个 GGUF 是 llama.cpp 的 split 分片（`-00001-of-00002` /
 * `-00002-of-00002`），只要 -m 传第一个分片，loader 会自动按 split 编号找到
 * 第二个；disktui 没有 --ple/--shard 参数，不能硬塞。
 */
export function buildDiskArgs({
  modelPath,
  port,
  ctx,
  threads,
  ubatch,
  arenaMiB,
  moe = true,
  host = '127.0.0.1',
} = {}) {
  if (!modelPath) throw new Error('diskinfer 启动缺少模型路径');
  const args = [
    '--api-only',
    '--host', String(host || '127.0.0.1'),
    '--port', String(port),
    '-m', String(modelPath),
    '-c', String(ctx),
    '-t', String(threads),
    '-ub', String(ubatch || 512),
    '--arena', String(arenaMiB),
  ];
  if (moe) args.push('--moe');
  return args;
}

export function describeDiskArgs({
  modelPath,
  port,
  ctx,
  threads,
  ubatch,
  arenaMiB,
  moe = true,
  shards = [],
} = {}) {
  const sizeGB = modelSizeGB({ path: modelPath });
  return {
    engine: 'diskinfer',
    engineLabel: `diskinfer ${DISKINFER_VERSION}`,
    modelPath,
    port,
    ctx,
    threads,
    ubatch,
    arenaMiB,
    moe: Boolean(moe),
    shards: Array.isArray(shards) ? shards.slice() : [],
    modelGB: sizeGB,
    diskStream: true,
    note: `权重留在硬盘，按计算图节点读入 ${arenaMiB}MB arena；每 token 约读一遍用到的权重，速度受硬盘顺序读限制。`,
  };
}

function fetchJson(port, pathname, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  return fetch(`http://127.0.0.1:${port}${pathname}`, { signal: ctrl.signal })
    .then(async (res) => {
      if (!res.ok) return { ok: false, status: res.status };
      const json = await res.json().catch(() => null);
      return { ok: true, status: res.status, json };
    })
    .catch(() => ({ ok: false, status: 0 }))
    .finally(() => clearTimeout(timer));
}

/**
 * 就绪判定不能只看 /health：disktui 在模型加载失败时仍会起一个“无模型”API，
 * /health 返回 ok、/v1/models 为空。必须同时要求 model id 非空。
 */
export async function diskReady(port, timeoutMs = 1800) {
  const health = await fetchJson(port, '/health', timeoutMs);
  if (!health.ok) return { ok: false, status: health.status || 0 };
  if (String(health.json?.status || '') !== 'ok') return { ok: false, status: health.json?.status || '' };
  const models = await fetchJson(port, '/v1/models', timeoutMs).catch(() => ({ ok: false }));
  const id = Array.isArray(models?.json?.data)
    ? String(models.json.data[0]?.id || '')
    : String(health.json?.model || '');
  return { ok: Boolean(id), model: id, busy: Boolean(health.json?.busy), status: 'ok' };
}

/**
 * diskinfer 没有 /props：上下文只能用启动时的 -c（由 context.mjs 回退）。
 * 能力上明确 supportsTools=false，让 gateway 走文本工具桥；它的 API 只解析
 * role/content，原生 tools 字段会被忽略，不能向 Harness 宣称原生工具。
 */
export async function probeDiskinfer({
  port,
  modelId = '',
  modelPath = '',
  baseCapabilities = {},
  timeoutMs = 2500,
} = {}) {
  const health = await fetchJson(port, '/health', timeoutMs);
  if (!health.ok) {
    return {
      ok: false,
      source: 'heuristic',
      engine: 'diskinfer',
      reason: health.status ? 'http-error' : 'network',
      status: health.status || 0,
      capabilities: {
        ...(baseCapabilities || {}),
        engine: 'diskinfer',
        supportsTools: false,
        toolPolicy: 'text-bridge',
        bridge: 'text-json',
        supportsVision: false,
        inputModalities: ['text'],
      },
      error: `diskinfer /health HTTP ${health.status || 'unreachable'}`,
    };
  }
  const models = await fetchJson(port, '/v1/models', timeoutMs).catch(() => ({ ok: false }));
  const listed = Array.isArray(models?.json?.data) ? models.json.data.map((m) => String(m.id || '')).filter(Boolean) : [];
  const liveId = listed[0] || String(health.json?.model || modelId || '');
  if (!liveId) {
    return {
      ok: false,
      source: 'heuristic',
      engine: 'diskinfer',
      reason: 'no-model',
      capabilities: {
        ...(baseCapabilities || {}),
        engine: 'diskinfer',
        supportsTools: false,
        toolPolicy: 'text-bridge',
        bridge: 'text-json',
        supportsVision: false,
        inputModalities: ['text'],
      },
      error: 'diskinfer 已监听，但没有加载任何模型（/v1/models 为空）',
    };
  }
  const notes = Array.isArray(baseCapabilities?.notes) ? baseCapabilities.notes.slice() : [];
  if (!notes.some((n) => String(n).includes('文本工具桥'))) {
    notes.push('diskinfer 的 OpenAI API 不原生解析 tools；工具调用由 Harness 文本工具桥负责。');
  }
  return {
    ok: true,
    source: 'diskinfer',
    engine: 'diskinfer',
    buildInfo: `diskinfer ${DISKINFER_VERSION}`,
    // 故意留 0：/health 不返回 n_ctx，绝不把启动参数或 GGUF 声明伪装成实测值。
    nCtx: 0,
    ctx: 0,
    contextLength: 0,
    nCtxTrain: Number(baseCapabilities?.nativeContextLength) || 0,
    modelId: liveId,
    modelPath: modelPath || '',
    modelStatus: health.json?.busy ? 'busy' : 'loaded',
    totalSlots: 1,
    supportsTools: false,
    modalities: { text: true, vision: false, audio: false },
    inputModalities: ['text'],
    reason: 'diskinfer-no-props',
    health: {
      status: String(health.json?.status || 'ok'),
      busy: Boolean(health.json?.busy),
      port: Number(health.json?.port) || port,
    },
    capabilities: {
      ...(baseCapabilities || {}),
      engine: 'diskinfer',
      source: 'diskinfer',
      capabilitySource: 'diskinfer',
      staticSource: baseCapabilities?.staticSource || baseCapabilities?.source || 'gguf',
      supportsTools: false,
      toolParser: 'none',
      toolPolicy: 'text-bridge',
      bridge: 'text-json',
      supportsVision: false,
      inputModalities: ['text'],
      modalities: { text: true, vision: false, audio: false },
      modelStatus: health.json?.busy ? 'busy' : 'loaded',
      totalSlots: 1,
      notes,
    },
  };
}

export function engineLabel(engine) {
  const normalized = normalizeEngine(engine);
  if (normalized === 'stratum') return 'Stratum 1.0.0-dev';
  return normalized === 'diskinfer' ? `diskinfer ${DISKINFER_VERSION}` : 'llama.cpp';
}
