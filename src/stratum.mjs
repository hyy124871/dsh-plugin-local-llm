// Stratum 分层 GGUF 推理引擎适配层。
//
// Stratum 复用 llama.cpp 公开 API，按张量重要性把模型分层放到显存 / 内存 / 磁盘，
// 提供 OpenAI 兼容 HTTP 服务。它没有 llama-server 的 /props，也没有 --fit/--parallel
// 之外那套参数；本模块只负责找 exe、翻译参数、做 /health 与 /v1/models 探针。
// HTTP 代理仍由 gateway 负责。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from './settings.mjs';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const STRATUM_VERSION = '1.0.0-dev';
export const STRATUM_UPSTREAM = 'llama.cpp 1.0.0-dev';

export function isStratumExe(p) {
  const name = path.basename(String(p || '')).toLowerCase();
  return name === 'stratum-server.exe' || name === 'stratum-server';
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function findExeIn(dir, depth = 4) {
  if (!dir) return '';
  try {
    if (!fs.existsSync(dir)) return '';
    if (fs.statSync(dir).isFile()) return isStratumExe(dir) ? path.resolve(dir) : '';
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isFile() && isStratumExe(full)) return path.resolve(full);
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
    'stratum',
    process.platform === 'win32' ? 'win-x64' : process.platform === 'darwin' ? 'macos' : 'linux',
  );
}

function knownBuildDirs() {
  return [
    'C:\\sb\\build\\bin',
    path.join(process.env.USERPROFILE || os.homedir(), 'WorkBuddy AI', 'workbuddyAI', 'stratum-gguf', 'build', 'bin'),
  ];
}

export function findMingwBin(exe = '') {
  const candidates = [
    String(process.env.DSH_STRATUM_MINGW || '').trim(),
    'C:\\sb\\mingw64\\bin',
    path.join(process.env.USERPROFILE || os.homedir(), 'WorkBuddy AI', 'workbuddyAI', '.toolchain', 'msys64', 'mingw64', 'bin'),
    exe ? path.join(path.dirname(exe), '..', '..', '..', '..', 'mingw64', 'bin') : '',
  ];
  for (const cand of candidates) {
    if (cand && isFile(path.join(cand, 'g++.exe'))) return path.resolve(cand);
  }
  return '';
}

let detectCache = { at: 0, key: '', info: null };

/** 显式路径 > 环境变量 > 插件内置 > 数据目录 > 源码构建目录。 */
export function detectStratum(cfg = {}, force = false) {
  const explicit = String(cfg.runtime?.stratumPath || '').trim();
  const cacheKey = explicit + '|' + (process.env.DSH_STRATUM_PATH || '');
  if (!force && detectCache.info && Date.now() - detectCache.at < 5 * 60 * 1000 && detectCache.key === cacheKey) {
    return detectCache.info;
  }
  const candidates = [
    explicit,
    String(process.env.DSH_STRATUM_PATH || '').trim(),
    bundledDir(),
    path.join(DATA_DIR, 'runtime', 'stratum'),
    ...knownBuildDirs(),
  ];
  let exe = '';
  for (const cand of candidates) {
    if (!cand) continue;
    if (isFile(cand) && isStratumExe(cand)) { exe = path.resolve(cand); break; }
    const hit = findExeIn(cand, 4);
    if (hit) { exe = hit; break; }
  }
  const mingwBin = exe ? findMingwBin(exe) : '';
  const info = exe
    ? {
        installed: true,
        engine: 'stratum',
        exe,
        dir: path.dirname(exe),
        version: STRATUM_VERSION,
        build: 'stratum',
        upstream: STRATUM_UPSTREAM,
        mingwBin,
        source: explicit && path.resolve(explicit) === exe ? 'configured'
          : exe.startsWith(bundledDir()) ? 'bundled'
            : exe.startsWith('C:\\sb\\') ? 'build'
              : 'data',
      }
    : {
        installed: false,
        engine: 'stratum',
        exe: null,
        dir: null,
        version: '',
        build: '',
        upstream: STRATUM_UPSTREAM,
        mingwBin: '',
        source: '',
      };
  detectCache = { at: Date.now(), key: cacheKey, info };
  return info;
}

export function resetStratumCache() {
  detectCache = { at: 0, key: '', info: null };
}

/** MinGW 构建的 exe 需要 libstdc++ / libgcc / libwinpthread；只给本次子进程加 PATH。 */
export function stratumEnv(info = {}) {
  const env = { ...process.env };
  if (info.mingwBin) env.PATH = info.mingwBin + ';' + (env.PATH || '');
  return env;
}

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * Strata/Stratum 1.0.0-dev 只适配以下 MoE 家族。普通稠密小模型（如 Qwen3.8-2B Distill）
 * 强行跑会非常慢，还会在上下文变短时触发 KV 位置错乱。未命中时回退 llama.cpp。
 */
export function stratumSupportsModel(model = {}) {
  // BUG-06：不能把整条磁盘路径拼进正则。C:/tools/ling-3-helper/x.gguf、
  // C:/a/qwen4-a3b-tools/model.gguf 这类路径会误命中，把普通稠密模型交给 Stratum。
  // 只匹配结构性字段 + 文件名主干。
  const text = [
    model.familyId,
    model.familyName,
    model.name,
    model.modelId,
    path.basename(String(model.path || ''), '.gguf'),
  ].filter(Boolean).join(' ').toLowerCase();
  return /qwen3\.8[-_ ]?flash|qwen3\.6[-_ ]?35b|qwen4[-_ ]?35b|qwen4.*a3b|ornith|hy[-_ ]?4|inkling|ling[-_ ]?3/.test(text);
}

export function buildStratumArgs({
  modelPath,
  port,
  ctx = 4096,
  parallel = 1,
  spec = false,
  cfg = {},
  host = '127.0.0.1',
} = {}) {
  if (!modelPath) throw new Error('Stratum 启动缺少模型路径');
  const args = [
    '-m', String(modelPath),
    '--host', String(host || '127.0.0.1'),
    '--port', String(port),
    '-c', String(clampInt(ctx, 512, 1048576, 4096)),
    '--parallel', String(clampInt(parallel, 1, 8, 1)),
    '--quiet',
  ];
  if (spec) args.push('--spec');
  if (String(cfg.runtime?.kvCache || '') === 'q4_0') args.push('--kv-q4');
  if (String(cfg.runtime?.kvCache || '') === 'f16') args.push('--no-kv-quant');
  if (String(cfg.runtime?.flashAttn || '') === 'off') args.push('--no-flash-attn');
  // Stratum 的前缀 KV 复用会在上下文变短/被裁剪后留下旧位置，触发
  // “inconsistent sequence positions / decode 失败”。默认关掉，想要速度
  // 可以在配置里显式打开 runtime.stratumCache=true。
  if (cfg.runtime?.stratumCache !== true) args.push('--no-cache');
  return args;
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

/** /health 成功且 /v1/models 有模型，才算真的就绪。 */
export async function stratumReady(port, timeoutMs = 2000) {
  const health = await fetchJson(port, '/health', timeoutMs);
  if (!health.ok) return { ok: false, status: health.status || 0 };
  if (String(health.json?.status || '') !== 'ok') return { ok: false, status: health.json?.status || '' };
  const models = await fetchJson(port, '/v1/models', timeoutMs).catch(() => ({ ok: false }));
  const id = Array.isArray(models?.json?.data)
    ? String(models.json.data[0]?.id || '')
    : String(health.json?.model || '');
  return {
    ok: Boolean(id),
    model: id,
    slots: Number(health.json?.slots) || 1,
    status: 'ok',
    health: health.json,
  };
}

/**
 * Stratum 没有 /props：nCtx 留 0，上下文由启动时 -c 作为唯一来源。
 * 它的 OpenAI API 不原生解析 tools，因此明确 supportsTools=false，让网关走文本工具桥。
 */
export async function probeStratum({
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
      engine: 'stratum',
      reason: health.status ? 'http-error' : 'network',
      status: health.status || 0,
      capabilities: {
        ...(baseCapabilities || {}),
        engine: 'stratum',
        supportsTools: false,
        toolPolicy: 'text-bridge',
        bridge: 'text-json',
        supportsVision: false,
        inputModalities: ['text'],
      },
      error: `Stratum /health HTTP ${health.status || 'unreachable'}`,
    };
  }
  const models = await fetchJson(port, '/v1/models', timeoutMs).catch(() => ({ ok: false }));
  const listed = Array.isArray(models?.json?.data) ? models.json.data.map((m) => String(m.id || '')).filter(Boolean) : [];
  const liveId = listed[0] || String(health.json?.model || modelId || '');
  if (!liveId) {
    return {
      ok: false,
      source: 'heuristic',
      engine: 'stratum',
      reason: 'no-model',
      capabilities: {
        ...(baseCapabilities || {}),
        engine: 'stratum',
        supportsTools: false,
        toolPolicy: 'text-bridge',
        bridge: 'text-json',
        supportsVision: false,
        inputModalities: ['text'],
      },
      error: 'Stratum 已监听，但没有加载任何模型（/v1/models 为空）',
    };
  }
  const notes = Array.isArray(baseCapabilities?.notes) ? baseCapabilities.notes.slice() : [];
  if (!notes.some((n) => String(n).includes('文本工具桥'))) {
    notes.push('Stratum 的 OpenAI API 不原生解析 tools；工具调用由 Harness 文本工具桥负责。');
  }
  const slots = clampInt(health.json?.slots, 1, 8, 1);
  return {
    ok: true,
    source: 'stratum',
    engine: 'stratum',
    buildInfo: `stratum ${STRATUM_VERSION}`,
    // 故意留 0：Stratum 没有 /props，不能把启动参数伪装成实测值。
    nCtx: 0,
    ctx: 0,
    contextLength: 0,
    nCtxTrain: Number(baseCapabilities?.nativeContextLength) || 0,
    modelId: liveId,
    modelPath: modelPath || '',
    modelStatus: 'loaded',
    totalSlots: slots,
    supportsTools: false,
    modalities: { text: true, vision: false, audio: false },
    inputModalities: ['text'],
    reason: 'stratum-no-props',
    health: {
      status: String(health.json?.status || 'ok'),
      slots,
      port,
    },
    capabilities: {
      ...(baseCapabilities || {}),
      engine: 'stratum',
      source: 'stratum',
      capabilitySource: 'stratum',
      staticSource: baseCapabilities?.staticSource || baseCapabilities?.source || 'gguf',
      supportsTools: false,
      toolParser: 'none',
      toolPolicy: 'text-bridge',
      bridge: 'text-json',
      supportsVision: false,
      inputModalities: ['text'],
      modalities: { text: true, vision: false, audio: false },
      modelStatus: 'loaded',
      totalSlots: slots,
      notes,
    },
  };
}

export function stratumLabel() {
  return `Stratum ${STRATUM_VERSION}`;
}
