// 运行时精确 token 计数：把「1.7 字/token」的粗估换成 llama-server 的真实模板渲染结果。
//
// 设计约束：
// - 只在必要时付出一次 HTTP 往返：带 tools，或字符数 > 8000；
// - 结果按 sha256(model + messages + tools) 缓存 30 秒，命中不发请求；
// - 失败一律回退 estimateTokens，并在 stats 记 tokenSource，绝不抛异常打断对话；
// - 一旦实测偏差 > 15%，把该模型标记为「估算不可信」，此后 1000 字以上自动走精确计数。

import crypto from 'node:crypto';
import { estimateTokens, outputCeilingFor } from './capabilities.mjs';

export const DEFAULT_TOKEN_TIMEOUT_MS = 2000;
export const TOKEN_CACHE_TTL_MS = 30_000;
export const PRECISE_CHAR_THRESHOLD = 8000;
export const BIAS_THRESHOLD_PCT = 15;
// 估算被证明不可信之后，多长的输入就值得再问一次运行时。
export const BIASED_MIN_CHARS = 1000;
export const BIASED_MIN_TOKENS = 1000;
const CACHE_MAX_ENTRIES = 128;
const BIAS_MAX_MODELS = 16;
const BIAS_TTL_MS = 24 * 60 * 60 * 1000;
const biasByModel = new Map();

// key -> { tokens, at, expiresAt }
const cache = new Map();

const state = {
  requests: 0,
  exactCount: 0,
  estimateCount: 0,
  fallbackCount: 0,
  cacheHits: 0,
  lastAt: '',
  lastSource: 'estimate',
  lastReason: '',
  lastTokens: 0,
  lastEstimate: 0,
  lastDeltaPct: 0,
  biasPct: 0,
  unreliable: false,
  calibratedAt: 0,
  modelId: '',
};

function serverBase(port) {
  const s = String(port || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s.replace(/\/+$/, '');
  return `http://127.0.0.1:${s}`;
}

function normalizeTimeout(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TOKEN_TIMEOUT_MS;
  return Math.max(100, Math.min(30_000, Math.round(n)));
}

function normalizeTtl(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return TOKEN_CACHE_TTL_MS;
  return Math.max(1, Math.round(n));
}

/** 请求体的字符规模：与网关其它预算判断保持同一口径。 */
export function tokenChars(messages, tools) {
  try {
    return JSON.stringify({ messages: messages || [], tools: tools || [] }).length;
  } catch {
    return 0;
  }
}

function cacheKey(modelId, messages, tools) {
  const h = crypto.createHash('sha256');
  h.update(String(modelId || ''));
  h.update('\n');
  h.update(JSON.stringify(messages || []));
  h.update('\n');
  h.update(JSON.stringify(tools || []));
  return h.digest('hex');
}

function readCache(key, now) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= now) {
    cache.delete(key);
    return null;
  }
  // LRU：命中后挪到队尾，淘汰时先丢最久未用的。
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function writeCache(key, tokens, ttlMs, now) {
  if (!(Number(tokens) > 0)) return;
  cache.set(key, { tokens: Number(tokens), at: now, expiresAt: now + ttlMs });
  while (cache.size > CACHE_MAX_ENTRIES) {
    const first = cache.keys().next();
    if (first.done) break;
    cache.delete(first.value);
  }
}

/** 当前模型的偏差记忆；没有 modelId 时退回聚合状态，兼容旧调用。 */
export function biasFor(modelId = '') {
  const key = String(modelId || '');
  if (!key) return state;
  const row = biasByModel.get(key);
  if (!row) return { ema: 0, samples: 0, bad: 0, unreliable: false, at: 0 };
  if (Date.now() - row.at > BIAS_TTL_MS) {
    biasByModel.delete(key);
    return { ema: 0, samples: 0, bad: 0, unreliable: false, at: 0 };
  }
  return row;
}

function noteBias(modelId, deltaPct) {
  const key = String(modelId || '');
  if (!key) {
    state.lastDeltaPct = Math.round(deltaPct * 10) / 10;
    state.biasPct = state.lastDeltaPct;
    state.calibratedAt = Date.now();
    if (Math.abs(state.lastDeltaPct) > BIAS_THRESHOLD_PCT) state.unreliable = true;
    return state;
  }
  const now = Date.now();
  const row = biasByModel.get(key) || { ema: 0, samples: 0, bad: 0, unreliable: false, at: now };
  row.ema = row.samples === 0 ? deltaPct : row.ema * 0.8 + deltaPct * 0.2;
  row.samples += 1;
  row.bad = Math.abs(deltaPct) > BIAS_THRESHOLD_PCT ? row.bad + 1 : Math.max(0, row.bad - 1);
  if (row.bad >= 3) row.unreliable = true;
  else if (row.bad === 0 && row.samples > 5) row.unreliable = false;
  row.at = now;
  biasByModel.set(key, row);
  // 超过 24 小时未更新的条目顺手淘汰，Map 上限 16。
  for (const [k, v] of biasByModel) if (now - v.at > BIAS_TTL_MS) biasByModel.delete(k);
  while (biasByModel.size > BIAS_MAX_MODELS) biasByModel.delete(biasByModel.keys().next().value);
  state.modelId = key;
  state.lastDeltaPct = Math.round(deltaPct * 10) / 10;
  state.biasPct = Math.round(row.ema * 10) / 10;
  state.calibratedAt = now;
  state.unreliable = row.unreliable;
  return row;
}

/** 是否值得问运行时：带 tools、超长输入，或估算已被证明偏差过大。 */
export function shouldCountExactly({ chars = 0, tools = 0, bias = state, modelId = '' } = {}) {
  const toolCount = Number(tools) || 0;
  if (toolCount > 0) return true;
  const n = Number(chars) || 0;
  if (n > PRECISE_CHAR_THRESHOLD) return true;
  const b = bias && bias !== state ? bias : (modelId ? biasFor(modelId) : bias);
  if (b?.unreliable && n >= BIASED_MIN_CHARS) return true;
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

/**
 * 调 llama-server 的 /v1/chat/completions/input_tokens。
 * 返回 { ok, tokens, reason, ms }；失败不抛异常。
 */
export async function countTokens({ port, apiKey, messages, tools, timeoutMs } = {}) {
  const base = serverBase(port);
  if (!base) return { ok: false, tokens: 0, reason: 'not-started', ms: 0 };
  const startedAt = Date.now();
  let res;
  try {
    res = await fetch(`${base}/v1/chat/completions/input_tokens`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey || 'llm-local'}`,
      },
      body: JSON.stringify({ messages: messages || [], tools: tools || [] }),
      signal: AbortSignal.timeout(normalizeTimeout(timeoutMs)),
    });
  } catch (e) {
    return { ok: false, tokens: 0, reason: classifyFetchError(e), ms: Date.now() - startedAt };
  }
  let text;
  try {
    text = await res.text();
  } catch {
    return { ok: false, tokens: 0, reason: 'non-json', ms: Date.now() - startedAt };
  }
  if (!res.ok) {
    return { ok: false, tokens: 0, reason: 'http-error', status: res.status, ms: Date.now() - startedAt };
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, tokens: 0, reason: 'non-json', ms: Date.now() - startedAt };
  }
  const tokens = Number(json?.input_tokens ?? json?.prompt_tokens ?? json?.usage?.prompt_tokens);
  if (!Number.isFinite(tokens) || tokens <= 0) {
    return { ok: false, tokens: 0, reason: 'bad-payload', ms: Date.now() - startedAt };
  }
  return { ok: true, tokens: Math.round(tokens), reason: '', ms: Date.now() - startedAt };
}

function recordSample({ modelId, estimate, exact, source, reason, cached, extra = 0 }) {
  state.requests += 1;
  state.modelId = String(modelId || state.modelId || '');
  state.lastAt = new Date().toISOString();
  state.lastSource = source;
  state.lastReason = reason || '';
  state.lastTokens = Number(exact) || 0;
  state.lastEstimate = Number(estimate) || 0;
  if (source === 'exact') {
    if (cached) state.cacheHits += 1;
    else state.exactCount += 1;
    const delta = exact > 0 ? ((exact - estimate) / exact) * 100 : 0;
    noteBias(String(modelId || ''), delta);
  } else if (reason && reason !== 'below-threshold') {
    state.fallbackCount += 1;
  } else {
    state.estimateCount += 1;
  }
  if (extra) state.estimateCount += extra;
}

/**
 * 解析一次请求应当采用的 token 数。
 * 返回 { tokens, source: 'exact'|'estimate', estimate, deltaPct, cached, reason, ms }。
 */
export async function resolveTokenCount(opts = {}) {
  const {
    port,
    apiKey,
    modelId,
    messages,
    tools,
    chars,
    timeoutMs,
    ttlMs,
    force = false,
  } = opts;
  const charsCount = Number.isFinite(Number(chars)) ? Number(chars) : tokenChars(messages, tools);
  const toolCount = Array.isArray(tools) ? tools.length : Number(tools) || 0;
  const estimate = estimateTokens({ messages: messages || [], tools: tools || [] });
  if (!force && !shouldCountExactly({ chars: charsCount, tools: toolCount, modelId })) {
    recordSample({ modelId, estimate, exact: estimate, source: 'estimate', reason: 'below-threshold' });
    return { tokens: estimate, source: 'estimate', estimate, deltaPct: 0, cached: false, reason: 'below-threshold', ms: 0 };
  }
  const now = Date.now();
  const ttl = normalizeTtl(ttlMs);
  const key = cacheKey(modelId, messages, tools);
  const hit = readCache(key, now);
  if (hit) {
    recordSample({ modelId, estimate, exact: hit.tokens, source: 'exact', reason: 'cache', cached: true });
    return {
      tokens: hit.tokens,
      source: 'exact',
      estimate,
      deltaPct: estimate > 0 ? Math.round(((hit.tokens - estimate) / hit.tokens) * 1000) / 10 : 0,
      cached: true,
      reason: 'cache',
      ms: 0,
    };
  }
  const r = await countTokens({ port, apiKey, messages, tools, timeoutMs });
  if (r.ok) {
    writeCache(key, r.tokens, ttl, now);
    recordSample({ modelId, estimate, exact: r.tokens, source: 'exact', reason: 'runtime', cached: false });
    return {
      tokens: r.tokens,
      source: 'exact',
      estimate,
      deltaPct: estimate > 0 ? Math.round(((r.tokens - estimate) / r.tokens) * 1000) / 10 : 0,
      cached: false,
      reason: 'runtime',
      ms: r.ms,
    };
  }
  recordSample({ modelId, estimate, exact: estimate, source: 'estimate', reason: r.reason });
  return {
    tokens: estimate,
    source: 'estimate',
    estimate,
    deltaPct: 0,
    cached: false,
    reason: r.reason,
    ms: r.ms,
  };
}

/**
 * 是否值得为上下文预算再发一次 input_tokens 探测。
 * 小窗口、接近窗口上限、或估算已被证明不可信时必须精确；
 * 大窗口且远低于预算时直接用估算，避免每轮多一次模板渲染往返。
 */
export function shouldProbeForContext({ ctx = 0, estimate = 0, ratio = 0.5, bias = null, modelId = '' } = {}) {
  const context = Number(ctx) || 0;
  if (!(context > 0)) return true;
  if (context <= 32768) return true;
  const tokens = Math.max(0, Number(estimate) || 0);
  const b = bias || (modelId ? biasFor(modelId) : state);
  if (b?.unreliable && tokens >= BIASED_MIN_TOKENS) return true;
  const r = Number(ratio);
  const safeRatio = Number.isFinite(r) ? Math.max(0.2, Math.min(0.9, r)) : 0.5;
  return tokens >= Math.floor(context * safeRatio);
}

/**
 * preparePayload 之后的二次校准：按真正要发给 llama-server 的 messages/tools 重算。
 * 只收紧输出预算（精确值更大时），绝不因为精确值更小而放大输出，避免改变既有行为。
 */
export async function applyPreciseTokens(prepared, opts = {}) {
  if (!prepared || !prepared.payload || !prepared.stats) return prepared;
  const { port, apiKey, modelId, cfg, timeoutMs, ttlMs, force = false } = opts;
  const payload = prepared.payload;
  const stats = prepared.stats;
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  const tools = Array.isArray(payload.tools) ? payload.tools : [];
  const chars = tokenChars(messages, tools);
  const estimate = estimateTokens({ messages, tools });
  const probeRatio = cfg?.gateway?.tokenProbeRatio;
  const nearBudget = stats.lean || shouldProbeForContext({ ctx: stats.ctx, estimate, ratio: probeRatio, modelId });
  if (!force && !nearBudget) {
    stats.tokenSource = stats.tokenSource || 'estimate';
    stats.tokenEstimate = stats.tokenEstimate ?? estimate;
    stats.probeSkipped = true;
    stats.probeSkipReason = 'far-from-context';
    return prepared;
  }
  if (!force && !shouldCountExactly({ chars, tools: tools.length })) {
    stats.tokenSource = stats.tokenSource || 'estimate';
    stats.tokenEstimate = stats.tokenEstimate ?? estimate;
    return prepared;
  }
  const r = await resolveTokenCount({
    port,
    apiKey,
    modelId,
    messages,
    tools,
    chars,
    timeoutMs: timeoutMs ?? cfg?.gateway?.tokenProbeTimeoutMs,
    ttlMs,
  });
  stats.tokenEstimate = r.estimate;
  stats.tokenDeltaPct = r.deltaPct;
  stats.tokenCached = r.cached;
  if (r.source !== 'exact') {
    stats.tokenSource = 'estimate';
    stats.tokenFallback = r.reason || '';
    return prepared;
  }
  stats.tokenSource = 'exact';
  stats.tokenReason = r.reason;
  const ctx = Number(stats.ctx) || Number(opts.ctx) || 8192;
  const normalCap = Math.max(1024, Number(cfg?.gateway?.maxOutputTokens) || 32768);
  const leanCap = Math.max(1024, Number(cfg?.gateway?.leanMaxOutputTokens) || 16384);
  // 与网关共用同一份输出分档公式，避免三处常量漂移。
  const ceiling = outputCeilingFor(ctx);
  const room = Math.max(0, ctx - r.tokens - 256);
  const hard = Math.max(256, Math.min(stats.lean ? leanCap : normalCap, ceiling, room));
  const before = Number(payload.max_tokens) || 0;
  if (before > hard) {
    payload.max_tokens = Math.max(64, hard);
    if (Object.prototype.hasOwnProperty.call(payload, 'max_completion_tokens')) {
      payload.max_completion_tokens = payload.max_tokens;
    }
    stats.rebudgeted = true;
    stats.maxTokens = payload.max_tokens;
    stats.rebudgetedByTokens = true;
    if (stats.thinking && Number(payload.reasoning_budget_tokens) >= Number(payload.max_tokens)) {
      payload.reasoning_budget_tokens = Math.max(32, Math.floor(Number(payload.max_tokens) / 2));
      stats.thinkingBudget = payload.reasoning_budget_tokens;
    }
  }
  stats.estimatedTokens = r.tokens;
  if (stats.lean) stats.leanEstimatedTokens = r.tokens;
  return prepared;
}

/** 面板与排障用的计数状态快照。 */
export function tokenState() {
  const mode = state.unreliable || state.lastSource === 'exact' ? 'exact' : 'estimate';
  return {
    mode,
    label: mode === 'exact' ? '精确计数' : '估算 1.7 字/token',
    lastSource: state.lastSource,
    lastReason: state.lastReason,
    lastTokens: state.lastTokens,
    lastEstimate: state.lastEstimate,
    lastDeltaPct: state.lastDeltaPct,
    biasPct: state.biasPct,
    unreliable: state.unreliable,
    calibratedAt: state.calibratedAt ? new Date(state.calibratedAt).toISOString() : '',
    requests: state.requests,
    exactCount: state.exactCount,
    estimateCount: state.estimateCount,
    fallbackCount: state.fallbackCount,
    cacheHits: state.cacheHits,
    cacheEntries: cache.size,
    thresholdChars: PRECISE_CHAR_THRESHOLD,
    biasThresholdPct: BIAS_THRESHOLD_PCT,
  };
}

/** 只清缓存，保留偏差记忆；测试与排障用。 */
export function clearTokenCache() {
  cache.clear();
}

/** 测试与手动重置用；同时清空缓存和偏差记忆。 */
export function resetTokenState() {
  cache.clear();
  state.requests = 0;
  state.exactCount = 0;
  state.estimateCount = 0;
  state.fallbackCount = 0;
  state.cacheHits = 0;
  state.lastAt = '';
  state.lastSource = 'estimate';
  state.lastReason = '';
  state.lastTokens = 0;
  state.lastEstimate = 0;
  state.lastDeltaPct = 0;
  state.biasPct = 0;
  state.unreliable = false;
  state.calibratedAt = 0;
  state.modelId = '';
  biasByModel.clear();
}
