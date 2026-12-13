// 网关可观测性：只在进程内保留最近的请求与聚合指标，不依赖 Harness。
// 指标用于设置页「性能与资源」和 /metrics，帮助判断本地模型是否值得继续用。

const startedAt = Date.now();
const recent = [];
const active = new Map();
const routes = {};
const errors = {};
let seq = 0;
let total = 0;
let ok = 0;
let failed = 0;
let queueRejects = 0;
let totalPromptTokens = 0;
let totalCompletionTokens = 0;
let totalGenerationMs = 0;
let totalTtftMs = 0;
let ttftSamples = 0;
let cacheHits = 0;
let cacheSamples = 0;
let specDraftTokens = 0;
let specAcceptedTokens = 0;
let specSteps = 0;
let specSamples = 0;
let lastRequestAt = '';

function bump(map, key) {
  if (!key) return;
  map[key] = (map[key] || 0) + 1;
}

export function startRequest(info = {}) {
  const id = ++seq;
  const row = {
    id,
    reqId: String(info.reqId || ''),
    at: new Date().toISOString(),
    startedAt: Date.now(),
    model: String(info.model || ''),
    route: String(info.route || 'direct'),
    stream: Boolean(info.stream),
    promptChars: Number(info.promptChars) || 0,
    tools: Number(info.tools) || 0,
  };
  active.set(id, row);
  total += 1;
  lastRequestAt = row.at;
  bump(routes, row.route);
  return id;
}

export function markFirstToken(id) {
  const row = active.get(id);
  if (!row || row.firstTokenAt) return;
  row.firstTokenAt = Date.now();
  row.ttftMs = row.firstTokenAt - row.startedAt;
  totalTtftMs += row.ttftMs;
  ttftSamples += 1;
}

export function finishRequest(id, info = {}) {
  const row = active.get(id);
  if (!row) return null;
  active.delete(id);
  const endedAt = Date.now();
  // 非流式请求只有“整包返回”，首 token 时间就等于总耗时；用首 token 之后
  // 的毫秒算 tok/s 会得到几万 tok/s 的假值。
  const generationMs = Math.max(0, endedAt - (row.stream ? (row.firstTokenAt || row.startedAt) : row.startedAt));
  row.totalMs = endedAt - row.startedAt;
  row.status = info.status || 'ok';
  row.errorCode = info.errorCode || '';
  row.promptTokens = Number(info.promptTokens) || 0;
  row.completionTokens = Number(info.completionTokens) || 0;
  row.tokensPerSec = generationMs > 0 && row.completionTokens
    ? Math.round((row.completionTokens / generationMs) * 1000 * 10) / 10
    : 0;
  row.cachedTokens = Number(info.cachedTokens) || 0;
  row.finishReason = String(info.finishReason || '');
  // W2-D4：投机解码的本次窗口；普通对话应为 drafts=0。
  if (info.spec && typeof info.spec === 'object') {
    row.spec = {
      draftTokens: Number(info.spec.draftTokens) || 0,
      acceptedTokens: Number(info.spec.acceptedTokens) || 0,
      steps: Number(info.spec.steps) || 0,
      acceptRatePct: Number(info.spec.acceptRatePct) || 0,
      at: info.spec.at || row.at,
      source: info.spec.source || 'llamacpp-metrics',
    };
    specDraftTokens += row.spec.draftTokens;
    specAcceptedTokens += row.spec.acceptedTokens;
    specSteps += row.spec.steps;
    specSamples += 1;
  }
  if (row.status === 'ok') ok += 1;
  else failed += 1;
  if (row.errorCode) bump(errors, row.errorCode);
  totalPromptTokens += row.promptTokens;
  totalCompletionTokens += row.completionTokens;
  totalGenerationMs += generationMs;
  if (row.cachedTokens > 0 && row.promptTokens > 0) {
    cacheHits += row.cachedTokens;
    cacheSamples += row.promptTokens;
  }
  recent.unshift(row);
  if (recent.length > 60) recent.pop();
  return row;
}

export function recordQueueReject() {
  queueRejects += 1;
}

export function metricsSnapshot() {
  const activeRows = [...active.values()].map((r) => ({
    id: r.id, reqId: r.reqId, model: r.model, route: r.route, stream: r.stream, sinceMs: Date.now() - r.startedAt,
  }));
  const avgTtft = ttftSamples ? Math.round((totalTtftMs / ttftSamples) * 10) / 10 : 0;
  const avgTokensPerSec = totalGenerationMs > 0 && totalCompletionTokens
    ? Math.round((totalCompletionTokens / totalGenerationMs) * 1000 * 10) / 10
    : 0;
  const failureRate = total ? Math.round((failed / total) * 1000) / 10 : 0;
  const cacheRate = cacheSamples ? Math.round((cacheHits / cacheSamples) * 1000) / 10 : 0;
  return {
    at: new Date().toISOString(),
    since: new Date(startedAt).toISOString(),
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    total,
    ok,
    failed,
    active: activeRows.length,
    queueRejects,
    activeRows,
    avgTtftMs: avgTtft,
    avgTokensPerSec,
    promptTokens: totalPromptTokens,
    completionTokens: totalCompletionTokens,
    totalGenerationMs,
    totalProcessingMs: Math.round(totalGenerationMs),
    cacheRatePct: cacheRate,
    failureRatePct: failureRate,
    spec: {
      draftTokens: specDraftTokens,
      acceptedTokens: specAcceptedTokens,
      steps: specSteps,
      samples: specSamples,
      acceptRatePct: specDraftTokens > 0 ? Math.round((specAcceptedTokens / specDraftTokens) * 1000) / 10 : 0,
    },
    routes: { ...routes },
    errors: { ...errors },
    lastRequestAt,
    recent: recent.slice(0, 20),
  };
}
