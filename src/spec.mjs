// W2-D4：ngram-mod 免草稿档的纯策略层。
// 这里只做三件事：把阈值收敛到安全范围、从最近请求里识别“长重复前缀”、
// 把 llama.cpp /metrics 的投机计数器换算成一次请求的 drafts / 接受率。
// 不启动模型，也不改配置；自动建议只作为面板提示，是否切换由用户确认。

export const NGRAM_DEFAULTS = Object.freeze({ min: 48, max: 64, match: 24 });

function toInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function normalizeNgramConfig(input = {}) {
  const min = clamp(toInt(input.ngramMin ?? input.min, NGRAM_DEFAULTS.min), 4, 64);
  const max = clamp(toInt(input.ngramMax ?? input.max, NGRAM_DEFAULTS.max), min, 128);
  const match = clamp(toInt(input.ngramMatch ?? input.match, NGRAM_DEFAULTS.match), 4, 64);
  return { min, max, match };
}

// 从目录条目或模型名里取参数量。Qwen3.5-0.8B / MiniCPM5-2B / 35B-A3B 都能识别；
// 识别不到时返回 0，调用方应把“未知”当成不建议，而不是误判成小模型。
export function modelParamsB(input) {
  if (typeof input === 'number') return Number.isFinite(input) && input > 0 ? input : 0;
  if (!input || typeof input !== 'object') return 0;
  const direct = Number(input.paramsB);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const sources = [input.params, input.label, input.name, input.modelId, input.path];
  for (const source of sources) {
    const text = String(source || '');
    if (!text) continue;
    const match = text.match(/(\d+(?:\.\d+)?)\s*(?:B|b)(?![a-zA-Z])/);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return 0;
}

function messageText(message) {
  if (!message || typeof message !== 'object') return '';
  const content = message.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('');
  }
  return '';
}

function commonPrefixLength(a, b) {
  const left = String(a || '');
  const right = String(b || '');
  const limit = Math.min(left.length, right.length);
  let i = 0;
  while (i < limit && left.charCodeAt(i) === right.charCodeAt(i)) i += 1;
  return i;
}

// “长重复前缀”不只看两条 user 消息的公共开头，也看最后一条消息内部
// 是否有整行/整段重复。代码续写和长文补全通常属于后者。
export function analyzeRepeat(messages = []) {
  const list = Array.isArray(messages) ? messages : [];
  const users = list.filter((m) => m && m.role === 'user').map(messageText).filter(Boolean);
  const last = users.length ? users[users.length - 1] : '';
  const previous = users.length > 1 ? users[users.length - 2] : '';
  const prevPrefix = previous ? commonPrefixLength(last, previous) : 0;
  const prevRatio = previous ? prevPrefix / Math.max(1, Math.min(last.length, previous.length)) : 0;

  const lines = last.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length >= 24);
  const seen = new Map();
  let repeatedLine = 0;
  let repeatedCount = 0;
  for (const line of lines) {
    const count = (seen.get(line) || 0) + 1;
    seen.set(line, count);
    if (count >= 2) {
      repeatedCount += 1;
      repeatedLine = Math.max(repeatedLine, line.length);
    }
  }

  const prefixChars = Math.max(prevPrefix, repeatedLine);
  const promptChars = last.length;
  const ratio = promptChars > 0 ? prefixChars / promptChars : 0;
  const longRepeat = prefixChars >= 24 && promptChars >= 300 && (ratio >= 0.15 || repeatedLine >= 48);
  return {
    promptChars,
    prefixChars,
    ratio: Math.round(ratio * 1000) / 1000,
    previousPrefixChars: prevPrefix,
    previousRatio: Math.round(prevRatio * 1000) / 1000,
    repeatedLineChars: repeatedLine,
    repeatedLines: repeatedCount,
    longRepeat,
  };
}

export function ngramAdvice({ paramsB = 0, messages = [], specType = 'auto', config = {} } = {}) {
  const repeat = analyzeRepeat(messages);
  const size = modelParamsB(paramsB);
  const smallModel = size > 0 && size < 2;
  const active = String(specType || '').toLowerCase() === 'ngram-mod';
  const suggest = smallModel && repeat.longRepeat && !active;
  let reason;
  if (active) reason = '已启用 ngram-mod；它不加载草稿模型，只对重复出现的长片段有效。';
  else if (!smallModel) reason = size > 0 ? `模型约 ${size}B，≥2B 不自动建议 ngram-mod。` : '模型参数量未知，不做自动建议。';
  else if (!repeat.longRepeat) reason = '当前请求没有检测到 ≥24 字的长重复前缀，ngram-mod 大概率不会出草稿。';
  else reason = `模型约 ${size}B，且检测到 ${repeat.prefixChars} 字重复前缀，可试用 ngram-mod。`;
  return {
    at: new Date().toISOString(),
    paramsB: size,
    smallModel,
    active,
    suggest,
    reason,
    thresholds: normalizeNgramConfig(config),
    ...repeat,
  };
}

function metricValue(text, name) {
  const match = String(text || '').match(new RegExp(`^llamacpp:${name} ([0-9.eE+-]+)`, 'm'));
  const value = match ? Number(match[1]) : 0;
  return Number.isFinite(value) ? value : 0;
}

// llama-server --metrics 的 Prometheus 文本；计数器是进程级累计值。
export function parseSpecMetrics(text) {
  return {
    draftTokens: metricValue(text, 'spec_decode_num_draft_tokens_total'),
    acceptedTokens: metricValue(text, 'spec_decode_num_accepted_tokens_total'),
    steps: metricValue(text, 'spec_decode_num_drafts_total'),
  };
}

export function specWindow(before, after) {
  if (!before || !after) return null;
  const draftTokens = Math.max(0, Math.round(Number(after.draftTokens) - Number(before.draftTokens)));
  const acceptedTokens = Math.max(0, Math.round(Number(after.acceptedTokens) - Number(before.acceptedTokens)));
  const steps = Math.max(0, Math.round(Number(after.steps) - Number(before.steps)));
  const acceptRatePct = draftTokens > 0 ? Math.round((acceptedTokens / draftTokens) * 1000) / 10 : 0;
  return { draftTokens, acceptedTokens, steps, acceptRatePct };
}

// 旧版 llama.cpp 或非流式响应可能只给 timings；字段名存在时作为 /metrics 的兜底。
export function specFromTimings(timings) {
  if (!timings || typeof timings !== 'object') return null;
  const draftTokens = Number(timings.draft_n ?? timings.draft_n_total ?? timings.draft_tokens ?? 0);
  const acceptedTokens = Number(timings.draft_n_accepted ?? timings.draft_accepted ?? 0);
  if (!Number.isFinite(draftTokens) || draftTokens <= 0) return null;
  const accepted = Number.isFinite(acceptedTokens) ? acceptedTokens : 0;
  return {
    draftTokens,
    acceptedTokens: accepted,
    steps: Number(timings.draft_steps) || 0,
    acceptRatePct: draftTokens > 0 ? Math.round((accepted / draftTokens) * 1000) / 10 : 0,
  };
}
