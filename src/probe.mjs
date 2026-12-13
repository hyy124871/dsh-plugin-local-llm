// llama-server 能力探针：把 /props 与 /models 的实测字段归一成一份能力对象。
//
// 设计约束：
// - /props 是主源，/models 只补 architecture.input_modalities 与 status.value；
// - 探针失败必须区分「未启动 / 超时 / 非 JSON」三态，并回退到启发式能力；
// - 同一个端口 + 模型的并发探测只发一次请求，避免启动瞬间把服务打满；
// - 成功结果写入 probe-cache.json，缓存 key 含 build_info，运行时升级自然失效。

import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ensureDir, writeJsonAtomicSync } from './settings.mjs';
import { summarizeMemory } from './fit.mjs';

export const PROBE_CACHE_FILE = path.join(DATA_DIR, 'probe-cache.json');
export const DEFAULT_PROBE_TIMEOUT_MS = 2000;
const CACHE_VERSION = 1;
const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// in-flight 去重：key 是「服务地址 + 模型」，同模型并发只探一次。
const inFlight = new Map();

class ProbeError extends Error {
  constructor(reason, message, status = 0) {
    super(message);
    this.name = 'ProbeError';
    this.reason = reason;
    this.status = status;
  }
}

function serverBase(port) {
  const s = String(port || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s.replace(/\/+$/, '');
  return `http://127.0.0.1:${s}`;
}

function normalizeTimeout(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_PROBE_TIMEOUT_MS;
  return Math.max(100, Math.min(30_000, Math.round(n)));
}

function firstNumber(...values) {
  for (const value of values) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

function firstBool(...values) {
  for (const value of values) {
    if (value === true || value === false) return value;
  }
  return null;
}

function anyTrue(...values) {
  if (values.includes(true)) return true;
  if (values.every((value) => value === null || value === undefined)) return null;
  return false;
}

function classifyFetchError(e) {
  const name = String(e?.name || '');
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout';
  const code = String(e?.cause?.code || e?.code || '');
  if (['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EPIPE'].includes(code)) return 'not-started';
  const msg = String(e?.message || '');
  if (/fetch failed|ECONNREFUSED|ECONNRESET|connect/i.test(msg)) return 'not-started';
  return 'network';
}

async function fetchJson(url, headers, timeoutMs) {
  let res;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new ProbeError(classifyFetchError(e), String(e?.message || 'fetch failed'));
  }
  let text;
  try {
    text = await res.text();
  } catch (e) {
    throw new ProbeError('non-json', String(e?.message || 'response body read failed'), res.status);
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ProbeError('non-json', `HTTP ${res.status} response is not JSON`, res.status);
  }
  if (!res.ok) throw new ProbeError('http-error', `HTTP ${res.status}`, res.status);
  return json;
}

async function fetchModels(base, headers, timeoutMs) {
  try {
    return await fetchJson(`${base}/v1/models`, headers, timeoutMs);
  } catch (e) {
    // llama.cpp 同时有 /v1/models 和 /models；前者 404 时再试后者。
    if (e instanceof ProbeError && e.status === 404) {
      return fetchJson(`${base}/models`, headers, timeoutMs);
    }
    throw e;
  }
}

// /models 是 llama.cpp 的 memory 视图；/v1/models 不一定带 memory。
// 这里单独取一次，失败不影响 /props 主探针。
async function fetchMemoryModels(base, headers, timeoutMs) {
  try {
    return await fetchJson(`${base}/models`, headers, timeoutMs);
  } catch {
    return null;
  }
}

function firstModel(json) {
  if (!json || typeof json !== 'object') return null;
  if (Array.isArray(json.data) && json.data.length) return json.data[0];
  if (Array.isArray(json.models) && json.models.length) return json.models[0];
  if (json.model && typeof json.model === 'object') return json.model;
  return null;
}

function normalizeModalities(props = {}, model = null) {
  const m = props?.modalities && typeof props.modalities === 'object' ? props.modalities : {};
  const rawInputs = model?.architecture?.input_modalities
    || model?.architecture?.inputModality
    || model?.meta?.architecture?.input_modalities
    || [];
  const inputModalities = Array.isArray(rawInputs)
    ? rawInputs.map((x) => String(x || '').toLowerCase()).filter(Boolean)
    : [];
  const visionFromInputs = inputModalities.some((x) => /image|vision|视觉/i.test(x));
  return {
    vision: firstBool(m.vision, m.image, visionFromInputs ? true : null),
    video: firstBool(m.video),
    audio: firstBool(m.audio),
    inputModalities,
  };
}

function modelStatusOf(model) {
  const status = model?.status;
  if (typeof status === 'string' && status.trim()) return status.trim();
  if (status && typeof status === 'object') {
    const value = String(status.value || status.status || status.state || '').trim();
    if (value) return value;
  }
  const state = String(model?.state || '').trim();
  return state || '';
}

function normalizeTemplateCaps(raw = {}) {
  const caps = {};
  if (raw && typeof raw === 'object') {
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === 'boolean' || typeof value === 'string' || typeof value === 'number' || Array.isArray(value)) {
        caps[key] = value;
      }
    }
  }
  // 9 个布尔位：缺失时保留 null，表示「服务端没有报告」，不要伪造成 false。
  for (const key of [
    'supports_tools',
    'supports_tool_choice',
    'supports_parallel_tool_calls',
    'supports_system_role',
    'supports_string_content',
    'supports_object_arguments',
    'supports_reasoning_effort',
    'supports_structured_output',
    'supports_json_schema',
  ]) {
    if (!(key in caps)) caps[key] = null;
  }
  return caps;
}

function looksLikeProps(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return false;
  return ['default_generation_settings', 'n_ctx', 'n_ctx_train', 'chat_template_caps', 'build_info', 'total_slots', 'modalities']
    .some((key) => key in json);
}

function modelFileStamp(modelPath) {
  if (!modelPath) return '';
  try {
    const st = fs.statSync(modelPath);
    return `${st.size}:${Math.round(st.mtimeMs)}`;
  } catch {
    return '';
  }
}

function cacheKeyFor({ modelId, buildInfo, modelPath }) {
  if (!modelId || !buildInfo) return '';
  const modelKey = modelPath ? path.resolve(String(modelPath)) : '';
  return [modelId, buildInfo, modelKey, modelFileStamp(modelPath)].join('|');
}

function emptyCache() {
  return { version: CACHE_VERSION, updatedAt: '', entries: {} };
}

function loadCache() {
  try {
    const json = JSON.parse(fs.readFileSync(PROBE_CACHE_FILE, 'utf8'));
    if (!json || typeof json !== 'object') return emptyCache();
    if (!json.entries || typeof json.entries !== 'object') json.entries = {};
    json.version = CACHE_VERSION;
    return json;
  } catch {
    return emptyCache();
  }
}

function pruneCache(cache) {
  const now = Date.now();
  const entries = Object.entries(cache.entries || {});
  for (const [key, entry] of entries) {
    if (!entry || now - Number(entry.at || 0) > CACHE_MAX_AGE_MS) delete cache.entries[key];
  }
  const kept = Object.entries(cache.entries || {})
    .sort((a, b) => Number(b[1]?.at || 0) - Number(a[1]?.at || 0))
    .slice(0, 64);
  cache.entries = Object.fromEntries(kept);
}

/** 读取指定模型 + build_info 的探针缓存；没有命中返回 null。 */
export function readProbeCache({ modelId, buildInfo, modelPath } = {}) {
  const key = cacheKeyFor({ modelId, buildInfo, modelPath });
  if (!key) return null;
  const cache = loadCache();
  const entry = cache.entries?.[key];
  if (!entry || !entry.result) return null;
  if (Date.now() - Number(entry.at || 0) > CACHE_MAX_AGE_MS) return null;
  return entry.result;
}

/** 写入探针缓存；缓存是 best-effort，失败不影响本次探测结果。 */
function writeProbeCache(result) {
  if (!result?.ok || !result.buildInfo || !result.modelId) return;
  const key = cacheKeyFor(result);
  if (!key) return;
  try {
    const cache = loadCache();
    cache.version = CACHE_VERSION;
    cache.updatedAt = new Date().toISOString();
    cache.entries[key] = {
      at: Date.now(),
      modelId: result.modelId,
      buildInfo: result.buildInfo,
      modelPath: result.modelPath || '',
      result,
    };
    pruneCache(cache);
    ensureDir(DATA_DIR);
    writeJsonAtomicSync(PROBE_CACHE_FILE, cache);
  } catch {
    // 缓存写不进去不影响运行；下一次探测会重新生成。
  }
}

/** 测试/排障用：清掉探针缓存。 */
export function clearProbeCache() {
  try { fs.rmSync(PROBE_CACHE_FILE, { force: true }); } catch { /* ignore */ }
}

function heuristicCapabilities(base = {}, reason = '', error = '') {
  const caps = { ...(base || {}) };
  caps.staticSource = caps.staticSource || (caps.source === 'probe' || caps.source === 'heuristic' ? 'gguf' : caps.source) || 'gguf';
  caps.source = 'heuristic';
  caps.capabilitySource = 'heuristic';
  caps.probeReason = reason;
  if (error) caps.probeError = String(error).slice(0, 240);
  caps.probeAt = new Date().toISOString();
  return caps;
}

/**
 * 把探针实测值合并进静态能力表。
 * 运行中的上下文以 /props 的 n_ctx 为准；n_ctx_train 保留到 nativeContextLength。
 */
export function mergeProbeCapabilities(base = {}, probe = {}) {
  const caps = { ...(base || {}) };
  const staticSource = caps.staticSource || (caps.source === 'probe' || caps.source === 'heuristic' ? 'gguf' : caps.source) || 'gguf';
  caps.source = 'probe';
  caps.capabilitySource = 'probe';
  caps.staticSource = staticSource;
  caps.probeAt = new Date().toISOString();

  if (probe.buildInfo) caps.buildInfo = probe.buildInfo;
  if (probe.totalSlots) caps.totalSlots = probe.totalSlots;
  if (probe.modalities && typeof probe.modalities === 'object') caps.modalities = probe.modalities;
  if (probe.memory && typeof probe.memory === 'object') caps.memory = probe.memory;
  if (probe.modelStatus) caps.modelStatus = probe.modelStatus;
  if (Array.isArray(probe.inputModalities) && probe.inputModalities.length) caps.inputModalities = probe.inputModalities;
  if (probe.chatTemplateCaps && typeof probe.chatTemplateCaps === 'object') caps.chatTemplateCaps = probe.chatTemplateCaps;

  if (probe.nCtx > 0) {
    caps.nativeContextLength = Number(caps.nativeContextLength || caps.contextLength) || 0;
    caps.contextLength = probe.nCtx;
    caps.ctx = probe.nCtx;
    caps.contextSource = 'probe';
  }
  if (probe.nCtxTrain > 0) {
    caps.nativeContextLength = probe.nCtxTrain;
  }

  const supportsTools = firstBool(probe.supportsTools);
  if (supportsTools !== null) {
    caps.supportsTools = supportsTools;
    caps.toolParser = supportsTools
      ? (caps.toolParser && caps.toolParser !== 'none' ? caps.toolParser : (caps.toolParserFallback || 'generic'))
      : 'none';
    caps.bridge = supportsTools ? 'native' : (caps.bridge && caps.bridge !== 'none' ? 'text-json' : 'none');
    caps.toolPolicy = supportsTools ? 'native' : (caps.bridge === 'text-json' ? 'text-bridge' : 'text-only');
  }

  const reasoningEffort = firstBool(probe.supportsReasoningEffort);
  if (reasoningEffort !== null) caps.supportsReasoningEffort = reasoningEffort;

  const structured = firstBool(probe.supportsStructured);
  if (structured !== null) {
    caps.supportsStructured = structured;
    caps.structuredPolicy = structured ? 'json-schema' : 'prompt-only';
  }

  if (Array.isArray(probe.reasoningEffortLevels) && probe.reasoningEffortLevels.length) {
    caps.reasoningEffortLevels = probe.reasoningEffortLevels;
  }
  if (Array.isArray(probe.reasoningEffortRejected)) {
    caps.reasoningEffortRejected = probe.reasoningEffortRejected;
  }

  const vision = firstBool(probe.supportsVision);
  if (vision !== null) {
    caps.supportsVision = vision;
    caps.visionNote = vision ? '视觉：/props 已报告可用' : '视觉：/props 报告不可用';
  }

  return caps;
}

function heuristicResult({ baseCapabilities, modelId, modelPath, reason, error, status }) {
  return {
    ok: false,
    source: 'heuristic',
    reason,
    error: String(error || '').slice(0, 240),
    httpStatus: Number(status) || 0,
    modelId: modelId || '',
    modelPath: modelPath || '',
    buildInfo: '',
    nCtx: 0,
    nCtxTrain: 0,
    chatTemplateCaps: null,
    supportsTools: null,
    supportsReasoningEffort: null,
    supportsStructured: null,
    supportsParallelTools: null,
    supportsVision: null,
    modalities: null,
    modelStatus: '',
    inputModalities: [],
    totalSlots: 0,
    memory: summarizeMemory(null),
    capabilities: heuristicCapabilities(baseCapabilities, reason, error),
  };
}

function normalizeProbe(props, model, opts) {
  const gen = props?.default_generation_settings && typeof props.default_generation_settings === 'object'
    ? props.default_generation_settings
    : {};
  const chatTemplateCaps = normalizeTemplateCaps(props?.chat_template_caps || gen?.chat_template_caps || {});
  const nCtx = firstNumber(gen.n_ctx, props?.n_ctx);
  const nCtxTrain = firstNumber(gen.n_ctx_train, props?.n_ctx_train, model?.meta?.n_ctx_train, model?.n_ctx_train);
  const modalities = normalizeModalities(props, model);
  const memory = summarizeMemory(opts.memoryModel?.memory || model?.memory || props?.memory);
  const supportsTools = firstBool(
    chatTemplateCaps.supports_tools,
    props?.supports_tools,
  );
  const supportsReasoningEffort = firstBool(
    chatTemplateCaps.supports_reasoning_effort,
    props?.supports_reasoning_effort,
  );
  const supportsStructured = anyTrue(
    chatTemplateCaps.supports_structured_output,
    chatTemplateCaps.supports_json_schema,
    chatTemplateCaps.supports_object_arguments,
    props?.supports_object_arguments,
  );
  const supportsParallelTools = firstBool(
    chatTemplateCaps.supports_parallel_tool_calls,
    props?.supports_parallel_tool_calls,
  );
  const reasoningEffortLevels = props?.reasoning_effort_levels
    || chatTemplateCaps.reasoning_effort_levels
    || [];
  return {
    ok: true,
    source: 'probe',
    reason: '',
    error: '',
    modelId: opts.modelId || model?.id || '',
    modelPath: opts.modelPath || '',
    buildInfo: String(props?.build_info || props?.buildInfo || ''),
    nCtx,
    nCtxTrain,
    chatTemplateCaps,
    supportsTools,
    supportsReasoningEffort,
    supportsStructured,
    supportsParallelTools,
    supportsVision: modalities.vision,
    modalities,
    modelStatus: modelStatusOf(model),
    inputModalities: modalities.inputModalities,
    totalSlots: firstNumber(props?.total_slots, gen?.total_slots) || 1,
    memory,
    reasoningEffortLevels: Array.isArray(reasoningEffortLevels) ? reasoningEffortLevels : [],
    reasoningEffortRejected: props?.reasoning_effort_rejected || [],
  };
}

function clone(value) {
  try { return structuredClone(value); } catch { return JSON.parse(JSON.stringify(value)); }
}

/**
 * 探测一个 llama-server 实例的能力。
 * 返回扁平探测结果 + `capabilities`（已把实测值合并进 baseCapabilities）。
 * 失败时不会抛异常，而是返回 `source:'heuristic'` 和 `reason`。
 */
export async function probeLlamaServer(opts = {}) {
  const {
    port,
    apiKey = '',
    modelId = '',
    modelPath = '',
    timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
    baseCapabilities = {},
    buildInfo = '',
    useCache = true,
  } = opts;
  const base = serverBase(port);
  if (!base) return heuristicResult({ baseCapabilities, modelId, modelPath, reason: 'not-started', error: 'port is empty' });

  const flightKey = `${base}|${modelId || path.basename(String(modelPath || ''))}`;
  if (inFlight.has(flightKey)) {
    return clone(await inFlight.get(flightKey));
  }

  const task = (async () => {
    // 只有调用方明确给出 build_info 时才读缓存；否则先探 /props 拿最新 build_info。
    if (useCache !== false && buildInfo) {
      const cached = readProbeCache({ modelId, buildInfo, modelPath });
      if (cached) {
        return {
          ...clone(cached),
          cached: true,
          capabilities: mergeProbeCapabilities(baseCapabilities, cached),
        };
      }
    }

    const headers = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
    const timeout = normalizeTimeout(timeoutMs);
    const deadline = Date.now() + timeout;
    const remaining = () => Math.max(100, deadline - Date.now());
    let props;
    try {
      props = await fetchJson(`${base}/props`, headers, remaining());
    } catch (e) {
      const reason = e instanceof ProbeError ? e.reason : classifyFetchError(e);
      return heuristicResult({
        baseCapabilities,
        modelId,
        modelPath,
        reason,
        error: e?.message,
        status: e instanceof ProbeError ? e.status : 0,
      });
    }
    if (!looksLikeProps(props)) {
      return heuristicResult({
        baseCapabilities,
        modelId,
        modelPath,
        reason: 'non-json',
        error: '/props returned JSON without expected probe fields',
      });
    }

    let modelsJson = null;
    let modelsError = '';
    try {
      modelsJson = await fetchModels(base, headers, remaining());
    } catch (e) {
      modelsError = e instanceof ProbeError ? e.reason : classifyFetchError(e);
    }
    // memory 单独取；/v1/models 的 200 响应不一定包含它。
    const memoryJson = await fetchMemoryModels(base, headers, remaining());

    const model = firstModel(modelsJson);
    const memoryModel = firstModel(memoryJson) || memoryJson || null;
    const normalized = normalizeProbe(props, model, { modelId, modelPath, memoryModel });
    normalized.modelsError = modelsError;
    normalized.memoryError = memoryJson ? '' : 'memory-unavailable';
    normalized.capabilities = mergeProbeCapabilities(baseCapabilities, normalized);
    writeProbeCache(normalized);
    return normalized;
  })();

  inFlight.set(flightKey, task);
  try {
    return clone(await task);
  } finally {
    inFlight.delete(flightKey);
  }
}
