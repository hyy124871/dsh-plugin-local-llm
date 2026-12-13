// llama.cpp 运行时：找/下预编译包，起停 llama-server，健康检查，OpenAI 兼容端点。
// 只依赖 Node 自带模块，不引入 npm 包；Windows 用 Expand-Archive 解压，macOS/Linux 用 tar。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DATA_DIR, ensureDir, logDir, patchConfig, writeJsonAtomicSync, loadConfig } from './settings.mjs';
import { detect as detectHardware, powershellExe } from './hardware.mjs';
import { effectiveCapabilities } from './capabilities.mjs';
import { probeLlamaServer } from './probe.mjs';
import {
  detectDiskinfer,
  normalizeEngine,
  buildDiskArgs,
  diskArenaMiB,
  diskContextCap,
  findPleShards,
  probeDiskinfer,
  diskReady,
  describeDiskArgs,
  DISKINFER_VERSION,
} from './diskinfer.mjs';
import {
  detectStratum,
  buildStratumArgs,
  stratumSupportsModel,
  probeStratum,
  stratumReady,
  stratumEnv,
  stratumLabel,
} from './stratum.mjs';
import { resolveContextView } from './context.mjs';
import { resolveFitPlan, summarizeMemory, DEFAULT_RUNTIME_CTX } from './fit.mjs';
import { resolveParallelPlan, parallelArgs } from './parallel.mjs';
import { resolveCheckpointPlan, checkpointArgs, isSlidingWindowModel } from './checkpoints.mjs';
import { attachServerState, transitionServer } from './server-state.mjs';
import { classifyUpstream } from './errors.mjs';
import { normalizeNgramConfig, modelParamsB } from './spec.mjs';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME_ROOT = path.join(DATA_DIR, 'runtime');
const RUNTIME_DIR = path.join(RUNTIME_ROOT, 'llama.cpp');
const BUNDLED_RUNTIME_DIR = path.join(
  PLUGIN_ROOT,
  'assets',
  'runtime',
  process.platform === 'win32' ? 'win-cpu' : process.platform === 'darwin' ? 'macos' : 'linux',
);
const BUNDLED_VULKAN_DIR = path.join(PLUGIN_ROOT, 'assets', 'runtime', 'win-vulkan');
const BUNDLED_RUNTIME_VERSION = 'b12606';
const RELEASE_API = 'https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=1';
// GitHub 的 release 资产在部分网络会直连超时，按顺序回退到两个可用加速前缀。
const GH_MIRRORS = ['https://gh-proxy.com/', 'https://ghproxy.net/'];

let releaseCache = null;
let runtimeDetectCache = { at: 0, path: '', info: null };
let runtimeJob = null;
let stopping = false;
const ggufMetaCache = new Map();
let lifecycle = Promise.resolve();
let server = attachServerState({
  status: 'stopped', port: null, modelPath: '', modelName: '', modelId: '',
  pid: null, startedAt: null, error: null, logTail: [], adopted: false,
  ctx: null, ngl: null, threads: null, backend: '', reasoningEffort: '', params: null,
}, 'server');
let proc = null;
const warmedPorts = new Set();
const SERVER_FILE = path.join(DATA_DIR, 'server.json');

// 小模型热备：在两个“模型 + KV 实际占用 <=4GB”的模型之间来回切换时，保留上一个进程；
// 只保留一个，第三个模型启动前先回收，避免 15GB 机器被多个 llama-server 拖到换页。
const HOT_MAX_GB = 4;
let hotServer = null;
let hotProc = null;
// N1：除主热备外，最多再留 2 个同量级小模型；用数组保存，第三个模型启动时按 LRU 回收。
const extraHot = [];
let hotCapCache = { at: 0, value: 1 };

function hotPoolCap() {
  // 配置读取有文件 IO，不能每次热池判断都读一遍；2 秒内复用同一个值。
  if (Date.now() - hotCapCache.at < 2000) return hotCapCache.value;
  try {
    const value = Math.max(1, Math.min(3, Number(loadConfig().lab?.hotPoolSize) || 1));
    hotCapCache = { at: Date.now(), value };
    return value;
  } catch {
    return hotCapCache.value || 1;
  }
}

function hotStateGB(state) {
  return Number(state?.tierPlan?.modelGB || 0) + Number(state?.tierPlan?.kvGB || 0);
}

function hotPoolBudgetGB() {
  // P1：热池不能只看“最多几个”，还要给整机内存留 40% 余量。
  const total = Number(os.totalmem()) / 1073741824;
  return Math.max(2, Math.min(24, total * 0.6));
}

function hotPoolUsageGB(extraState) {
  const list = [hotServer, ...extraHot.map((x) => x.state), extraState].filter(Boolean);
  return list.reduce((s, x) => s + hotStateGB(x), 0);
}

function trimHotPool() {
  while (hotServer && hotPoolUsageGB() > hotPoolBudgetGB()) {
    void retireHot().catch(() => {});
    break;
  }
  while (extraHot.length && hotPoolUsageGB() > hotPoolBudgetGB()) {
    const old = extraHot.pop();
    if (old?.state?.pid) void retirePid(old.state.pid, old.state.port).catch(() => {});
  }
  while (extraHot.length > Math.max(0, hotPoolCap() - 1)) {
    const old = extraHot.pop();
    if (old?.state?.pid) void retirePid(old.state.pid, old.state.port).catch(() => {});
  }
}

function pushExtraHot(state, child) {
  if (!state || !state.pid) return;
  const cap = hotPoolCap() - 1;
  if (cap <= 0) {
    void retirePid(state.pid, state.port).catch(() => {});
    return;
  }
  if (hotPoolUsageGB(state) > hotPoolBudgetGB()) {
    void retirePid(state.pid, state.port).catch(() => {});
    return;
  }
  extraHot.unshift({ state, proc: child });
  trimHotPool();
}

async function retireExtra(index) {
  const hit = extraHot.splice(index, 1)[0];
  if (hit?.state?.pid) await retirePid(hit.state.pid, hit.state.port).catch(() => {});
}

function hotKeepable(state) {
  if (!state || !state.pid || state.status !== 'running' || !state.tierPlan) return false;
  // diskinfer 进程本身只驻留 arena，但切换时保留它没有意义：下一次请求仍要读盘，
  // 而且它的模型路径/参数与 llama-server 不同，不能混用热备。
  if (state.engine === 'diskinfer') return false;
  const modelGB = Number(state.tierPlan?.modelGB || 0);
  const kvGB = Number(state.tierPlan?.kvGB || 0);
  // 不能只看模型文件大小：Spark 1M 的 KV 就有 3.9GB，热备会吃掉 5GB 以上内存。
  return modelGB + kvGB <= HOT_MAX_GB;
}

async function retireHot() {
  const old = hotServer;
  hotServer = null;
  hotProc = null;
  if (!old?.pid) return;
  await retirePid(old.pid, old.port).catch(() => {});
}

function isExe(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function findExeIn(dir, depth = 3) {
  if (!dir || !fs.existsSync(dir)) return null;
  const names = process.platform === 'win32' ? ['llama-server.exe'] : ['llama-server'];
  const walk = (p, d) => {
    let entries = [];
    try {
      entries = fs.readdirSync(p, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const e of entries) {
      const full = path.join(p, e.name);
      if (e.isFile() && names.includes(e.name)) return full;
    }
    if (d <= 0) return null;
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const hit = walk(path.join(p, e.name), d - 1);
      if (hit) return hit;
    }
    return null;
  };
  return walk(dir, depth);
}

function fromPath() {
  const r = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['llama-server'], { encoding: 'utf8', timeout: 8000, windowsHide: true });
  const line = String(r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
  return line && isExe(line) ? line : null;
}

function estimateBlocks(paramsB) {
  const n = Number(paramsB) || 2;
  if (n >= 60) return 80;
  if (n >= 30) return 64;
  if (n >= 13) return 48;
  if (n >= 7) return 32;
  if (n >= 3) return 28;
  return 24;
}

/** 只读 GGUF 头部的 metadata，拿 block_count / kv 头数，用于自动算 GPU 层数。 */
function findGgufChatTemplate(buf) {
  // 完整元数据遍历会被超大 tokenizer 数组挡住；chat_template 是普通字符串键，
  // 直接在头部 32MB 里定位键名，避免为了一个模板解析整棵 metadata 树。
  const key = Buffer.from('tokenizer.chat_template');
  const at = buf.indexOf(key);
  if (at < 0) return '';
  let off = at + key.length;
  if (off + 12 > buf.length) return '';
  const type = buf.readUInt32LE(off);
  off += 4;
  if (type !== 8) return '';
  const n = Number(buf.readBigUInt64LE(off));
  off += 8;
  if (!n || n > 16 * 1024 * 1024 || off + n > buf.length) return '';
  return buf.toString('utf8', off, off + n);
}

const GGUF_FILE_TYPES = {
  0: 'F32', 1: 'F16', 2: 'Q4_0', 3: 'Q4_1', 4: 'Q5_0', 5: 'Q5_1', 6: 'Q8_0',
  7: 'Q2_K', 8: 'Q3_K_S', 9: 'Q3_K_M', 10: 'Q3_K_L',
  11: 'Q4_K_S', 12: 'Q4_K_M', 13: 'Q5_K_S', 14: 'Q5_K_M', 15: 'Q6_K',
  16: 'IQ2_XXS', 17: 'IQ2_XS', 18: 'IQ2_S', 19: 'IQ3_XXS', 20: 'IQ3_S',
  21: 'IQ1_S', 22: 'IQ4_NL', 23: 'IQ3_M', 24: 'IQ2_M', 25: 'IQ4_XS',
  26: 'IQ1_M', 27: 'BF16', 28: 'Q4_0_4_4', 29: 'Q4_0_4_8', 30: 'Q4_0_8_8',
  31: 'TQ1_0', 32: 'TQ2_0',
};

function readGgufMetaUncached(file) {
  const out = {
    ok: false, arch: '', name: '', blockCount: 0, headCount: 0, headCountKv: 0,
    embeddingLength: 0, contextLength: 0, keyLength: 0, valueLength: 0,
    fullAttentionInterval: 0, slidingWindow: 0, slidingWindowPattern: null,
    chatTemplate: '', fileType: 0, fileTypeName: '',
  };
  let fd = null;
  try {
    const size = fs.statSync(file).size;
    // 只读文件头 4MB：GGUF 元数据（含 chat template）几乎都在这段内，
    // 旧逻辑每次分配 32MB 只为解析几百 KB 的键值，冷启动内存峰值无谓翻倍。
    const len = Math.min(size, 4 * 1024 * 1024);
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(Number(len));
    fs.readSync(fd, buf, 0, Number(len), 0);
    fs.closeSync(fd);
    fd = null;
    out.chatTemplate = findGgufChatTemplate(buf);
    let off = 0;
    const need = (n) => { if (off + n > buf.length) throw new Error('gguf metadata overflow'); };
    const u32 = () => { need(4); const v = buf.readUInt32LE(off); off += 4; return v; };
    const u64 = () => { need(8); const v = Number(buf.readBigUInt64LE(off)); off += 8; return v; };
    const readStr = () => { const n = u64(); need(n); const s = buf.toString('utf8', off, off + n); off += n; return s; };
    const readNum = (t) => {
      switch (t) {
        case 0: { need(1); const v = buf.readUInt8(off); off += 1; return v; }
        case 1: { need(1); const v = buf.readInt8(off); off += 1; return v; }
        case 2: { need(2); const v = buf.readUInt16LE(off); off += 2; return v; }
        case 3: { need(2); const v = buf.readInt16LE(off); off += 2; return v; }
        case 4: return u32();
        case 5: { need(4); const v = buf.readInt32LE(off); off += 4; return v; }
        case 6: { need(4); const v = buf.readFloatLE(off); off += 4; return v; }
        case 7: { need(1); const v = buf.readUInt8(off); off += 1; return v; }
        case 10: return u64();
        case 11: { need(8); const v = Number(buf.readBigInt64LE(off)); off += 8; return v; }
        case 12: { need(8); const v = buf.readDoubleLE(off); off += 8; return v; }
        default: throw new Error('gguf unknown type ' + t);
      }
    };
    const skip = (t) => {
      if (t === 8) { const n = u64(); off += n; need(0); return; }
      if (t === 9) {
        const et = u32();
        const n = u64();
        for (let i = 0; i < n; i += 1) skip(et);
        return;
      }
      readNum(t);
    };
    const magic = u32();
    if (magic !== 0x46554747) throw new Error('not gguf');
    u32(); // version
    u64(); // tensor count
    const kvCount = u64();
    for (let i = 0; i < kvCount; i += 1) {
      const key = readStr();
      const type = u32();
      if (type === 8) {
        const value = readStr();
        if (key === 'general.architecture') out.arch = value;
        else if (key === 'general.name') out.name = value;
        else if (key === 'tokenizer.chat_template' && value.length <= 16 * 1024 * 1024) out.chatTemplate = value;
      } else if (type === 9) {
        const et = u32();
        const n = u64();
        if (n > 4096) throw new Error('gguf array too large');
        if (/\.attention\.sliding_window_pattern$/.test(key) && [4, 5, 7].includes(et)) {
          const arr = [];
          for (let j = 0; j < n; j += 1) arr.push(Boolean(readNum(et)));
          out.slidingWindowPattern = arr;
        } else {
          for (let j = 0; j < n; j += 1) skip(et);
        }
      } else {
        const value = readNum(type);
        if (/\.block_count$/.test(key)) out.blockCount = Number(value) || 0;
        else if (/\.attention\.head_count_kv$/.test(key)) out.headCountKv = Number(value) || 0;
        else if (/\.attention\.head_count$/.test(key)) out.headCount = Number(value) || 0;
        else if (/\.embedding_length$/.test(key)) out.embeddingLength = Number(value) || 0;
        else if (/\.context_length$/.test(key)) out.contextLength = Number(value) || 0;
        else if (/\.attention\.key_length$/.test(key)) out.keyLength = Number(value) || 0;
        else if (/\.attention\.value_length$/.test(key)) out.valueLength = Number(value) || 0;
        else if (/\.attention\.sliding_window$/.test(key)) out.slidingWindow = Number(value) || 0;
        else if (/\.full_attention_interval$/.test(key)) out.fullAttentionInterval = Number(value) || 0;
        else if (key === 'general.file_type') {
          out.fileType = Number(value) || 0;
          out.fileTypeName = GGUF_FILE_TYPES[out.fileType] || '';
        }
      }
    }
    out.ok = out.blockCount > 0;
    return out;
  } catch {
    return out;
  } finally {
    if (fd != null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

export function readGgufMeta(file) {
  try {
    const stat = fs.statSync(file);
    const key = path.resolve(file) + ':' + stat.size + ':' + stat.mtimeMs;
    const hit = ggufMetaCache.get(key);
    if (hit) return hit;
    const meta = readGgufMetaUncached(file);
    ggufMetaCache.set(key, meta);
    // 元数据缓存不需要无限增长：四个模型来回切也就几条。
    if (ggufMetaCache.size > 64) {
      const first = ggufMetaCache.keys().next().value;
      ggufMetaCache.delete(first);
    }
    return meta;
  } catch {
    return readGgufMetaUncached(file);
  }
}

/** 给面板/服务层用的模型元数据。 */
export function readModelMeta(file) {
  return readGgufMeta(file);
}

/**
 * GGUF chat template 只能说明模板“怎么渲染”，不能替代服务端的工具调用能力。
 * R1-Distill 的模板会渲染 assistant.tool_calls，但没有 `tools` 变量，
 * llama.cpp 的 /props 也会给出 supports_tools=false；这里按同一口径判断。
 */
export function templateSupportsTools(template) {
  const text = String(template || '');
  if (!text) return null;
  return /\btools\b/.test(text);
}

/** 模型 GGUF 自己声明的最大上下文（Qwen3.5 为 262144）。 */
export function modelContextLength(file) {
  return Number(readGgufMeta(file).contextLength) || 0;
}

function kvBytesPer(type) {
  const t = String(type || 'f16').toLowerCase();
  if (t === 'f16' || t === 'bf16') return 2;
  if (t === 'f32') return 4;
  if (t === 'q8_0') return 1;
  if (t === 'q5_1') return 0.75;
  if (t === 'q5_0') return 0.6875;
  if (t === 'q4_1') return 0.625;
  if (t === 'q4_0') return 0.5625;
  if (t === 'iq4_nl') return 0.5625;
  // 默认按 q8 级别估算，宁可少算一点显存也不要直接 OOM。
  return 1;
}

function modelBytes(file) {
  let own = 0;
  try {
    const stat = fs.statSync(file);
    if (stat.isFile()) own = stat.size;
  } catch {
    return 0;
  }
  // 分片模型：同一目录下的 .gguf 分片要合计，否则 ngl 会按单片体积高估。
  let total = 0;
  let count = 0;
  try {
    for (const name of fs.readdirSync(path.dirname(file))) {
      if (!/\.gguf$/i.test(name) || /mmproj|imatrix|mtp|draft/i.test(name)) continue;
      try { total += fs.statSync(path.join(path.dirname(file), name)).size; count += 1; } catch { /* ignore */ }
    }
  } catch {
    /* ignore */
  }
  return count > 1 ? total : own;
}

function estimateKvBytes(meta, ctx, kvType) {
  const blocks = meta.blockCount || 24;
  const heads = meta.headCount || 32;
  const kvHeads = meta.headCountKv || heads;
  const embed = meta.embeddingLength || 2048;
  const headDim = meta.keyLength || Math.max(32, Math.round(embed / Math.max(1, heads)));
  const bytes = kvBytesPer(kvType);
  // Spark-X2.6 是滑动窗口混合注意力：7 层全注意力 + 21 层 512 窗口。
  // 1M 上下文的 KV 只有约 4.2GB（q4_0），不是按 28 层全注意力算出的 17GB。
  const pattern = meta.slidingWindowPattern;
  const win = Number(meta.slidingWindow) || 0;
  if (Array.isArray(pattern) && pattern.length && win > 0) {
    let full = 0;
    let sliding = 0;
    for (let i = 0; i < blocks; i += 1) {
      if (pattern[i % pattern.length]) sliding += 1;
      else full += 1;
    }
    const fullCtx = Math.max(512, ctx);
    const slidingCtx = Math.min(fullCtx, win);
    return 2 * kvHeads * headDim * (full * fullCtx + sliding * slidingCtx) * bytes;
  }
  // Qwen3.5 是混合架构：只有每隔 full_attention_interval 层才有完整的 KV，
  // 其余层是 SSM 状态；按全部 block 算会把 256K 的 KV 高估 4 倍。
  const interval = Number(meta.fullAttentionInterval) || 1;
  const attentionBlocks = interval > 1 ? Math.ceil(blocks / interval) : blocks;
  return 2 * attentionBlocks * kvHeads * headDim * Math.max(512, ctx) * bytes;
}

function gbOf(bytes) {
  return Math.round((Number(bytes) || 0) / 1073741824 * 10) / 10;
}

/** 供供给层面板复用的 KV 估算：与启动参数使用同一份 GGUF 元数据口径。 */
export function kvEstimateGB(meta, ctx, kvType = 'q4_0') {
  return gbOf(estimateKvBytes(meta || {}, ctx, kvType));
}

/** 三层加载计划：能进显存的层 → GPU，剩余层 → 内存，模型文件超出内存 → mmap 硬盘。 */
export async function computeTierPlan(cfg, model, ctx = cfg.runtime.ctx || 4096) {
  const hw = await detectHardware({ modelsDir: cfg.modelsDir }).catch(() => null);
  const meta = readGgufMeta(model.path);
  const blocks = Math.max(1, meta.blockCount || estimateBlocks(model.paramsB));
  const total = modelBytes(model.path);
  const modelGB = gbOf(total);
  const backend = String(cfg.runtime.build || '').toLowerCase();
  const vramGB = Number(hw?.vramGB) || 0;
  const ramGB = Number(hw?.ramGB) || 0;
  const kvType = resolveKvCache(cfg, model.path, ctx, { vramGB });
  const kvGB = gbOf(estimateKvBytes(meta, ctx, kvType));
  const layerGB = modelGB / blocks;
  const reserveGB = 0.15 + Math.min(2.5, kvGB);
  const fullGpuGB = modelGB + kvGB + 0.15;
  let ngl = 0;
  if (backend === 'cuda' || backend === 'vulkan' || backend === 'metal') {
    if (fullGpuGB <= vramGB) {
      // 2GB 级弱显存也能跑小模型：Qwen3.8 2B + 64K q4 KV 实测
      // 23.2 tok/s（CPU 6.1 tok/s），只要权重和 KV 能同时放进显存就值得全量上 GPU。
      ngl = blocks;
    } else {
      ngl = Math.floor((vramGB - reserveGB) / Math.max(0.01, layerGB));
      ngl = Math.max(0, Math.min(blocks, ngl));
      // 2GB 级弱显存放不下完整权重时，部分 offload 的 PCIe 往返开销会拖慢 2B 以下小模型；
      // 这种情况仍走 CPU，避免“看起来用了 GPU 反而更慢”。
      if (modelGB <= 2.5 && vramGB <= 4 && ngl < blocks) ngl = 0;
      // 2GB MX250 上 14B Q4 的 8 层 offload 实测连 795MB 的 Vulkan buffer 都分配失败，
      // 会在启动时反复 OOM。弱显存 + 大模型直接整机 CPU，先保证能稳定加载。
      if (vramGB <= 3 && modelGB >= 4 && ngl < blocks) ngl = 0;
    }
  }
  const gpuGB = Math.round(ngl * layerGB * 10) / 10;
  const ramNeedGB = Math.round((modelGB - gpuGB) * 10) / 10;
  const diskBacked = ramNeedGB > Math.max(1, ramGB * 0.85);
  return {
    backend: backend || 'cpu',
    blockCount: blocks,
    ngl,
    modelGB,
    gpuGB,
    ramNeedGB,
    vramGB,
    ramGB,
    kvGB,
    diskBacked,
    mode: ngl >= blocks ? 'gpu' : ngl > 0 ? (diskBacked ? 'gpu+ram+disk' : 'gpu+ram') : (diskBacked ? 'ram+disk' : 'ram'),
    note: ngl > 0
      ? `${ngl}/${blocks} 层进显存（约 ${gpuGB}GB），其余 ${Math.max(0, blocks - ngl)} 层在内存${diskBacked ? '，超出部分 mmap 落盘' : ''}`
      : (diskBacked ? `显存未启用；内存不足，模型靠 mmap 从硬盘流式读取` : `显存未启用；全部 ${blocks} 层在内存`),
  };
}

const ctxPlanCache = new Map();

/**
 * 在“模型声明的最大上下文”和“本机显存/内存能承受的 KV”之间取最大值。
 * Qwen3.5 的 256K 是模型能力，不等于每台机器都能在 2GB 显存里全量放 KV。
 * 目标：优先让全部层进 GPU；如果 256K 放不下，自动降到 128K/64K。
 */
export async function recommendedContext(cfg, model) {
  const file = String(model?.firstGguf || model?.path || '');
  if (!file) return Math.max(4096, Number(cfg.runtime?.ctx) || 8192);
  let stat;
  try { stat = fs.statSync(file); } catch { return Math.max(4096, Number(cfg.runtime?.ctx) || 8192); }
  const meta = readGgufMeta(file);
  const declared = Math.max(4096, Number(meta.contextLength) || 32768);
  const cap = Math.max(4096, Number(cfg.runtime?.ctx) || declared);
  const backend = String(detectRuntime(cfg).build || cfg.runtime?.build || 'cpu').toLowerCase();
  const gpuBackend = ['cuda', 'vulkan', 'metal'].includes(backend);
  const selected = selectedContext(cfg, model);
  const cacheKey = [file, stat.size, stat.mtimeMs, backend, cfg.runtime?.kvCache, cap, declared, selected].join(':');
  const cached = ctxPlanCache.get(cacheKey);
  if (cached) return cached;
  const hw = await detectHardware({ modelsDir: cfg.modelsDir }).catch(() => null);
  const vramGB = Number(hw?.vramGB) || 0;
  const ramGB = Number(hw?.ramGB) || 0;
  const modelGB = gbOf(modelBytes(file));
  const steps = [1048576, 524288, 262144, 131072, 65536, 32768, 16384, 8192]
    .filter((n) => n <= declared && n <= cap);
  if (!steps.length) steps.push(Math.min(declared, cap));

  // GPU-first：优先选一个“权重 + KV 全进显存”的上下文。2GB 显存上 Qwen3.8 2B + 64K
  // 实测 23 tok/s，而 CPU 只有 6 tok/s；放不下时才回退到内存大上下文。
  let gpuFit = 0;
  if (gpuBackend && vramGB > 0) {
    for (const n of steps) {
      const kvGB = gbOf(estimateKvBytes(meta, n, resolveKvCache(cfg, file, n, { vramGB })));
      if (modelGB + kvGB + 0.15 <= vramGB && n >= 65536) { gpuFit = n; break; }
    }
  }

  // 内存容量上限：弱显存放不下完整权重时按内存算，否则按显存算。
  const weakGpu = gpuBackend && modelGB <= 2.5 && vramGB <= 4;
  const limitGB = weakGpu ? ramGB : gpuBackend ? vramGB : ramGB;
  const reserveGB = weakGpu ? 2.0 : gpuBackend ? 0.1 : 2.0;
  let ramFit = steps[steps.length - 1];
  if (limitGB) {
    for (const n of steps) {
      const kvGB = gbOf(estimateKvBytes(meta, n, resolveKvCache(cfg, file, n, { vramGB })));
      if (modelGB + kvGB + reserveGB <= limitGB) { ramFit = n; break; }
    }
  }

  // 用户按模型手动选定的上下文优先；没有手动选择时才自动挑 GPU 能全量放下的档位。
  const chosen = selected > 0
    ? Math.min(selected, ramFit || selected)
    : (gpuFit || ramFit || steps[steps.length - 1]);
  ctxPlanCache.set(cacheKey, chosen);
  if (ctxPlanCache.size > 128) ctxPlanCache.delete(ctxPlanCache.keys().next().value);
  return chosen;
}

export function runtimeVersion(exe) {  try {
    const r = spawnSync(exe, ['--version'], { timeout: 12000, encoding: 'utf8', windowsHide: true });
    const text = String(r.stdout || '') + ' ' + String(r.stderr || '');
    const m = text.match(/(?:build\s*|b)(\d{4,})/i);
    if (m) return 'b' + m[1];
    const line = text.split(/\r?\n/).map((s) => s.trim()).find((s) => /version/i.test(s));
    return line ? line.slice(0, 60) : '';
  } catch {
    return '';
  }
}

/** 同步读硬件缓存，决定内置 Vulkan 是否值得启用；没有缓存时做一次 CIM 探测。 */
let vulkanProbeCache = null;
function hardwareCanUseVulkan() {
  try {
    const hw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'hardware.json'), 'utf8'));
    if (hw && hw.ok === false) return false;
    const vram = Number(hw.vramGB || hw.primaryGpu?.vramGB || 0);
    if (vram < 2) return false;
    const gpus = Array.isArray(hw.gpus) ? hw.gpus : (hw.primaryGpu ? [hw.primaryGpu] : []);
    return gpus.some((gpu) => /nvidia|amd|intel|radeon|geforce/i.test(String(gpu?.vendor || '') + ' ' + String(gpu?.name || '')));
  } catch {
    // P2：新用户还没打开设置页时没有 hardware.json，不能因此把独显机器判成 CPU。
    if (vulkanProbeCache) return vulkanProbeCache.value;
    if (process.platform !== 'win32') return false;
    try {
      const r = spawnSync(powershellExe(), ['-NoProfile', '-Command', 'Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name'], { timeout: 15000, encoding: 'utf8', windowsHide: true });
      const names = String(r.stdout || '');
      const value = /nvidia|amd|radeon|intel|geforce/i.test(names);
      vulkanProbeCache = { value };
      return value;
    } catch {
      return false;
    }
  }
}

function isBundledRuntimeDir(dir) {
  return dir === BUNDLED_RUNTIME_DIR || dir === BUNDLED_VULKAN_DIR;
}

export function detectRuntime(cfg = {}, force = false) {
  // P2：缓存键不能只有 path；切换“优先 GPU / 运行时构建”后必须重新探测。
  let hwMtime = 0;
  try { hwMtime = fs.statSync(path.join(DATA_DIR, 'hardware.json')).mtimeMs; } catch { /* ignore */ }
  const key = [cfg.runtime?.path || '', cfg.runtime?.preferGpu !== false ? 'gpu' : 'cpu', cfg.runtime?.build || '', hwMtime].join('|');
  if (!force && runtimeDetectCache.info && Date.now() - runtimeDetectCache.at < 10 * 60 * 1000 && runtimeDetectCache.path === key) {
    return runtimeDetectCache.info;
  }
  const candidates = [];
  if (cfg.runtime?.path) {
    const p = /\.exe$/.test(cfg.runtime.path) || !fs.existsSync(cfg.runtime.path) ? cfg.runtime.path : findExeIn(cfg.runtime.path, 4);
    candidates.push(p);
  }
  const dataExe = findExeIn(RUNTIME_DIR, 4);
  const dataIsGpu = Boolean(dataExe && /cuda|vulkan/i.test(dataExe));
  if (dataIsGpu) candidates.push(dataExe);
  // 发布包内置 CPU / Vulkan 两套 b12606：有可用显卡缓存时优先 Vulkan，
  // 没有缓存或显存 < 2GB 时保守用 CPU，避免纯 CPU 机器启动失败。
  const bundledVulkan = findExeIn(BUNDLED_VULKAN_DIR, 4);
  if (bundledVulkan && hardwareCanUseVulkan() && cfg.runtime?.preferGpu !== false) {
    candidates.push(bundledVulkan);
  }
  // 内置 CPU 运行时（b12606）优先于旧版下载的 CPU 包；用户显式路径和 CUDA/Vulkan 仍然优先。
  candidates.push(findExeIn(BUNDLED_RUNTIME_DIR, 4));
  if (dataExe && !dataIsGpu) candidates.push(dataExe);
  candidates.push(fromPath());
  if (process.platform === 'win32') {
    for (const c of [
      'C:\\llama.cpp\\build\\bin\\Release',
      'C:\\llama.cpp\\build\\bin',
      'D:\\llama.cpp\\build\\bin\\Release',
      path.join(process.env.LOCALAPPDATA || '', 'llama.cpp'),
      path.join(process.env.USERPROFILE || '', 'llama.cpp'),
    ]) {
      candidates.push(findExeIn(c, 4));
    }
  }
  const exe = candidates.find((p) => p && isExe(p)) || null;
  if (!exe) {
    const miss = { installed: false, exe: null, dir: null, version: '', build: '' };
    runtimeDetectCache = { at: Date.now(), path: key, info: miss };
    return miss;
  }
  const dir = path.dirname(exe);
  // 面板每次快照都 spawn 一次 --version 会白等约 0.7s；配置里已有版本时直接用。
  const version = cfg.runtime?.version || runtimeVersion(exe) || (isBundledRuntimeDir(dir) ? BUNDLED_RUNTIME_VERSION : '') || '';
  let build = '';
  if (/cuda/i.test(dir)) build = 'cuda';
  else if (/vulkan/i.test(dir)) build = 'vulkan';
  else if (/cpu|avx/i.test(dir)) build = 'cpu';
  const info = { installed: true, exe, dir, version, build, bundled: isBundledRuntimeDir(dir) };
  runtimeDetectCache = { at: Date.now(), path: key, info };
  return info;
}

async function latestRelease() {
  if (releaseCache && Date.now() - releaseCache.at < 30 * 60 * 1000) return releaseCache.value;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch(RELEASE_API, { headers: { 'user-agent': 'dsh-plugin-local-llm/0.2.2', accept: 'application/vnd.github+json' }, signal: ctrl.signal });
    if (!res.ok) throw new Error('读取 llama.cpp release 失败 HTTP ' + res.status);
    const rel = (await res.json())[0];
    const value = { tag: rel.tag_name, assets: rel.assets || [] };
    releaseCache = { at: Date.now(), value };
    return value;
  } finally {
    clearTimeout(timer);
  }
}

function pickAssets(tag, backend) {
  const b = tag;
  const win = process.platform === 'win32';
  const mac = process.platform === 'darwin';
  const linux = process.platform === 'linux';
  let mainRe;
  let cudartRe = null;
  if (win) {
    if (backend === 'cuda') {
      mainRe = new RegExp(`^llama-${b}-bin-win-cuda-12\\.4-x64\\.zip$`);
      cudartRe = new RegExp(`^cudart-llama(?:-${b})?-bin-win-cuda-12\\.4-x64\\.zip$`);
    } else if (backend === 'vulkan') {
      mainRe = new RegExp(`^llama-${b}-bin-win-vulkan-x64\\.zip$`);
    } else {
      mainRe = new RegExp(`^llama-${b}-bin-win-cpu-x64\\.zip$`);
    }
  } else if (mac) {
    mainRe = new RegExp(`^llama-${b}-bin-macos-(arm64|x64)\\.tar\\.gz$`);
  } else if (linux) {
    mainRe = backend === 'cuda'
      ? new RegExp(`^llama-${b}-bin-ubuntu-cuda-12\\.8-x64\\.tar\\.gz$`)
      : backend === 'vulkan'
        ? new RegExp(`^llama-${b}-bin-ubuntu-vulkan-x64\\.tar\\.gz$`)
        : new RegExp(`^llama-${b}-bin-ubuntu-x64\\.tar\\.gz$`);
  } else {
    throw new Error('当前平台没有对应的 llama.cpp 预编译包');
  }
  return { mainRe, cudartRe, tag };
}

export function runtimeJobInfo() {
  if (!runtimeJob) return null;
  return {
    status: runtimeJob.status,
    percent: runtimeJob.percent,
    bytes: runtimeJob.bytes,
    totalBytes: runtimeJob.totalBytes,
    bytesPerSec: runtimeJob.bytesPerSec,
    error: runtimeJob.error,
    backend: runtimeJob.backend,
    version: runtimeJob.version,
  };
}

async function downloadFile(url, dest, onProgress) {
  const candidates = [url, ...GH_MIRRORS.map((m) => m + url)];
  let lastError = null;
  for (const candidate of candidates) {
    let out = null;
    try {
      const res = await fetch(candidate, { headers: { 'user-agent': 'dsh-plugin-local-llm/0.2.2' }, redirect: 'follow' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const total = Number(res.headers.get('content-length')) || 0;
      ensureDir(path.dirname(dest));
      try { fs.rmSync(dest, { force: true }); } catch { /* ignore */ }
      out = fs.createWriteStream(dest);
      let got = 0;
      let last = Date.now();
      let lastBytes = 0;
      const rs = Readable.fromWeb(res.body);
      rs.on('data', (c) => {
        got += c.length;
        const now = Date.now();
        onProgress(got, total, now - last > 800 ? ((got - lastBytes) * 1000) / (now - last) : null);
        if (now - last > 800) {
          last = now;
          lastBytes = got;
        }
      });
      await pipeline(rs, out);
      out = null;
      return { bytes: got, totalBytes: total, url: candidate };
    } catch (e) {
      lastError = e;
      try { if (out) out.destroy(); } catch { /* ignore */ }
      try { fs.rmSync(dest, { force: true }); } catch { /* ignore */ }
      onProgress(0, 0, null);
    }
  }
  throw new Error('下载失败（GitHub 与镜像都不可用）：' + (lastError?.message || 'unknown'));
}

function extract(zip, dest) {
  ensureDir(dest);
  if (process.platform === 'win32') {
    const ps = `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`;
    const r = spawnSync(powershellExe(), ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 180000, encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error('解压失败：' + String(r.stderr || r.stdout || '').slice(0, 300));
  } else {
    const r = spawnSync('tar', ['-xf', zip, '-C', dest], { timeout: 180000 });
    if (r.status !== 0) throw new Error('解压失败：tar exit ' + r.status);
  }
}

export async function downloadRuntime(cfg, backend) {
  if (runtimeJob && (runtimeJob.status === 'running' || runtimeJob.status === 'resolving')) return runtimeJobInfo();
  runtimeJob = { status: 'resolving', percent: 0, bytes: 0, totalBytes: 0, bytesPerSec: 0, error: null, backend, version: '' };
  (async () => {
    try {
      const rel = await latestRelease();
      const { mainRe, cudartRe } = pickAssets(rel.tag, backend);
      const main = rel.assets.find((a) => mainRe.test(a.name));
      if (!main) throw new Error(`这个 release 没有 ${backend} 的预编译包（${rel.tag}）`);
      runtimeJob.version = rel.tag;
      runtimeJob.totalBytes = main.size;
      runtimeJob.status = 'running';
      const tagDir = path.join(RUNTIME_DIR, rel.tag + '-' + backend);
      ensureDir(tagDir);
      const zip = path.join(RUNTIME_ROOT, 'downloads', main.name);
      await downloadFile(main.browser_download_url, zip, (got, total, speed) => {
        runtimeJob.bytes = got;
        runtimeJob.totalBytes = total || main.size || 0;
        runtimeJob.percent = runtimeJob.totalBytes ? Math.min(99, Math.round((got / runtimeJob.totalBytes) * 100)) : 0;
        if (speed) runtimeJob.bytesPerSec = Math.round(speed);
      });
      extract(zip, tagDir);
      if (cudartRe) {
        const cudart = rel.assets.find((a) => cudartRe.test(a.name));
        if (cudart) {
          const czip = path.join(RUNTIME_ROOT, 'downloads', cudart.name);
          await downloadFile(cudart.browser_download_url, czip, () => {});
          extract(czip, tagDir);
        }
      }
      const exe = findExeIn(tagDir, 4);
      if (!exe) throw new Error('解压后没找到 llama-server，可改用手动指定路径');
      runtimeJob.percent = 100;
      runtimeJob.status = 'done';
      patchConfig({ runtime: { path: exe, version: rel.tag, build: backend } });
      runtimeDetectCache = { at: 0, path: '', info: null };
      try {
        fs.rmSync(zip, { force: true });
      } catch {
        /* ignore */
      }
    } catch (e) {
      runtimeJob.status = 'error';
      runtimeJob.error = e.message;
    }
  })();
  return runtimeJobInfo();
}

async function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    // 不能只测 127.0.0.1：API 服务绑定 0.0.0.0 时，Windows 仍允许另一个
    // 进程绑定 127.0.0.1 同端口，会把聊天请求发给 API 服务（报 API Key 无效）。
    srv.listen(port, '0.0.0.0');
  });
}

function splitArgs(text) {
  const s = String(text || '').trim();
  if (!s) return [];
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

export function baseUrl(port) {
  return `http://127.0.0.1:${port}`;
}

export function apiBase(port) {
  return `${baseUrl(port)}/v1`;
}

async function health(port, timeoutMs = 2500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl(port)}/health`, { signal: ctrl.signal });
    if (!res.ok) return { ok: false, status: res.status };
    const j = await res.json().catch(() => ({}));
    return { ok: j.status === 'ok' || j.status === 'ready', status: j.status || 'ok' };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

export async function healthCheck(port, timeoutMs = 2000) {
  if (!port) return { ok: false };
  return health(port, timeoutMs);
}

/**
 * 首次真实请求会触发 Vulkan 计算图编译，表现为“首 token 要等 2~3 秒”。
 * 服务 ready 后先发一个 1-token 的空请求，把图编译提前吃掉；失败不影响服务。
 */
export async function warmupServer(port, cfg, timeoutMs = 8000) {
  if (!port) return { ok: false };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl(port)}/completion`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${cfg.apiKey || 'llm-local'}`,
      },
      body: JSON.stringify({
        prompt: 'warmup',
        n_predict: 1,
        temperature: 0,
        ignore_eos: true,
        cache_prompt: false,
        stream: false,
      }),
      signal: ctrl.signal,
    });
    return { ok: res.ok, status: res.status };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

const WARMUP_CACHE = path.join(DATA_DIR, 'warmup-cache.json');
function warmupKey(cfg) {
  return String(server.modelPath || '') + '|' + String(server.backend || cfg.runtime?.backend || '') + '|' + String(server.ctx || 0);
}
async function warmupOnce(port, cfg) {
  if (!port || warmedPorts.has(port)) return;
  const key = warmupKey(cfg);
  try {
    const c = JSON.parse(fs.readFileSync(WARMUP_CACHE, 'utf8'));
    if (c && c[key] && Date.now() - Number(c[key].at || 0) < 30 * 60 * 1000) {
      warmedPorts.add(port);
      return;
    }
  } catch { /* ignore */ }
  warmedPorts.add(port);
  const warm = await warmupServer(port, cfg);
  if (!warm.ok) warmedPorts.delete(port);
  else {
    try {
      let c = {};
      try { c = JSON.parse(fs.readFileSync(WARMUP_CACHE, 'utf8')) || {}; } catch { /* ignore */ }
      c[key] = { at: Date.now(), ms: warm.ms || 0 };
      writeJsonAtomicSync(WARMUP_CACHE, c);
    } catch { /* ignore */ }
  }
}

function pushLog(line) {
  const s = String(line).replace(/\x1b\[[0-9;]*m/g, '').trimEnd();
  if (!s) return;
  server.logTail.push(s);
  if (server.logTail.length > 200) server.logTail.shift();
}

async function waitReady(port, timeoutSec, candidate = server) {
  const started = Date.now();
  const deadline = started + timeoutSec * 1000;
  const cfg = loadConfig();
  candidate.status = 'starting';
  let nextPropsAt = 0;
  while (Date.now() < deadline) {
    if (candidate.status === 'error' || candidate.status === 'stopped') return false;
    const h = candidate.engine === 'diskinfer'
      ? await diskReady(port, 1800)
      : await health(port, 1800);
    // B1-009：端口能连、/health 通过还不够；llama.cpp 必须 /props 成功且
    // total_slots > 0 才算就绪，避免“端口通了但请求 503”。
    if (h.ok && candidate.engine !== 'diskinfer') {
      if (Date.now() >= nextPropsAt) {
        const probe = await probeLlamaServer({
          port,
          apiKey: cfg.apiKey,
          modelId: candidate.modelId,
          modelPath: candidate.modelPath,
          baseCapabilities: candidate.capabilities || {},
          useCache: false,
          timeoutMs: 1800,
        }).catch((e) => ({ ok: false, reason: 'network', error: e?.message || 'probe failed', totalSlots: 0 }));
        const slots = Number(probe.totalSlots) || 0;
        if (probe.ok && slots > 0) {
          candidate.readiness = {
            state: 'ready',
            at: new Date().toISOString(),
            source: '/props',
            totalSlots: slots,
            nCtx: Number(probe.nCtx) || 0,
          };
          candidate.probe = probe;
          return true;
        }
        candidate.readiness = {
          state: 'starting',
          at: new Date().toISOString(),
          source: '/props',
          reason: probe.reason || (probe.ok ? 'total_slots=0' : 'probe-failed'),
        };
        nextPropsAt = Date.now() + 1000;
      }
    } else if (h.ok) {
      candidate.readiness = { state: 'ready', at: new Date().toISOString(), source: 'diskinfer', totalSlots: 1 };
      return true;
    }
    // 前 15 秒用 250ms 快探，模型一就绪就立刻返回；之后退到 1s，避免长时间空转。
    const age = Date.now() - started;
    await new Promise((r) => setTimeout(r, age < 15000 ? 250 : 1000));
  }
  candidate.readiness = {
    state: 'starting',
    at: new Date().toISOString(),
    source: '/props',
    reason: 'timeout',
  };
  return false;
}

function physicalThreads() {
  // 逻辑核的一半最接近物理核（SMT 机器）；没有超线程的机器也至少给 2 个。
  return Math.max(2, Math.min(16, Math.floor(os.cpus().length / 2) || 2));
}

/**
 * 自动挑一个“草稿模型”做投机解码：小模型先猜 8 个 token，大模型一次验证。
 * 只对实测词表/模板兼容的组合自动开启，其他模型保持原样，避免加载失败。
 */
function resolveDraftModel(cfg, model) {
  if (cfg.runtime.speculative === false) return '';
  // P1：实测结论要参与决策；没有正收益的组合不再自动挂草稿。
  let rows = [];
  try {
    const spec = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'spec-bench.json'), 'utf8'));
    rows = Array.isArray(spec.rows) ? spec.rows : [];
  } catch { /* ignore */ }
  const modelKey = String(model?.modelId || model?.name || path.basename(String(model?.path || ''))).toLowerCase();
  const specHit = rows.find((r) => {
    const key = String(r?.key || '').toLowerCase();
    return key && (key.includes(modelKey) || modelKey.includes(key.split('|')[0]));
  });
  if (specHit && specHit.disabled === true) return '';
  if (specHit && Number.isFinite(Number(specHit.gainPct)) && Number(specHit.gainPct) <= 0) return '';
  const explicit = String(cfg.runtime.draftModel || '').trim();
  if (explicit) {
    try { if (fs.statSync(explicit).isFile()) return explicit; } catch { /* ignore */ }
  }
  const name = path.basename(String(model?.path || '')).toLowerCase();
  const candidates = [
    path.join(String(cfg.modelsDir || ''), 'qwen3.5-0.8b', 'Q4_K_M', 'Qwen3.5-0.8B-Q4_K_M.gguf'),
  ];
  for (const file of candidates) {
    try { if (fs.statSync(file).isFile()) return file; } catch { /* ignore */ }
  }
  if (cfg.lab?.specAutoPair === false) return '';
  // N2：同家族自动配对——只接受同系列、体积明显更小的 GGUF，避免词表不兼容。
  const family = name.match(/^(qwen\d(?:\.\d)?|llama-\d(?:\.\d)?|gemma-\d|deepseek-[a-z0-9]+|glm-\d)/)?.[1] || '';
  if (!family) return '';
  const root = String(cfg.modelsDir || '');
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 3 || found.length > 200) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (/\.gguf$/i.test(e.name) && !/mmproj|imatrix|mtp|dspark|projector/i.test(e.name)) {
        try {
          const base = e.name.toLowerCase();
          if (!base.startsWith(family)) continue;
          const st = fs.statSync(full);
          found.push({ full, size: st.size });
        } catch { /* ignore */ }
      }
    }
  };
  walk(root, 0);
  const currentSize = Number(model?.bytes) || 0;
  const pool = found.filter((x) => path.resolve(x.full) !== path.resolve(String(model?.path || '')) && (!currentSize || x.size < currentSize * 0.75));
  if (!pool.length) return '';
  pool.sort((a, b) => a.size - b.size);
  return pool[0].full;
}

/** 用户在模型菜单里为某个本地模型选定的上下文；未选过返回 0（走自动）。 */
export function selectedContext(cfg, model) {
  const id = String(model?.modelId || '');
  const raw = id ? Number((cfg.runtime?.modelContexts || {})[id]) : 0;
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  const native = Number(model?.contextLength) || modelContextLength(model?.firstGguf || model?.path || '');
  return native > 0 ? Math.min(raw, native) : raw;
}

function resolveKvCache(cfg, modelPath, ctx, opts = {}) {
  const preferred = String(opts.cacheType || '').toLowerCase();
  if (['f16', 'q8_0', 'q4_0', 'q5_1', 'q5_0', 'q4_1'].includes(preferred)) return preferred;
  const raw = String(cfg.runtime.kvCache || 'auto').toLowerCase();
  if (raw !== 'auto') return raw;
  try {
    const modelGB = modelBytes(modelPath) / 1073741824;
    const vramGB = Number(opts.vramGB) || 0;
    // 2GB 级弱显存：64K f16 KV 就要 0.8GB，2B 权重 + KV 会直接 OOM；
    // 改用 q4_0 KV，Qwen3.8 2B 64K 实测能全量进 2GB 显存，23 tok/s。
    if (vramGB > 0 && vramGB <= 4 && modelGB <= 4 && Number(ctx) <= 131072) return 'q4_0';
    // 大显存或较短上下文：2B 在 64K 上下文下 f16 KV 实测 8.6 → 9.8 tok/s；
    // 0.8B 的 256K 上下文改用 f16 会翻倍 KV 带宽，实测反而掉到 18，所以保留 q4_0。
    return modelGB <= 4 && Number(ctx) <= 131072 ? 'f16' : 'q4_0';
  } catch {
    return 'q4_0';
  }
}

/** KV 槽根目录：buildArgs、列表、恢复、清空、LRU 全部共用这一处。 */
export function kvDirOf(cfg = loadConfig()) {
  const raw = cfg?.lab?.kvDiskDir;
  return raw ? path.resolve(String(raw)) : path.join(DATA_DIR, 'kv-cache');
}

export function kvCapBytes(cfg = loadConfig()) {
  const gb = Number(cfg?.lab?.kvDiskCapGB);
  return (Number.isFinite(gb) && gb > 0 ? gb : 2) * 1024 * 1024 * 1024;
}

function safeKvPart(value) {
  return String(value || 'model').replace(/[^\w.-]+/g, '_').slice(0, 80) || 'model';
}

/** 每个模型一个子目录，避免跨模型 restore 到无意义的 KV。 */
export function kvModelDirOf(cfg, modelId) {
  return path.join(kvDirOf(cfg), safeKvPart(modelId));
}

function kvFilesUnder(root) {
  const out = [];
  const walk = (dir, model) => {
    let rows = [];
    try { rows = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of rows) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p, model || e.name); continue; }
      if (!e.isFile() || !/\.(bin|gguf|slot)$/i.test(e.name)) continue;
      try {
        const st = fs.statSync(p);
        out.push({ path: p, name: e.name, model, bytes: st.size, at: st.mtimeMs });
      } catch { /* ignore */ }
    }
  };
  walk(root, '');
  return out;
}

/** KV 磁盘缓存按配置上限（默认 2GB）做 LRU 清理；子目录一起算。 */
function pruneKvCache(dir) {
  const cfg = loadConfig();
  const cap = kvCapBytes(cfg);
  try {
    const files = kvFilesUnder(dir).sort((a, b) => b.at - a.at);
    let total = files.reduce((s, f) => s + f.bytes, 0);
    for (const f of files) {
      if (total <= cap) break;
      try { fs.rmSync(f.path, { force: true }); total -= f.bytes; } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

export function kvSlotsStatus() {
  const cfg = loadConfig();
  const dir = kvDirOf(cfg);
  const cap = kvCapBytes(cfg);
  const all = kvFilesUnder(dir).sort((a, b) => b.at - a.at);
  const total = all.reduce((s, f) => s + f.bytes, 0);
  return {
    dir,
    enabled: Boolean(cfg.lab?.kvDisk !== false),
    files: all.slice(0, 50).map((f) => ({
      name: f.name,
      path: f.path,
      model: f.model || 'legacy',
      bytes: f.bytes,
      at: new Date(f.at).toISOString(),
    })),
    count: all.length,
    filesTotal: all.length,
    hasMore: all.length > 50,
    totalBytes: total,
    capBytes: cap,
    overCap: total > cap,
  };
}

export async function restoreKvSlotManual(name, modelId = '') {
  const cfg = loadConfig();
  const dir = modelId ? kvModelDirOf(cfg, modelId) : kvDirOf(cfg);
  const base = path.basename(String(name || ''));
  if (!/\.(bin|gguf|slot)$/i.test(base)) throw new Error('slot 文件名不合法');
  const file = path.join(dir, base);
  if (!fs.existsSync(file)) throw new Error('槽位文件不存在：' + base);
  const st = serverStatus();
  if (st.status !== 'running' || !st.port) throw new Error('文本服务没有运行，先启动模型再恢复槽位');
  const expectModel = String(modelId || st.modelId || '');
  if (expectModel && st.modelId && expectModel !== st.modelId) throw new Error('槽位不属于当前运行模型');
  const ok = await restoreKvSlot(st.port, cfg.apiKey, dir, base);
  return { ok, name: base, port: st.port, modelId: expectModel };
}

export function clearKvSlots() {
  const cfg = loadConfig();
  const dir = kvDirOf(cfg);
  let removed = 0;
  for (const f of kvFilesUnder(dir)) {
    try { fs.rmSync(f.path, { force: true }); removed += 1; } catch { /* ignore */ }
  }
  return { ok: true, removed, dir };
}

async function restoreKvSlot(port, apiKey, dir, preferName = '') {
  try {
    const base = `http://127.0.0.1:${port}`;
    const headers = { authorization: `Bearer ${apiKey || 'llm-local'}` };
    const slots = await fetch(base + '/slots', { headers, signal: AbortSignal.timeout(2000) });
    if (!slots.ok) return false;
    const list = await slots.json().catch(() => null);
    if (!Array.isArray(list) || !list.length) return false;
    const files = fs.readdirSync(dir).filter((n) => /\.(bin|gguf|slot)$/i.test(n))
      .map((n) => ({ n, at: fs.statSync(path.join(dir, n)).mtimeMs }))
      .sort((a, b) => b.at - a.at);
    if (preferName) {
      const hit = files.find((f) => f.n === preferName);
      if (hit) files.splice(0, files.length, hit);
    }
    if (!files.length) return false;
    const slotId = Number(list[0]?.id ?? list[0]?.slot_id ?? 0) || 0;
    const r = await fetch(`${base}/slots/${slotId}?action=restore&filename=${encodeURIComponent(files[0].n)}`, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(5000),
    });
    return Boolean(r.ok);
  } catch {
    return false;
  }
}

function findMmproj(modelPath, cfg) {
  if (!modelPath || cfg?.runtime?.mmproj === false) return '';
  const dir = path.dirname(String(modelPath));
  // 2.2 起投影文件放 <family>/mmproj.gguf（同家族各量化档共享）；
  // 旧布局在量化目录内，两个位置都要兼容。
  for (const root of [dir, path.dirname(dir)]) {
    const direct = path.join(root, 'mmproj.gguf');
    try { if (fs.statSync(direct).isFile()) return direct; } catch { /* ignore */ }
    try {
      const files = fs.readdirSync(root).filter((n) => /mmproj.*\.gguf$/i.test(n));
      if (files.length) return path.join(root, files[0]);
    } catch {
      /* ignore */
    }
  }
  return '';
}

// server.json 会用于面板回显；启动参数里的鉴权值不能落盘成明文。
function redactLaunchArgs(args) {
  const out = [];
  for (let i = 0; i < (args || []).length; i += 1) {
    const a = String(args[i]);
    if (a === '--api-key' || a === '--hf-token' || a === '--token') { out.push(a, '***'); i += 1; continue; }
    if (/^--(?:api-key|hf-token|token)=/i.test(a)) { out.push(a.split('=')[0] + '=***'); continue; }
    out.push(a);
  }
  return out;
}

function buildArgs(cfg, model, port, opts, threads, alias, threadsBatch = threads) {
  const fitOn = opts.fit?.mode === 'on';
  const args = [
    '-m', model.path,
    '--host', '127.0.0.1',
    '--port', String(port),
    '-t', String(threads),
    '--threads-batch', String(threadsBatch),
    '--alias', alias,
    '--api-key', cfg.apiKey || 'llm-local',
    '--jinja',
    '--reasoning-format', 'deepseek',
  ];
  // W2-D2：并发槽位由 parallel 策略决定；手工 --parallel 时不重复追加。
  const parallelPlan = opts.parallel || { parallel: 1, source: 'default', kvUnified: false, args: [] };
  args.push(...parallelArgs(parallelPlan));
  // W2-D3：滑窗模型（Spark 系）默认保留 8 个上下文检查点；普通模型不追加。
  const checkpointPlan = opts.checkpoints || { checkpoints: 0, source: 'default', args: [] };
  args.push(...checkpointArgs(checkpointPlan));
  // fit on 时由 llama.cpp 自己决定 ctx 与 offload 层数；再传 -c/-ngl 会变成两套逻辑打架。
  if (!fitOn) args.push('-c', String(opts.ctx));
  if (Array.isArray(opts.fit?.args) && opts.fit.args.length) args.push(...opts.fit.args);
  const ngl = Number(opts.ngl);
  if (!fitOn && Number.isFinite(ngl) && ngl >= 0) args.push('-ngl', String(ngl));
  const fa = cfg.runtime.flashAttn || 'auto';
  if (fa !== 'auto') args.push('--flash-attn', fa);
  else args.push('--flash-attn', 'auto');
  const kv = resolveKvCache(cfg, model.path, opts.ctx, { vramGB: Number(opts.vramGB) || 0, cacheType: opts.cacheType });
  if (kv !== 'f16') args.push('--cache-type-k', kv, '--cache-type-v', kv);
  // P1：同目录 mmproj.gguf 是视觉投影，只有确认存在才传；文本模型不受影响。
  const mmproj = findMmproj(model.path, cfg);
  if (mmproj) {
    args.push('--mmproj', mmproj);
    opts._mmproj = mmproj;
  }
  const batch = Number(cfg.runtime.batch) || 1024;
  const ubatch = Number(cfg.runtime.ubatch) || 512;
  args.push('-b', String(batch), '-ub', String(ubatch));
  // 打开 /metrics，供网关 /metrics 代理；没有这个开关时服务端返回 501。
  args.push('--metrics');
  // 多轮对话把已算过的 KV 前缀复用起来；chunk 太小反而增加查找开销，256 是这几档小模型的折中。
  // BUG-10：b12606 在量化 KV（q4_0/q8_0 等）+ Vulkan 下明确禁用 cache_reuse，
  // 传了只会让人误以为生效。只有 f16/f32 KV 才追加；跳过的原因带回状态面板。
  const cacheReuse = Number(cfg.runtime.cacheReuse ?? 256);
  const cacheReuseSupported = cacheReuseSupportedKv(kv);
  if (Number.isFinite(cacheReuse) && cacheReuse > 0) {
    if (cacheReuseSupported) args.push('--cache-reuse', String(Math.floor(cacheReuse)));
    else {
      opts._notes = Array.isArray(opts._notes) ? opts._notes : [];
      opts._notes.push(`当前 KV 缓存为 ${kv}，llama.cpp 会禁用 --cache-reuse；已跳过该参数（prefill 吞吐约 137–176 tok/s）`);
    }
  }
  // 限制 host 端 prompt cache 上限，避免长上下文时又悄悄吃掉几百 MB～几 GB 内存。
  const cacheRam = Number(cfg.runtime.cacheRam ?? 512);
  if (Number.isFinite(cacheRam) && cacheRam > 0) args.push('--cache-ram', String(Math.floor(cacheRam)));
  if (!cfg.runtime.mmap) args.push('--no-mmap');
  if (cfg.runtime.mlock) args.push('--mlock');
  if (cfg.runtime.warmup === false) args.push('--no-warmup');
  // N3：把空闲 slot 的 KV 前缀落到磁盘；build 12606 支持 --slot-save-path。
  if (cfg.lab?.kvDisk !== false) {
    const kvDir = kvModelDirOf(cfg, model.modelId || alias);
    try {
      ensureDir(kvDir);
      args.push('--slot-save-path', kvDir, '--cache-idle-slots');
      opts._kvDir = kvDir;
    } catch { /* 目录不可写时不阻断启动 */ }
  }
  const effort = String(cfg.runtime.reasoningEffort || 'default');
  if (effort !== 'default') args.push('--reasoning-effort', effort);
  if (effort === 'off') args.push('--reasoning', 'off');
  args.push(...safeExtraArgs(cfg.runtime.extraArgs));
  return args;
}

/** llama.cpp 的 --cache-reuse 需要未量化的 K/V；量化 KV 下会直接被禁用。 */
export function cacheReuseSupportedKv(kv = 'f16') {
  const t = String(kv || '').toLowerCase();
  return t === 'f16' || t === 'f32';
}

// 用户 extraArgs 只能做“增量调参”，不能覆盖插件自己算好的监听地址、鉴权、模型路径与别名。
const PROTECTED_ARGS = new Set(['--host', '--port', '--api-key', '-m', '--model', '--path', '--alias', '--model-url', '--chat-template-file']);
function safeExtraArgs(value) {
  const tokens = splitArgs(value);
  const out = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = String(tokens[i] || '');
    const flag = t.split('=')[0];
    if (PROTECTED_ARGS.has(flag) || [...PROTECTED_ARGS].some((p) => t.startsWith(p + '='))) {
      // 带值的写法把紧随其后的值一起丢掉，避免留下裸参数被当成位置参数。
      if (!t.includes('=') && i + 1 < tokens.length && !String(tokens[i + 1]).startsWith('-')) i += 1;
      continue;
    }
    out.push(t);
  }
  return out;
}

/** 服务器日志只保留最近 20 个 / 总计 30MB，避免长期运行堆出几百个文件。 */
function pruneServerLogs() {
  try {
    const dir = logDir();
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const rows = fs.readdirSync(dir)
      .filter((n) => /^server-.*\.log$/.test(n))
      .map((n) => {
        const file = path.join(dir, n);
        try {
          const st = fs.statSync(file);
          return { file, at: st.mtimeMs, size: st.size };
        } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.at - a.at);
    let total = 0;
    const keep = [];
    for (const row of rows) {
      if (keep.length < 20 && (row.at >= cutoff || keep.length < 5)) {
        keep.push(row);
        total += row.size;
      } else {
        try { fs.rmSync(row.file, { force: true }); } catch { /* ignore */ }
      }
    }
    while (total > 30 * 1024 * 1024 && keep.length > 5) {
      const row = keep.pop();
      total -= row.size;
      try { fs.rmSync(row.file, { force: true }); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

function readTail(file, bytes = 16 * 1024) {
  let fd = null;
  try {
    const st = fs.statSync(file);
    const start = Math.max(0, st.size - bytes);
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(Math.min(bytes, st.size));
    fs.readSync(fd, buf, 0, buf.length, start);
    return buf.toString('utf8');
  } catch {
    return '';
  } finally {
    try { if (fd != null) fs.closeSync(fd); } catch { /* ignore */ }
  }
}

/** Stratum 分支：OpenAI 兼容服务 + 分层 GGUF；没有 /props，也没有 llama 的 fit/checkpoints。 */
async function startStratumServer(cfg, model, opts = {}) {
  if (!model || !model.path || !fs.existsSync(model.path)) throw new Error('模型文件不存在：' + (model?.path || '(空)'));
  const rt = detectStratum(cfg);
  if (!rt.installed) {
    throw new Error('还没找到 Stratum：在面板「运行引擎」里填写 stratum-server.exe 路径，或把构建产物放到 assets/runtime/stratum/win-x64');
  }
  const previous = (server.status === 'running' || server.status === 'starting' || server.status === 'loading') ? server : null;
  if (previous) await stopServerInner();

  let port = Number(opts.port || cfg.runtime?.port || 18080);
  const reserved = new Set([
    18081, 18082,
    Number(cfg.gateway?.port) || 0,
    Number(cfg.apiService?.port) || 0,
  ].filter(Boolean));
  let chosen = 0;
  for (let i = 0; i < 21; i += 1) {
    if (!reserved.has(port + i) && await portFree(port + i)) { chosen = port + i; break; }
  }
  if (!chosen) throw new Error(`端口 ${port}~${port + 20} 都被占用了`);
  port = chosen;

  const nativeCtx = Number(model.contextLength || model.nativeContextLength || model.ctx) || 0;
  let ctx = Number(opts.ctx)
    || Number((cfg.runtime?.modelSettings || {})[model.modelId]?.ctx)
    || Number(cfg.runtime?.ctx)
    || 4096;
  if (nativeCtx > 0) ctx = Math.min(ctx, nativeCtx);
  ctx = Math.max(512, Math.min(1048576, Math.round(ctx)));
  const parallel = Math.max(1, Math.min(8, Math.round(Number(cfg.runtime?.parallel) || 1)));
  const spec = Boolean(cfg.runtime?.speculative);
  const alias = String(opts.alias || model.modelId || model.name || path.basename(model.path, '.gguf'));
  const args = buildStratumArgs({ modelPath: model.path, port, ctx, parallel, spec, cfg });

  ensureDir(logDir());
  pruneServerLogs();
  const logFile = path.join(logDir(), `stratum-${Date.now()}.log`);
  const out = fs.createWriteStream(logFile, { flags: 'a' });
  out.write(`# ${new Date().toISOString()}\n# ${rt.exe} ${args.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}\n`);

  const candidate = attachServerState({
    status: 'starting',
    port,
    modelPath: model.path,
    modelName: alias,
    modelId: model.modelId || '',
    paramsB: modelParamsB(model),
    specType: spec ? 'ngram-mod' : 'off',
    args: [...args],
    pid: null,
    startedAt: Date.now(),
    error: null,
    logTail: [],
    adopted: false,
    ctx,
    ctxSource: 'startup',
    ctxRequested: ctx,
    ctxReason: 'stratum-no-props',
    ctxAdjusted: false,
    nativeContextLength: nativeCtx || null,
    ngl: null,
    tierPlan: null,
    fit: null,
    fitSource: '',
    memory: summarizeMemory(null),
    parallel,
    parallelRequested: parallel,
    parallelPlan: null,
    parallelSource: 'config',
    totalSlots: parallel,
    checkpoints: null,
    checkpointsRequested: null,
    checkpointPlan: null,
    checkpointSource: '',
    slidingWindow: null,
    threads: Number(cfg.runtime?.threads) || null,
    backend: 'stratum',
    engine: 'stratum',
    engineLabel: stratumLabel(),
    reasoningEffort: cfg.runtime?.reasoningEffort || 'default',
    logFile,
    kvDir: '',
    mmproj: '',
    exe: rt.exe,
    diskStream: false,
    params: {
      engine: 'stratum',
      engineLabel: stratumLabel(),
      ctx,
      parallel,
      spec,
      kvCache: cfg.runtime?.kvCache || 'auto',
    },
  }, 'candidate');

  const child = spawn(rt.exe, args, {
    cwd: rt.dir,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: stratumEnv(rt),
  });
  candidate.pid = child.pid || null;
  server = candidate;
  proc = child;
  const wire = (stream, tag) => {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      out.write(chunk);
      for (const line of chunk.split(/\r?\n/)) if (line.trim()) pushLog(tag + line);
    });
  };
  wire(child.stdout, '');
  wire(child.stderr, '');
  child.on('error', (e) => {
    candidate.status = 'error';
    candidate.error = 'Stratum 启动失败：' + e.message;
    pushLog('spawn error: ' + e.message);
  });
  child.on('exit', (code, signal) => {
    pushLog(`Stratum 退出 code=${code} signal=${signal || ''} port=${port}`);
    if (candidate.status === 'starting' || candidate.status === 'running') {
      candidate.status = 'error';
      candidate.error = `Stratum 退出（code ${code}）`;
    }
    if (proc === child) proc = null;
  });

  const timeoutSec = Number(opts.timeoutSec || cfg.runtime?.timeoutSec) || 120;
  const deadline = Date.now() + timeoutSec * 1000;
  let ready = null;
  while (Date.now() < deadline) {
    if (candidate.status === 'error') break;
    const r = await stratumReady(port, 1500);
    if (r.ok) { ready = r; break; }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  if (!ready) {
    killChild(child);
    const tail = readTail(logFile, 16 * 1024);
    candidate.status = 'error';
    candidate.error = `Stratum 在 ${timeoutSec} 秒内没有就绪`;
    throw new Error(candidate.error + (tail ? '：' + tail.slice(-300) : ''));
  }

  const probed = await probeStratum({
    port,
    modelId: model.modelId,
    modelPath: model.path,
    baseCapabilities: model.capabilities || {},
    timeoutMs: 2500,
  }).catch(() => null);
  candidate.status = 'running';
  candidate.pid = child.pid || null;
  candidate.startedAt = candidate.startedAt || Date.now();
  candidate.totalSlots = Number(ready.slots) || Number(probed?.totalSlots) || parallel;
  candidate.parallel = candidate.totalSlots;
  candidate.readiness = { state: 'ready', at: new Date().toISOString(), source: '/health', totalSlots: candidate.totalSlots, nCtx: ctx };
  candidate.probe = probed;
  candidate.probeSource = probed?.source || 'stratum';
  candidate.probeReason = probed?.reason || '';
  candidate.buildInfo = probed?.buildInfo || stratumLabel();
  candidate.capabilities = probed?.capabilities || {
    engine: 'stratum', source: 'stratum', supportsTools: false, toolPolicy: 'text-bridge', bridge: 'text-json',
  };
  candidate.supportsTools = false;
  candidate.logTail = (candidate.logTail || []).slice(-20);
  pushLog(`Stratum 就绪：${ready.model || alias} · ${candidate.totalSlots} 槽 · ctx ${ctx}`);
  out.write(`# ready ${new Date().toISOString()} model=${ready.model || alias} slots=${candidate.totalSlots} ctx=${ctx}\n`);

  try {
    writeJsonAtomicSync(SERVER_FILE, {
      pid: candidate.pid,
      port,
      modelPath: candidate.modelPath,
      modelName: candidate.modelName,
      modelId: candidate.modelId,
      apiKey: cfg.apiKey,
      startedAt: candidate.startedAt,
      exe: rt.exe,
      engine: 'stratum',
      engineLabel: stratumLabel(),
      ctx,
      ctxSource: 'startup',
      ctxRequested: ctx,
      ctxReason: 'stratum-no-props',
      nativeContextLength: nativeCtx || null,
      args: redactLaunchArgs(candidate.args),
      parallel: candidate.parallel,
      parallelRequested: parallel,
      totalSlots: candidate.totalSlots,
      specType: candidate.specType,
      supportsTools: false,
      capabilities: candidate.capabilities,
      buildInfo: candidate.buildInfo,
      backend: 'stratum',
      threads: candidate.threads,
      hotPid: null,
      hotPort: null,
    });
  } catch { /* ignore */ }
  return candidate;
}

async function startServerInner(cfg, model, opts = {}) {
  // 配置里显式选了 diskinfer / stratum 时优先于目录的 engineHint；
  // 配置仍是默认 llamacpp 时，保留超大模型的 diskinfer 自动提示。
  const configuredEngine = normalizeEngine(cfg.runtime?.engine);
  let requestedEngine = normalizeEngine(opts.engine
    || (configuredEngine !== 'llamacpp' ? configuredEngine : (model?.engineHint || configuredEngine || (model?.diskStream ? 'diskinfer' : ''))));
  // Strata 只适配少数 MoE；Qwen3.8-2B 等稠密模型在 Stratum 上既慢又会触发
  // KV 位置错乱，自动回退 llama.cpp，避免用户看到“深度求索中”几分钟或 500。
  if (requestedEngine === 'stratum' && !stratumSupportsModel(model)) {
    pushLog('Stratum 不适配当前模型（' + (model?.familyId || model?.name || model?.path || '未知') + '），已回退 llama.cpp');
    requestedEngine = 'llamacpp';
  }
  if (requestedEngine === 'stratum') return startStratumServer(cfg, model, opts);
  const previous = (server.status === 'running' || server.status === 'starting' || server.status === 'loading') ? server : null;
  const oldProc = proc;
  if (previous) {
    const same = server.modelPath && model?.path && path.resolve(server.modelPath) === path.resolve(model.path);
    if (same && server.status === 'running') {
      // 状态是 running 不代表进程还活着：先探一次 /health，死了就重建。
      const healthy = await health(server.port);
      if (healthy.ok) {
        // 已经热过的端口直接返回，不再用 1-token 预热阻塞模型切换。
        void warmupOnce(server.port, cfg).catch(() => {});
        return server;
      }
      pushLog('已有 server 状态为 running 但 /health 不通过，重建进程');
    }
  }
  if (!model || !model.path || !fs.existsSync(model.path)) throw new Error('模型文件不存在：' + (model?.path || '(空)'));

  // N1 扩展热池：先查额外槽位；命中就把它升为主槽，当前模型按容量降为热备。
  const extraIdx = extraHot.findIndex((x) => x?.state?.status === 'running' && model.path && path.resolve(x.state.modelPath || '') === path.resolve(model.path));
  if (extraIdx >= 0) {
    const hit = extraHot[extraIdx];
    const healthy = await health(hit.state.port);
    if (healthy.ok) {
      await retireExtra(extraIdx);
      const incoming = hit.state;
      const incomingProc = hit.proc;
      if (previous && previous.pid && previous.pid !== incoming.pid && hotKeepable(previous)) {
        if (hotServer && hotPoolCap() > 1) pushExtraHot(hotServer, hotProc);
        hotServer = previous;
        hotProc = oldProc;
        trimHotPool();
      } else if (previous && previous.pid && previous.pid !== incoming.pid) {
        void retirePid(previous.pid, previous.port).catch(() => {});
      }
      server = incoming;
      proc = incomingProc;
      try {
        writeJsonAtomicSync(SERVER_FILE, {
          pid: server.pid, port: server.port, modelPath: server.modelPath, modelName: server.modelName,
          modelId: server.modelId, apiKey: cfg.apiKey, startedAt: server.startedAt, exe: server.exe,
          ctx: server.ctx, ngl: server.ngl, tierPlan: server.tierPlan, threads: server.threads,
          args: redactLaunchArgs(server.args),
          backend: server.backend, hotPid: hotServer?.pid || null, hotPort: hotServer?.port || null,
        });
      } catch { /* ignore */ }
      return server;
    }
    await retireExtra(extraIdx);
  }

  // 热备命中：模型还在另一个端口上运行，健康就直接换回，完全跳过加载。
  if (hotServer && model.path && path.resolve(hotServer.modelPath || '') === path.resolve(model.path) && hotServer.status === 'running') {
    const healthy = await health(hotServer.port);
    if (healthy.ok) {
      const incoming = hotServer;
      const incomingProc = hotProc;
      hotServer = null;
      hotProc = null;
      if (previous && previous.pid && previous.pid !== incoming.pid) {
        if (hotKeepable(previous)) {
          // 当前模型降为新的热备，两个小模型互换，下一次切回同样免加载。
          hotServer = previous;
          hotProc = oldProc;
          trimHotPool();
        } else {
          void retirePid(previous.pid, previous.port).catch(() => {});
        }
      }
      server = incoming;
      proc = incomingProc;
      try {
        writeJsonAtomicSync(SERVER_FILE, {
          pid: server.pid, port: server.port, modelPath: server.modelPath, modelName: server.modelName,
          modelId: server.modelId, apiKey: cfg.apiKey, startedAt: server.startedAt, exe: server.exe,
          engine: server.engine || 'llamacpp', engineLabel: server.engineLabel || '',
          arenaMiB: server.arenaMiB || 0, diskMoe: Boolean(server.diskMoe),
          diskShards: server.diskShards || [], diskStream: Boolean(server.diskStream),
          hotPid: hotServer?.pid || null, hotPort: hotServer?.port || null, hotModelId: hotServer?.modelId || '',
          ctx: server.ctx, ngl: server.ngl, tierPlan: server.tierPlan, threads: server.threads,
          args: redactLaunchArgs(server.args),
          fit: server.fit || null, fitSource: server.fitSource || '', memory: server.memory || null,
          parallel: server.parallel || 1, parallelRequested: server.parallelRequested || server.parallel || 1,
          parallelPlan: server.parallelPlan || null, parallelSource: server.parallelSource || '',
          ctxCheckpoints: server.checkpoints ?? null,
          ctxCheckpointsRequested: server.checkpointsRequested ?? null,
          ctxCheckpointPlan: server.checkpointPlan || null,
          ctxCheckpointSource: server.checkpointSource || (server.checkpointPlan?.source) || '',
          slidingWindow: server.slidingWindow ?? server.checkpointPlan?.sliding ?? null,
          ctxSource: server.ctxSource || null, ctxRequested: server.ctxRequested || null,
          ctxReason: server.ctxReason || '', ctxAdjusted: Boolean(server.ctxAdjusted),
          nativeContextLength: server.nativeContextLength || null,
          backend: server.backend, reasoningEffort: server.reasoningEffort,
          buildInfo: server.buildInfo || server.probe?.buildInfo || null,
          probeSource: server.probeSource || server.probe?.source || '',
          probeReason: server.probeReason || server.probe?.reason || '',
          modalities: server.capabilities?.modalities || server.probe?.modalities || null,
          modelStatus: server.capabilities?.modelStatus || server.probe?.modelStatus || null,
          totalSlots: server.capabilities?.totalSlots || server.probe?.totalSlots || null,
          inputModalities: server.capabilities?.inputModalities || server.probe?.inputModalities || null,
        });
      } catch { /* ignore */ }
      return server;
    }
    // 热备进程已经死了，回收后继续按正常流程加载。
    await retireHot();
  }
  // 启动新模型前：容量允许就先把旧热备降级到额外槽，否则回收，避免空闲进程拖内存。
  if (hotServer) {
    if (hotKeepable(hotServer) && extraHot.length < hotPoolCap() - 1) {
      pushExtraHot(hotServer, hotProc);
      hotServer = null;
      hotProc = null;
    } else {
      await retireHot();
    }
  }
  while (extraHot.length >= hotPoolCap()) {
    const old = extraHot.pop();
    if (old?.state?.pid) void retirePid(old.state.pid, old.state.port).catch(() => {});
  }

  // 引擎二选一：llama-server（常规/GPU）或 disktui（磁盘流式，权重不常驻）。
  // 显式 opts.engine 优先；其次按模型目录的 engineHint / diskStream 自动选，
  // 最后才用全局设置。这样 23GB 的 Qwen4 不会误走 llama-server 的 mmap。
  const hinted = opts.engine || model?.engineHint || (model?.diskStream ? 'diskinfer' : '');
  const engine = normalizeEngine(hinted || cfg.runtime?.engine);
  // W2-D3：检查点只对滑窗模型有意义；GGUF 元数据在这里读一次，后面 KV/检查点共用缓存。
  const modelMeta = readGgufMeta(model.firstGguf || model.path);
  const rt = engine === 'diskinfer' ? detectDiskinfer(cfg) : detectRuntime(cfg);
  if (!rt.installed) {
    throw new Error(engine === 'diskinfer'
      ? '还没找到 diskinfer 的 disktui.exe：在面板「磁盘流式引擎」里填写路径，或把 diskinfer-desktop 放到桌面'
      : '还没装 llama.cpp 运行时：先在面板里点「下载运行时」或填写 llama-server 路径');
  }

  // 蓝绿切换：先在新端口把新模型拉起来，确认健康后再停旧进程。
  // 这样新模型加载失败时旧服务仍然可用，也不会出现“旧 server 已杀、新 server 没起来”
  // 导致 Harness 压缩请求 502 fetch failed 的窗口。
  let overlap = Boolean(previous && previous.pid);
  if (overlap) {
    try {
      const newBytes = fs.statSync(model.path).size;
      const freeBytes = os.freemem();
      // 留 1.5GB 给 KV cache / 系统；旧模型已经占着内存，这里只判断“还能不能放下新权重”。
      overlap = newBytes <= Math.max(0, freeBytes - 1.5 * 1024 ** 3);
    } catch {
      overlap = false;
    }
  }
  if (previous && !overlap) {
    await stopServerInner();
    // stopServerInner 后旧进程已死亡，不能再把它放进热备。
    if (previous.status === 'running' || previous.status === 'starting' || previous.status === 'loading') {
      transitionServer(previous, 'stopping', 'retire-before-switch');
    }
    previous.status = 'stopped';
    previous.pid = null;
  }

  const cfgPort = Number(opts.port || cfg.runtime.port || 18080);
  // 18081/18082 是网关和 API 服务的默认口；不论它们绑定 127 还是 0.0.0.0 都跳过，
  // 避免 llama-server 和 API 服务同时占 18082 后把请求打到错误的进程。
  const reservedPorts = new Set([
    18081, 18082,
    Number(cfg.gateway?.port) || 0,
    Number(cfg.apiService?.port) || 0,
    Number(previous?.port) || 0,
    Number(hotServer?.port) || 0,
  ].filter(Boolean));
  let port = cfgPort;
  for (let i = 0; i < 21; i++) {
    if (!reservedPorts.has(port + i) && await portFree(port + i)) {
      port = port + i;
      break;
    }
    if (i === 20) throw new Error(`端口 ${cfgPort}~${cfgPort + 20} 都被占用了`);
  }
  const ms = (cfg.runtime.modelSettings && cfg.runtime.modelSettings[model.modelId]) || {};
  const threads = Number(ms.threads) || Number(cfg.runtime.threads) || physicalThreads();
  // 磁盘流式不用 recommendedContext 的“内存能放多少权重”算法：权重根本不在内存里。
  // 它的上限由 diskMaxCtx（默认 64K）和模型原生窗口共同决定，再让用户选择值兜底。
  const autoCtx = engine === 'diskinfer'
    ? diskContextCap(cfg, model)
    : await recommendedContext(cfg, model);
  const arenaMiB = engine === 'diskinfer' ? diskArenaMiB(cfg, model) : 0;
  const requestedCtx = Number(opts.ctx);
  const chosenCtx = Number(ms.ctx) > 0 ? Number(ms.ctx) : (selectedContext(cfg, model) || (requestedCtx > 0 ? requestedCtx : 0));
  // 用户按模型选定的上下文优先；API 传值只在没有用户选择时兜底。两者都只是上限，仍不能超过本机内存能承受的自动值。
  let ctx = chosenCtx > 0 ? Math.min(chosenCtx, autoCtx) : autoCtx;
  // diskinfer 的权重不在内存里，但 KV 仍在 RAM；Qwen4 64K f16 KV 可能 6–13GB，
  // 16GB 机器上不能只看 diskMaxCtx。按 GGUF 元数据估 KV，超预算就逐档下调。
  let diskKvGB = 0;
  let diskKvBefore = 0;
  let diskKvBudget = 0;
  let diskCtxClamped = false;
  if (engine === 'diskinfer') {
    const meta = readGgufMeta(model.firstGguf || model.path);
    const budgetGB = Math.max(1, os.totalmem() / 1073741824 - arenaMiB / 1024 - 3);
    diskKvBudget = budgetGB;
    diskKvBefore = gbOf(estimateKvBytes(meta, ctx, 'f16'));
    diskKvGB = diskKvBefore;
    while (ctx > 4096 && diskKvGB > budgetGB) {
      ctx = Math.max(4096, Math.floor(ctx / 2));
      diskKvGB = gbOf(estimateKvBytes(meta, ctx, 'f16'));
      diskCtxClamped = true;
    }
  }
  // v0.8 的三档显存方案不能只停在面板上：lean/balanced 要真的收上下文，
  // 否则用户选了“省显存”仍会按 256K 启动，KV 直接把小显存吃满。
  const supplyProfile = String(cfg.supply?.profile || 'auto');
  if (supplyProfile === 'lean') ctx = Math.min(ctx, 16384);
  else if (supplyProfile === 'balanced') ctx = Math.min(ctx, 65536);
  else if (supplyProfile === 'quality') ctx = Math.min(ctx, 131072);
  const plan = engine === 'diskinfer'
    ? {
        ngl: 0,
        blockCount: 0,
        gpuGB: 0,
        kvGB: diskKvGB,
        modelGB: Number(model.gb) || 0,
        ramNeedGB: 0,
        diskBacked: true,
        backend: 'diskinfer',
        mode: 'disk-stream',
        note: '权重留在硬盘；按计算图节点读入 arena，常驻内存只有 arena + KV/状态，不走 mmap 换页。'
          + (diskCtxClamped ? `；KV ${diskKvBefore}GB 超出 ${Math.round(diskKvBudget * 10) / 10}GB 预算，上下文已下调到 ${ctx}。` : ''),
      }
    : await computeTierPlan({ ...cfg, runtime: { ...cfg.runtime, build: rt.build } }, model, ctx);
  let ngl = engine === 'diskinfer' ? 0 : Number(Number.isFinite(Number(ms.ngl)) ? ms.ngl : (opts.ngl ?? cfg.runtime.ngl));
  if ((!Number.isFinite(ngl) || ngl < 0) && cfg.runtime.tiered !== false) ngl = plan.ngl;
  if (!Number.isFinite(ngl) || ngl < 0) ngl = 0;
  // lean 固定 q4_0 KV；balanced 在 4GB 以下显存也用 q4_0，避免 2B + 64K 直接 OOM。
  const profileKv = supplyProfile === 'lean' ? 'q4_0'
    : supplyProfile === 'balanced' ? (Number(plan.vramGB) > 0 && Number(plan.vramGB) <= 4 ? 'q4_0' : 'q8_0')
      : '';
  const alias = String(opts.alias || model.modelId || model.name || path.basename(model.path, '.gguf'));
  const threadsBatch = Number(cfg.runtime.threadsBatch) > 0
    ? Math.min(16, Number(cfg.runtime.threadsBatch))
    : Math.min(16, threads * 2);
  // Qwen4 的第二个 GGUF 是 split `-00002-of-00002`，-m 传第一个分片后 loader 会
  // 自动按 split 编号加载；这里只记录附加文件供面板展示，不额外传 --ple。
  const diskShards = engine === 'diskinfer' ? findPleShards(model) : [];
  const diskMoe = engine === 'diskinfer' && cfg.runtime.diskMoe !== false;
  // W2-D1：fit 只作用于 llama.cpp；diskinfer 有自己的 arena/KV 预算，不叠加。
  const fitPlan = engine === 'diskinfer'
    ? { mode: 'off', source: 'engine', reason: 'diskinfer', fitCtx: 0, fitTarget: '', args: [] }
    : resolveFitPlan({
        runtime: cfg.runtime,
        modelSettings: ms,
        extraArgs: cfg.runtime.extraArgs,
        defaultCtx: DEFAULT_RUNTIME_CTX,
      });
  // W2-D2：并发槽位也走纯策略层；diskinfer 固定 1 槽，手工 --parallel 优先。
  const parallelPlan = resolveParallelPlan({
    runtime: cfg.runtime,
    vramGB: plan.vramGB,
    extraArgs: cfg.runtime.extraArgs,
    engine,
  });
  // W2-D3：滑窗模型默认 8 个检查点；手工参数与 diskinfer 都有明确优先级。
  const checkpointPlan = resolveCheckpointPlan({
    runtime: cfg.runtime,
    extraArgs: cfg.runtime.extraArgs,
    meta: modelMeta,
    model,
    engine,
  });
  const startArgsOpts = {
    ctx,
    ngl,
    vramGB: plan.vramGB,
    cacheType: String(ms.kvCache || profileKv),
    fit: fitPlan,
    parallel: parallelPlan,
    checkpoints: checkpointPlan,
  };
  const args = engine === 'diskinfer'
    ? buildDiskArgs({
        modelPath: model.path,
        port,
        ctx,
        threads,
        ubatch: Number(cfg.runtime.ubatch) || 512,
        arenaMiB,
        moe: diskMoe,
      })
    : buildArgs(cfg, model, port, startArgsOpts, threads, alias, threadsBatch);
  // buildArgs 在里面探测到了 mmproj / KV 目录；把结果带回候选状态。
  const kvDir = String(startArgsOpts._kvDir || '');
  const mmprojPath = String(startArgsOpts._mmproj || '');
  const draftModel = engine === 'diskinfer' ? '' : resolveDraftModel(cfg, model);
  // build 12606 的 --spec-type 默认 none；只挂 -md 只会把草稿模型加载进内存，
  // 不会参与解码。这里把面板/配置里的开关翻译成真正的 --spec-type。
  const rawSpecType = String(cfg.runtime.specType || 'auto').trim().toLowerCase();
  const specType = engine === 'diskinfer'
    ? 'off'
    : rawSpecType === 'auto'
      ? (Boolean(cfg.runtime.speculative) || Boolean(draftModel) ? 'draft-simple' : 'off')
      : rawSpecType;
  if (specType === 'draft-simple' && draftModel) {
    // 2GB MX250 上 0.8B 草稿也放 GPU 只会更慢，固定 0；大显存才交给 auto。
    const draftNgl = Number(plan.vramGB) > 4 ? 'auto' : '0';
    const draftMax = Math.min(16, Math.max(2, Number(cfg.runtime.draftMax) || 8));
    const draftMin = Math.max(0, Math.min(draftMax, Number(cfg.runtime.draftMin) || 2));
    args.push(...[
      '--spec-type', 'draft-simple',
      '--spec-draft-model', draftModel,
      '--spec-draft-ngl', draftNgl,
      '--spec-draft-n-max', String(draftMax),
      '--spec-draft-n-min', String(draftMin),
    ]);
  } else if (specType === 'ngram-mod') {
    // ngram-mod 不需要草稿权重，靠目标模型自身的 n-gram 复用做草稿。
    // 默认 48/64/24 与 llama.cpp 一致；这里再收敛一次，避免配置里写入极端值。
    const ngram = normalizeNgramConfig(cfg.runtime);
    args.push('--spec-type', 'ngram-mod');
    args.push('--spec-ngram-mod-n-min', String(ngram.min));
    args.push('--spec-ngram-mod-n-max', String(ngram.max));
    args.push('--spec-ngram-mod-n-match', String(ngram.match));
  }
  const specEnabled = Boolean(args.includes('--spec-type'));

  const logFile = path.join(logDir(), `server-${Date.now()}.log`);
  pruneServerLogs();
  const out = fs.createWriteStream(logFile, { flags: 'a' });
  out.write(`# ${new Date().toISOString()}\n# ${rt.exe} ${args.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}\n`);

  // 候选服务先独立存在，健康后才替换全局 server；加载失败不会破坏旧服务状态。
  const candidate = attachServerState({
    status: 'starting',
    port,
    modelPath: model.path,
    modelName: alias,
    modelId: model.modelId || '',
    paramsB: modelParamsB(model),
    specType,
    args: [...args],
    notes: Array.isArray(startArgsOpts._notes) ? [...startArgsOpts._notes] : [],
    pid: null,
    startedAt: Date.now(),
    error: null,
    logTail: [],
    adopted: false,
    ctx,
    ngl,
    tierPlan: plan,
    fit: { ...fitPlan },
    fitSource: fitPlan.source,
    memory: summarizeMemory(null),
    parallel: parallelPlan.parallel,
    parallelRequested: parallelPlan.parallel,
    parallelPlan: { ...parallelPlan },
    parallelSource: parallelPlan.source,
    totalSlots: null,
    checkpoints: checkpointPlan.checkpoints,
    checkpointsRequested: checkpointPlan.checkpoints,
    checkpointPlan: { ...checkpointPlan },
    checkpointSource: checkpointPlan.source,
    slidingWindow: Boolean(checkpointPlan.sliding),
    threads,
    backend: engine === 'diskinfer' ? 'diskinfer' : (rt.build || cfg.runtime.build || ''),
    reasoningEffort: cfg.runtime.reasoningEffort || 'default',
    logFile,
    kvDir,
    mmproj: mmprojPath,
    exe: rt.exe,
    engine,
    engineLabel: engine === 'diskinfer' ? `diskinfer ${DISKINFER_VERSION}` : 'llama.cpp',
    arenaMiB,
    diskMoe,
    diskShards,
    diskStream: engine === 'diskinfer',
    params: engine === 'diskinfer'
      ? {
          engine: 'diskinfer',
          engineLabel: `diskinfer ${DISKINFER_VERSION}`,
          arenaMiB,
          moe: diskMoe,
          pleShards: diskShards,
          ubatch: Number(cfg.runtime.ubatch) || 512,
          threads,
          ctx,
          parallel: 1,
          diskStream: true,
        }
      : {
          flashAttn: cfg.runtime.flashAttn,
          kvCache: resolveKvCache(cfg, model.path, ctx, { vramGB: plan.vramGB, cacheType: profileKv }),
          batch: cfg.runtime.batch,
          ubatch: cfg.runtime.ubatch,
          mmap: cfg.runtime.mmap,
          mlock: cfg.runtime.mlock,
          parallel: parallelPlan.parallel,
          kvUnified: parallelPlan.kvUnified,
          checkpoints: checkpointPlan.checkpoints,
          slidingWindow: Boolean(checkpointPlan.sliding),
          speculative: specEnabled,
          specType: specEnabled ? specType : 'off',
          draftModel: specType === 'draft-simple' ? draftModel : '',
        },
  }, 'candidate');

  let child = null;
  let generation = 0;
  const launch = (useArgs) => {
    const myGen = ++generation;
    out.write(`# attempt ${myGen} ${new Date().toISOString()}\n# ${useArgs.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}\n`);
    const myChild = spawn(rt.exe, useArgs, { cwd: rt.dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    candidate.pid = myChild.pid || null;
    const wire = (stream, tag) => {
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        out.write(chunk);
        for (const line of chunk.split(/\r?\n/)) if (line.trim()) pushLog(tag + line);
      });
    };
    wire(myChild.stdout, '');
    wire(myChild.stderr, '');
    myChild.on('error', (e) => {
      if (myGen !== generation) return;
      candidate.status = 'error';
      candidate.error = '启动失败：' + e.message;
      pushLog('spawn error: ' + e.message);
    });
    myChild.on('exit', (code, signal) => {
      const engineName = engine === 'diskinfer' ? 'diskinfer' : 'llama-server';
      pushLog(`${engineName} 退出 code=${code} signal=${signal || ''} port=${port}`);
      if (myGen !== generation) return; // 已被回退重试替换掉的旧候选，不影响新状态
      if (candidate.status === 'starting' || candidate.status === 'loading' || candidate.status === 'running') {
        candidate.status = 'error';
        candidate.error = `${engineName} 退出（code ${code}）`;
      }
      if (hotProc === myChild) {
        hotProc = null;
        if (hotServer && hotServer.pid === myChild.pid) hotServer = null;
      }
      const extraIdx2 = extraHot.findIndex((x) => x?.proc === myChild);
      if (extraIdx2 >= 0) extraHot.splice(extraIdx2, 1);
      if (proc === myChild) proc = null;
      // 只有当前生效的 server 才清理 server.json；旧进程退出不能删掉新进程的状态文件。
      if (server === candidate) {
        try { fs.rmSync(SERVER_FILE, { force: true }); } catch { /* ignore */ }
      }
    });
    return myChild;
  };
  const killChild = (target) => {
    if (!target) return;
    try { target.kill(); } catch { /* ignore */ }
    if (process.platform === 'win32' && target.pid) {
      try { spawnSync('taskkill', ['/PID', String(target.pid), '/T', '/F'], { windowsHide: true, timeout: 8000 }); } catch { /* ignore */ }
    }
  };

  const timeout = Number(opts.timeoutSec || cfg.runtime.timeoutSec || 600);
  try {
    child = launch(args);
    // 草稿模型若和主模型不兼容，不能把整个槽位卡死：90 秒内没起来就回退。
    let ready = await waitReady(port, specType === 'draft-simple' ? Math.min(timeout, 90) : timeout, candidate);
    if (!ready && specType === 'draft-simple') {
      pushLog('草稿模型加载失败，回退到无投机解码重试');
      killChild(child);
      await new Promise((r) => setTimeout(r, 800));
      candidate.status = 'starting';
      candidate.error = null;
      candidate.pid = null;
      // 去掉整组 --spec-type / --spec-draft-* 参数，其他参数原样保留。
      const specFlags = new Set([
        '--spec-type', '--spec-draft-model', '-md', '--spec-draft-ngl',
        '--spec-draft-n-max', '--spec-draft-n-min',
      ]);
      const plainArgs = args.filter((a, i) => {
        if (specFlags.has(a)) return false;
        if (specFlags.has(args[i - 1])) return false;
        return true;
      });
      child = launch(plainArgs);
      ready = await waitReady(port, timeout, candidate);
      if (ready) {
        candidate.params.speculative = false;
        candidate.params.specType = 'off';
      }
    }
    if (!ready) {
      killChild(child);
      // Vulkan/CUDA 初始化 OOM 是显卡驱动层的失败，不应该让整个模型切换卡死。
      // 只要日志里出现分配失败，就自动退回 CPU（ngl=0）再拉一次；这是保命路径，
      // 不改变用户原本的 GPU 参数，失败后仍保留原始错误。
      let gpuOom = false;
      if (engine !== 'diskinfer' && Number(ngl) > 0 && cfg.runtime.autoCpuFallback !== false && cfg.supply?.allowCpuFallback !== false) {
        try {
          const tail = readTail(logFile, 16 * 1024);
          gpuOom = /failed to allocate|out of memory|ErrorOutOfDeviceMemory|Device memory allocation|OOM/i.test(tail);
        } catch { /* ignore */ }
      }
      if (gpuOom) {
        pushLog('GPU 初始化显存不足，自动退回 CPU 重试');
        await new Promise((r) => setTimeout(r, 600));
        candidate.status = 'starting';
        candidate.error = null;
        candidate.pid = null;
        const cpuFit = { ...fitPlan, mode: 'off', source: 'fallback', reason: 'cpu-fallback', args: ['--fit', 'off'] };
        const cpuParallel = {
          ...parallelPlan,
          parallel: 1,
          kvUnified: false,
          source: 'fallback',
          reason: 'cpu-fallback',
          args: [],
        };
        const cpuArgs = buildArgs(cfg, model, port, { ctx, ngl: 0, vramGB: plan.vramGB, cacheType: profileKv, fit: cpuFit, parallel: cpuParallel, checkpoints: checkpointPlan }, threads, alias, threadsBatch);
        child = launch(cpuArgs);
        ready = await waitReady(port, timeout, candidate);
        if (ready) {
          candidate.ngl = 0;
          candidate.fit = cpuFit;
          candidate.fitSource = cpuFit.source;
          candidate.parallel = 1;
          candidate.parallelPlan = { ...cpuParallel };
          candidate.parallelSource = cpuParallel.source;
          if (candidate.params) {
            candidate.params.kvUnified = false;
            candidate.params.parallel = 1;
          }
          candidate.tierPlan = { ...plan, ngl: 0, mode: 'cpu-fallback', note: 'GPU 初始化 OOM，已自动退回 CPU' };
          candidate.params.kvCache = resolveKvCache(cfg, model.path, ctx, { vramGB: 0 });
        }
      }
    }
    if (!ready) {
      killChild(child);
      const message = `模型在 ${timeout} 秒内没有加载完成（内存不足时可能卡在加载）`;
      if (previous && oldProc && previous.status === 'running') {
        pushLog('新模型启动失败，继续使用旧服务：' + message);
        throw new Error(message + '；旧模型仍在运行');
      }
      throw new Error(message);
    }
  } catch (e) {
    let logText = '';
    try { logText = readTail(logFile, 16 * 1024); } catch { /* ignore */ }
    const classified = classifyUpstream(String(e?.message || e) + ' ' + logText, {
      stage: 'startup',
      vramGB: plan.vramGB,
      haveGB: plan.vramGB ? Number(plan.vramGB) : undefined,
    });
    candidate.status = 'error';
    candidate.error = e.message;
    candidate.errorCode = classified.error.code;
    candidate.errorInfo = classified.error;
    try {
      e.code = classified.error.code;
      e.errorInfo = classified.error;
    } catch { /* frozen error */ }
    killChild(child);
    throw e;
  }
  candidate.status = 'running';
  // P1：--slot-save-path 只是把 KV 落盘；进程重启后还要显式 restore 才会复用。
  // 只做 best-effort：/slots 不存在或 restore 失败就静默关闭，不影响模型启动。
  if (kvDir) {
    try {
      pruneKvCache(kvDir);
      candidate.kvRestored = await restoreKvSlot(port, cfg.apiKey, kvDir);
    } catch { candidate.kvRestored = false; }
  }

  // 启动参数里的 -c 只是请求值，llama.cpp 可能因 KV/显存/模板自我调整。
  // 运行态一律以 /props.default_generation_settings.n_ctx 为准，避免把
  // GGUF 的 1M/256K 声明当成当前真实窗口写给 Harness。
  const probeBase = {
    port,
    apiKey: cfg.apiKey,
    modelId: candidate.modelId,
    modelPath: candidate.modelPath,
    baseCapabilities: model.capabilities || {},
    requestedCtx: candidate.ctx,
    timeoutMs: 2000,
  };
  const probed = await (engine === 'diskinfer' ? probeDiskinfer(probeBase) : probeLlamaServer(probeBase)).catch((e) => ({
    ok: false,
    source: 'heuristic',
    engine,
    reason: 'network',
    error: e?.message || 'probe failed',
    capabilities: effectiveCapabilities(model.capabilities || {}, {}),
  }));
  const declaredCtx = Math.max(
    Number(model.contextLength) || 0,
    Number(model.capabilities?.nativeContextLength) || 0,
  );
  const ctxView = resolveContextView({
    requestedCtx: candidate.ctx,
    probed,
    metaContextLength: declaredCtx,
  });
  candidate.capabilities = probed.capabilities || effectiveCapabilities(model.capabilities || {}, probed);
  candidate.probe = probed;
  candidate.fit = { ...fitPlan };
  candidate.fitSource = fitPlan.source;
  candidate.memory = probed.memory && typeof probed.memory === 'object'
    ? probed.memory
    : summarizeMemory(null);
  const probedSlots = Number(probed.totalSlots);
  if (Number.isFinite(probedSlots) && probedSlots > 0) {
    // 以运行时 /props 的 total_slots 为准；启动参数只是请求值。
    candidate.parallel = Math.max(1, Math.min(8, Math.round(probedSlots)));
    candidate.totalSlots = candidate.parallel;
    if (candidate.params) candidate.params.parallel = candidate.parallel;
  } else {
    candidate.totalSlots = candidate.parallel;
  }
  pushLog(`并发槽位：请求 ${parallelPlan.parallel}（${parallelPlan.source}/${parallelPlan.reason}），实际 ${candidate.parallel}${parallelPlan.kvUnified ? '，--kv-unified 已开' : ''}`);
  pushLog(`长会话检查点：${checkpointPlan.checkpoints}（${checkpointPlan.source}/${checkpointPlan.reason}）${checkpointPlan.checkpoints > 0 ? '，--ctx-checkpoints 已开' : ''}`);
  pushLog(`显存自适应：--fit ${fitPlan.mode}（${fitPlan.source}/${fitPlan.reason}${fitPlan.mode === 'on' ? `，最小上下文 ${fitPlan.fitCtx}` : ''}）`);
  candidate.probeSource = probed.source || 'heuristic';
  candidate.probeReason = probed.reason || '';
  candidate.supportsTools = candidate.capabilities?.supportsTools ?? null;
  candidate.buildInfo = probed.buildInfo || '';
  candidate.ctxRequested = ctxView.requested || null;
  candidate.ctxSource = ctxView.source;
  candidate.ctxReason = ctxView.reason;
  candidate.nativeContextLength = ctxView.declared || null;
  candidate.ctxAdjusted = ctxView.adjusted;
  if (probed.ok) candidate.chatTemplateCaps = probed.chatTemplateCaps;
  if (ctxView.effective > 0) candidate.ctx = ctxView.effective;
  if (ctxView.adjusted) {
    pushLog(`实际上下文按 /props 校正：请求 ${ctxView.requested} -> 实际 ${ctxView.effective}（GGUF 声明 ${ctxView.declared}）`);
  } else if (ctxView.source === 'probe') {
    pushLog(`上下文来源：/props 实测 ${ctxView.effective}（GGUF 声明 ${ctxView.declared}）`);
  } else {
    pushLog(`上下文来源：GGUF 元数据回退 ${ctxView.effective}（声明 ${ctxView.declared}；探针不可用：${ctxView.reason || 'unknown'}）`);
  }

  // 新服务已就绪：小模型留在热备，切回时直接复用；大模型立即回收释放内存。
  if (previous && previous.pid && previous.pid !== candidate.pid) {
    if (hotKeepable(previous)) {
      hotServer = previous;
      hotProc = oldProc;
    } else {
      void retirePid(previous.pid, previous.port).catch(() => {});
    }
  }

  server = candidate;
  proc = child;
  if (opts.warmup !== false && engine !== 'diskinfer') {
    // 预热只影响首 token，不应让“切换模型”多等最多 8 秒；放到后台跑。
    // diskinfer 预热会真的从硬盘读一遍权重，代价远大于收益，直接跳过。
    void warmupOnce(port, cfg)
      .then(() => { if (!warmedPorts.has(port)) pushLog('预热请求未成功，首个真实请求仍会稍慢'); })
      .catch(() => {});
  }
  try {
    writeJsonAtomicSync(SERVER_FILE, {
      pid: server.pid,
      port,
      modelPath: server.modelPath,
      modelName: server.modelName,
      modelId: server.modelId,
      apiKey: cfg.apiKey,
      startedAt: server.startedAt,
      exe: rt.exe,
      engine: server.engine || 'llamacpp',
      engineLabel: server.engineLabel || '',
      arenaMiB: server.arenaMiB || 0,
      diskMoe: Boolean(server.diskMoe),
      diskShards: server.diskShards || [],
      diskStream: Boolean(server.diskStream),
      ctx: server.ctx,
      ctxSource: server.ctxSource || null,
      ctxRequested: server.ctxRequested || null,
      ctxReason: server.ctxReason || '',
      ctxAdjusted: Boolean(server.ctxAdjusted),
      nativeContextLength: server.nativeContextLength || null,
      supportsTools: server.supportsTools ?? null,
      capabilities: server.capabilities || null,
      chatTemplateCaps: server.chatTemplateCaps || null,
      ngl: server.ngl,
      args: redactLaunchArgs(server.args),
      tierPlan: server.tierPlan,
      fit: server.fit || null,
      fitSource: server.fitSource || (server.fit?.source) || '',
      memory: server.memory || null,
      parallel: server.parallel || 1,
      parallelRequested: server.parallelRequested || server.parallel || 1,
      parallelPlan: server.parallelPlan || null,
      parallelSource: server.parallelSource || (server.parallelPlan?.source) || '',
      totalSlots: server.totalSlots || server.capabilities?.totalSlots || server.probe?.totalSlots || null,
      ctxCheckpoints: server.checkpoints ?? null,
      ctxCheckpointsRequested: server.checkpointsRequested ?? null,
      ctxCheckpointPlan: server.checkpointPlan || null,
      ctxCheckpointSource: server.checkpointSource || (server.checkpointPlan?.source) || '',
      slidingWindow: server.slidingWindow ?? server.checkpointPlan?.sliding ?? null,
      threads: server.threads,
      backend: server.backend,
      reasoningEffort: server.reasoningEffort,
      mmproj: server.mmproj || '',
      kvDir: server.kvDir || '',
      buildInfo: server.buildInfo || server.probe?.buildInfo || null,
      probeSource: server.probeSource || server.probe?.source || '',
      probeReason: server.probeReason || server.probe?.reason || '',
      modalities: server.capabilities?.modalities || server.probe?.modalities || null,
      modelStatus: server.capabilities?.modelStatus || server.probe?.modelStatus || null,
      inputModalities: server.capabilities?.inputModalities || server.probe?.inputModalities || null,
      hotPid: hotServer?.pid || null,
      hotPort: hotServer?.port || null,
      hotModelId: hotServer?.modelId || '',
    });
  } catch {
    /* ignore */
  }
  return server;
}

/** 回收旧 llama-server；蓝绿切换时旧进程不一定是 proc 全局变量。 */
async function retirePid(pid, port) {
  if (!pid) return;
  try { process.kill(pid, 0); } catch { return; }
  try { process.kill(pid); } catch { /* ignore */ }
  await new Promise((r) => setTimeout(r, 350));
  try { process.kill(pid, 0); } catch {
    if (port) warmedPorts.delete(port);
    return;
  }
  if (process.platform === 'win32') {
    try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 8000 }); } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (port) warmedPorts.delete(port);
}

async function stopServerInner() {
  stopping = true;
  if (server.status === 'running' || server.status === 'starting' || server.status === 'loading') {
    transitionServer(server, 'stopping', 'user-stop');
  }
  // 停止/生图前也要回收热备，否则两个进程同时占内存会把图片加载拖慢。
  await retireHot();
  let pid = server.pid;
  // 独立 CLI / 新进程里模块状态是空的：从 server.json 把上次启动的 PID 找回来再杀。
  if (!pid) {
    try {
      const saved = JSON.parse(fs.readFileSync(SERVER_FILE, 'utf8'));
      if (saved && saved.pid) pid = saved.pid;
    } catch {
      /* ignore */
    }
  }
  if (proc && proc.pid) {
    try {
      proc.kill();
    } catch {
      /* ignore */
    }
    await new Promise((r) => setTimeout(r, 350));
    if (process.platform === 'win32' && proc && proc.pid) {
      try {
        spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, timeout: 8000 });
      } catch {
        /* ignore */
      }
    }
  } else if (pid) {
    try {
      process.kill(pid);
    } catch {
      /* ignore */
    }
    if (process.platform === 'win32') {
      try {
        spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 8000 });
      } catch {
        /* ignore */
      }
    }
  }
  proc = null;
  const stopped = { ...server };
  if (stopped.port) warmedPorts.delete(stopped.port);
  server = attachServerState({
    status: 'stopped', port: null, modelPath: '', modelName: '', modelId: '',
    pid: null, startedAt: null, error: null, logTail: [], adopted: false,
    ctx: null, ngl: null, threads: null, backend: '', reasoningEffort: '', params: null,
    parallel: null, parallelRequested: null, parallelPlan: null, parallelSource: '', totalSlots: null,
    checkpoints: null, checkpointsRequested: null, checkpointPlan: null, checkpointSource: '', slidingWindow: null,
  }, 'server');
  stopping = false;
  try {
    fs.rmSync(SERVER_FILE, { force: true });
  } catch {
    /* ignore */
  }
  return stopped;
}

function withLifecycle(fn) {
  const run = lifecycle.then(fn, fn);
  lifecycle = run.catch(() => {});
  return run;
}

export function startServer(cfg, model, opts = {}) {
  return withLifecycle(() => startServerInner(cfg, model, opts));
}

export function stopServer() {
  return withLifecycle(() => stopServerInner());
}

export function restartServer(cfg, model, opts = {}) {
  return withLifecycle(async () => {
    await stopServerInner();
    return startServerInner(cfg, model, opts);
  });
}

/** 兼容旧调用：返回成功的探针结果；失败返回 null。新代码直接用 probeLlamaServer。 */
export async function probeServerProps(port, apiKey, opts = {}) {
  const result = await probeLlamaServer({ port, apiKey, ...opts });
  return result.ok ? result : null;
}

export function serverStatus() {
  return {
    ...server,
    args: redactLaunchArgs(server.args),
    baseUrl: server.port ? baseUrl(server.port) : null,
    apiBase: server.port ? apiBase(server.port) : null,
    webUi: server.port ? baseUrl(server.port) : null,
    hot: hotServer && hotServer.status === 'running'
      ? { modelId: hotServer.modelId, modelName: hotServer.modelName, port: hotServer.port, ctx: hotServer.ctx, ngl: hotServer.ngl }
      : null,
    hotPool: extraHot.filter((x) => x?.state?.status === 'running').map((x) => ({
      modelId: x.state.modelId, modelName: x.state.modelName, port: x.state.port, ctx: x.state.ctx,
    })),
    hotPoolCapacity: hotPoolCap(),
    hotPoolBudgetGB: Math.round(hotPoolBudgetGB() * 10) / 10,
    hotPoolUsageGB: Math.round(hotPoolUsageGB() * 10) / 10,
    mmproj: server.mmproj || '',
  };
}

/** 插件重新加载后接管之前启动的 server（进程还在 + 健康检查通过）。 */
export async function adoptServer(cfg) {
  try {
    const saved = JSON.parse(fs.readFileSync(SERVER_FILE, 'utf8'));
    if (!saved?.pid || !saved?.port) return null;
    // 上一次插件实例的热备进程不在当前进程树里；重新接管时先回收，避免留下无主 llama-server。
    if (saved.hotPid && saved.hotPid !== saved.pid) {
      await retirePid(saved.hotPid, saved.hotPort).catch(() => {});
    }
    try {
      process.kill(saved.pid, 0);
    } catch {
      fs.rmSync(SERVER_FILE, { force: true });
      return null;
    }
    const h = await health(saved.port);
    if (!h.ok) {
      fs.rmSync(SERVER_FILE, { force: true });
      return null;
    }
    if (saved.modelPath && !fs.existsSync(saved.modelPath)) {
      fs.rmSync(SERVER_FILE, { force: true });
      return null;
    }
    const adoptedEngine = normalizeEngine(saved.engine || (/disktui/i.test(String(saved.exe || '')) ? 'diskinfer' : 'llamacpp'));
    const probed = await (adoptedEngine === 'diskinfer'
      ? probeDiskinfer({
          port: saved.port,
          modelId: saved.modelId,
          modelPath: saved.modelPath,
          baseCapabilities: saved.capabilities || {},
          timeoutMs: 2000,
        })
      : adoptedEngine === 'stratum'
        ? probeStratum({
            port: saved.port,
            modelId: saved.modelId,
            modelPath: saved.modelPath,
            baseCapabilities: saved.capabilities || {},
            timeoutMs: 2000,
          })
        : probeLlamaServer({
            port: saved.port,
            apiKey: cfg.apiKey,
            modelId: saved.modelId,
            modelPath: saved.modelPath,
            baseCapabilities: saved.capabilities || {},
            buildInfo: saved.buildInfo || '',
            useCache: false,
            timeoutMs: 2000,
          })).catch((e) => ({
      ok: false,
      source: 'heuristic',
      engine: adoptedEngine,
      reason: 'network',
      error: e?.message || 'probe failed',
      capabilities: effectiveCapabilities(saved.capabilities || {}, {}),
    }));
    const caps = probed.capabilities || effectiveCapabilities(saved.capabilities || {}, probed);
    // 接管已有实例时同样以 /props 为准；探针失败就承认这是上次落盘的启动值。
    // Stratum 没有 /props，只能沿用启动时落盘的 -c。
    const adoptedCtx = adoptedEngine === 'stratum'
      ? {
          requested: Number(saved.ctxRequested || saved.ctx) || null,
          effective: Number(saved.ctx) || null,
          declared: Number(saved.nativeContextLength) || null,
          source: 'startup',
          reason: 'stratum-no-props',
          adjusted: false,
        }
      : resolveContextView({
          requestedCtx: saved.ctxRequested || saved.ctx || cfg.runtime?.ctx,
          probed,
          metaContextLength: Math.max(Number(saved.nativeContextLength) || 0, Number(saved.ctx) || 0),
        });
    const savedSlots = Number(probed.totalSlots) || Number(saved.totalSlots) || Number(saved.parallel) || Number(cfg.runtime?.parallel) || 1;
    const adoptedParallel = Math.max(1, Math.min(8, Math.round(savedSlots)));
    // 旧 server.json 没有检查点字段时不要伪造 0：面板会显示“未知”，而不是宣称关闭。
    const adoptedCheckpoints = saved.ctxCheckpoints == null
      ? null
      : Math.max(0, Math.min(64, Math.round(Number(saved.ctxCheckpoints) || 0)));
    // 旧 server.json 没有检查点字段时，至少用 GGUF 判断模型是不是滑窗；个数保持未知。
    const adoptedMeta = saved.modelPath ? readGgufMeta(saved.modelPath) : {};
    const adoptedSliding = saved.slidingWindow
      ?? saved.ctxCheckpointPlan?.sliding
      ?? (saved.modelPath
        ? isSlidingWindowModel({ path: saved.modelPath, modelId: saved.modelId, name: saved.modelName }, adoptedMeta)
        : null);
    server = attachServerState({
      status: 'running',
      port: saved.port,
      modelPath: saved.modelPath || '',
      modelName: saved.modelName || path.basename(saved.modelPath || '', '.gguf'),
      modelId: saved.modelId || '',
      args: Array.isArray(saved.args) ? saved.args : [],
      pid: saved.pid,
      startedAt: saved.startedAt || null,
      error: null,
      logTail: ['（已接管上一次启动的 ' + (adoptedEngine === 'diskinfer' ? 'diskinfer' : adoptedEngine === 'stratum' ? 'Stratum' : 'llama-server') + '，PID ' + saved.pid + '）'],
      adopted: true,
      engine: adoptedEngine,
      engineLabel: adoptedEngine === 'diskinfer' ? `diskinfer ${DISKINFER_VERSION}` : adoptedEngine === 'stratum' ? stratumLabel() : 'llama.cpp',
      arenaMiB: Number(saved.arenaMiB) || 0,
      diskMoe: Boolean(saved.diskMoe),
      diskShards: Array.isArray(saved.diskShards) ? saved.diskShards : [],
      diskStream: adoptedEngine === 'diskinfer',
      ctx: adoptedCtx.effective || null,
      ctxSource: adoptedCtx.source,
      ctxRequested: adoptedCtx.requested || null,
      ctxReason: adoptedCtx.reason,
      ctxAdjusted: adoptedCtx.adjusted,
      nativeContextLength: adoptedCtx.declared || null,
      ngl: saved.ngl ?? cfg.runtime?.ngl ?? null,
      tierPlan: saved.tierPlan || null,
      fit: saved.fit || null,
      fitSource: saved.fitSource || (saved.fit?.source) || '',
      memory: saved.memory || probed.memory || null,
      parallel: adoptedParallel,
      parallelRequested: Math.max(1, Math.min(8, Number(saved.parallelRequested || saved.parallel) || adoptedParallel)),
      parallelPlan: saved.parallelPlan || null,
      parallelSource: saved.parallelSource || (saved.parallelPlan?.source) || '',
      totalSlots: adoptedParallel,
      checkpoints: adoptedCheckpoints,
      checkpointsRequested: saved.ctxCheckpointsRequested == null
        ? adoptedCheckpoints
        : Math.max(0, Math.min(64, Math.round(Number(saved.ctxCheckpointsRequested) || 0))),
      checkpointPlan: saved.ctxCheckpointPlan || (adoptedCheckpoints == null ? null : {
        checkpoints: adoptedCheckpoints,
        source: saved.ctxCheckpointSource || 'saved',
        reason: 'adopted',
        sliding: adoptedSliding,
        mode: 'unknown',
        args: [],
      }),
      checkpointSource: saved.ctxCheckpointSource || (saved.ctxCheckpointPlan?.source) || (adoptedCheckpoints == null ? '' : 'saved'),
      slidingWindow: adoptedSliding,
      threads: saved.threads || cfg.runtime?.threads || null,
      backend: saved.backend || cfg.runtime?.build || '',
      reasoningEffort: saved.reasoningEffort || cfg.runtime?.reasoningEffort || 'default',
      mmproj: saved.mmproj || '',
      kvDir: saved.kvDir || '',
      chatTemplateCaps: probed.chatTemplateCaps || saved.chatTemplateCaps || null,
      supportsTools: probed.ok
        ? (probed.supportsTools ?? caps.supportsTools ?? null)
        : (saved.supportsTools ?? caps.supportsTools ?? null),
      probe: probed,
      probeSource: probed.source || 'heuristic',
      probeReason: probed.reason || '',
      buildInfo: probed.buildInfo || saved.buildInfo || '',
      capabilities: caps,
      params: adoptedEngine === 'diskinfer'
        ? {
            engine: 'diskinfer',
            engineLabel: `diskinfer ${DISKINFER_VERSION}`,
            arenaMiB: Number(saved.arenaMiB) || 0,
            moe: Boolean(saved.diskMoe),
            pleShards: Array.isArray(saved.diskShards) ? saved.diskShards : [],
            ctx: adoptedCtx.effective || null,
            diskStream: true,
          }
        : adoptedEngine === 'stratum'
          ? {
              engine: 'stratum',
              engineLabel: stratumLabel(),
              ctx: adoptedCtx.effective || null,
              parallel: adoptedParallel,
              spec: String(saved.specType || '') === 'ngram-mod',
              kvCache: saved.params?.kvCache || 'auto',
            }
          : null,
    }, 'adopted-server');
    // 接管的是上一次已经跑起来、且 /health 通过的实例，预热不应挡首个请求；
    // 后台再补一次 warmup，避免每次重启网关都白等最多 8 秒。diskinfer 跳过。
    if (adoptedEngine !== 'diskinfer') void warmupOnce(server.port, cfg).catch(() => {});
    return server;
  } catch {
    return null;
  }
}

export async function chat(cfg, messages, opts = {}) {
  if (server.status !== 'running') throw new Error('本地模型还没启动：先 start（或在「本地模型」设置页点启动）');
  const body = {
    model: server.modelName || 'local',
    messages,
    temperature: opts.temperature ?? 0.6,
    max_tokens: Math.max(1, Math.min(
      Math.max(512, Math.floor((Number(server.ctx) || 8192) / 4)),
      Number(opts.maxTokens) || 512,
    )),
    stream: false,
  };
  if (opts.reasoningEffort && opts.reasoningEffort !== 'default') body.reasoning_effort = opts.reasoningEffort;
  if (opts.chatTemplateKwargs) body.chat_template_kwargs = opts.chatTemplateKwargs;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Number(opts.timeoutMs) || (server.engine === 'diskinfer' ? 600000 : 180000));
  try {
    const res = await fetch(`${apiBase(server.port)}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey || 'llm-local'}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error('本地模型返回 HTTP ' + res.status + '：' + (await res.text()).slice(0, 300));
    const j = await res.json();
    const message = j.choices?.[0]?.message || {};
    const text = message.content ?? '';
    return { text, reasoning: message.reasoning_content || '', usage: j.usage || null, model: j.model || body.model };
  } finally {
    clearTimeout(timer);
  }
}

export function listModels(cfg) {
  return server.status === 'running'
    ? fetch(`${apiBase(server.port)}/models`, { headers: { authorization: `Bearer ${cfg.apiKey || 'llm-local'}` } })
      .then((r) => r.json())
      .then((j) => j.data || [])
      .catch(() => [])
    : Promise.resolve([]);
}
