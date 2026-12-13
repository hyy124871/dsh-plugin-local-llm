// W2-D2：把 llama.cpp 的 --parallel 从“固定 1 个槽”改成按显存分档。
//
// 规则（与迭代计划一致）：
// - vramGB >= 12 -> 4；>= 8 -> 2；其余 -> 1；
// - parallel > 1 时自动追加 --kv-unified，让多个序列共享一份 unified KV；
// - extraArgs 手工写 --parallel / -np / --kv-unified 时完全尊重手工值；
// - 本机 2GB 显存仍为 1 槽，不会为了“并发”把 KV 吃爆。
// - 网关 maxConcurrent 默认跟随当前服务端槽位；手动模式下才用配置值。

export const MIN_PARALLEL = 1;
export const MAX_PARALLEL = 8;

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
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

/** 按显存档位给出推荐槽数；不看内存，因为并行槽主要吃 KV/显存。 */
export function parallelTier(vramGB) {
  const vram = Number(vramGB) || 0;
  if (vram >= 12) return 4;
  if (vram >= 8) return 2;
  return 1;
}

/**
 * 解析 extraArgs 里的手工并发参数。
 * manual=false 表示没有手工干预；parallel=0 表示只写了 --kv-unified。
 */
export function parseParallelArgs(value) {
  const tokens = splitArgs(value);
  const result = { manual: false, parallel: 0, kvUnified: false };
  for (let i = 0; i < tokens.length; i += 1) {
    const token = String(tokens[i] || '');
    const flag = token.split('=')[0];
    if (flag === '--parallel' || flag === '-np') {
      result.manual = true;
      let raw = '';
      if (token.includes('=')) raw = token.slice(token.indexOf('=') + 1);
      else if (i + 1 < tokens.length && !String(tokens[i + 1]).startsWith('-')) {
        raw = tokens[i + 1];
        i += 1;
      }
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) result.parallel = clampInt(n, MIN_PARALLEL, MAX_PARALLEL, 1);
      continue;
    }
    if (flag === '--kv-unified') {
      result.manual = true;
      // --kv-unified 在 llama.cpp 里是无值开关；=false 才视为手工关闭。
      const raw = token.includes('=') ? token.slice(token.indexOf('=') + 1).toLowerCase() : '';
      result.kvUnified = !['false', 'off', '0', 'no'].includes(raw);
    }
  }
  return result;
}

export function hasManualParallel(value) {
  return parseParallelArgs(value).manual;
}

/**
 * 计算本次启动的并发方案。
 * 返回 args 只包含插件追加的并发参数；手工 --parallel 时为空，由 extraArgs 原样保留。
 */
export function resolveParallelPlan({ runtime = {}, vramGB = 0, extraArgs = '', engine = 'llamacpp' } = {}) {
  if (engine === 'diskinfer') {
    return {
      parallel: 1,
      mode: 'engine',
      source: 'engine',
      reason: 'diskinfer',
      kvUnified: false,
      args: [],
    };
  }

  const manual = parseParallelArgs(extraArgs);
  if (manual.manual) {
    return {
      parallel: manual.parallel || 1,
      mode: 'manual',
      source: 'manual',
      reason: 'manual-extra-args',
      kvUnified: manual.kvUnified,
      args: [],
    };
  }

  const mode = String(runtime?.parallelMode || '').trim().toLowerCase();
  const configured = clampInt(runtime?.parallel, MIN_PARALLEL, MAX_PARALLEL, 1);
  // 旧配置没有 parallelMode（或被早期默认值补成 auto），parallel>1 仍视为
  // 用户以前手动设过；新版界面在“自动”模式会主动把 parallel 归一到 1。
  const legacyManual = configured > 1 && mode !== 'manual';
  if (mode === 'manual' || legacyManual) {
    const parallel = configured;
    return {
      parallel,
      mode: 'manual',
      source: mode === 'manual' ? 'config' : 'legacy',
      reason: mode === 'manual' ? 'config-manual' : 'legacy-explicit',
      kvUnified: parallel > 1,
      args: parallel > 1 ? ['--kv-unified'] : [],
    };
  }

  const parallel = parallelTier(vramGB);
  return {
    parallel,
    mode: 'auto',
    source: 'auto',
    reason: 'vram-tier',
    kvUnified: parallel > 1,
    args: parallel > 1 ? ['--kv-unified'] : [],
  };
}

/**
 * 把并发方案翻译成 llama.cpp 启动参数。
 * 手工 --parallel 时返回空数组，避免与 extraArgs 里的同名参数重复。
 */
export function parallelArgs(plan = {}) {
  if (!plan || plan.source === 'manual') return [];
  const parallel = clampInt(plan.parallel, MIN_PARALLEL, MAX_PARALLEL, 1);
  const out = ['--parallel', String(parallel)];
  if (plan.kvUnified) out.push('--kv-unified');
  return out;
}

/**
 * 网关并发上限：
 * - 默认 auto：跟随当前 llama-server 的 parallel/total_slots；
 * - 旧配置 maxConcurrent>1 视为手动值；
 * - 服务未启动时回退 1，避免把请求排进不存在的槽位。
 */
export function effectiveMaxConcurrent(gateway = {}, serverParallel = 0) {
  const configured = clampInt(gateway?.maxConcurrent, 1, MAX_PARALLEL, 1);
  const mode = String(gateway?.maxConcurrentMode || '').trim().toLowerCase();
  if (mode === 'manual' || (configured > 1 && mode !== 'manual')) {
    return {
      value: configured,
      source: mode === 'manual' ? 'config' : 'legacy',
      reason: mode === 'manual' ? 'config-manual' : 'legacy-explicit',
    };
  }
  const live = clampInt(serverParallel, 0, MAX_PARALLEL, 0);
  if (live > 0) return { value: live, source: 'server', reason: 'server-slots' };
  return { value: 1, source: 'default', reason: 'server-not-running' };
}

/**
 * 进程内并发槽位。网关用它把“排队/运行/超时”从散落的全局变量收成一个小对象，
 * 也方便测试 2 并发时第二个请求不会被直接拒绝。
 */
export function createSlotPool() {
  let running = 0;
  let timedOut = 0;
  let lastServedLabel = '';
  let lastWaitMs = 0;
  let maxWaitMs = 0;
  let fairness = true;
  const waiters = [];
  const servedByLabel = new Map();

  function markServed(label) {
    if (!label) return;
    lastServedLabel = label;
    servedByLabel.set(label, (servedByLabel.get(label) || 0) + 1);
  }

  function takeSlot(label) {
    running += 1;
    markServed(label);
  }

  function acquire({ limit = 1, timeoutMs = 30000, label = '', fair = true } = {}) {
    fairness = fair !== false;
    const cap = clampInt(limit, 1, MAX_PARALLEL, 1);
    const started = Date.now();
    if (running < cap) {
      takeSlot(label);
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const entry = { resolve, timer: null, done: false, label: String(label || ''), startedAt: started };
      entry.timer = setTimeout(() => {
        if (entry.done) return;
        entry.done = true;
        const idx = waiters.indexOf(entry);
        if (idx >= 0) waiters.splice(idx, 1);
        timedOut += 1;
        resolve(false);
      }, Math.max(3000, Number(timeoutMs) || 30000));
      if (typeof entry.timer.unref === 'function') entry.timer.unref();
      waiters.push(entry);
    });
  }

  function release({ fair = fairness } = {}) {
    let next = null;
    if (fair) {
      // 会话亲和公平：优先挑和上一次不同 label 的队首，避免一个长会话占满队列。
      const idx = waiters.findIndex((x) => x.label && x.label !== lastServedLabel);
      next = idx >= 0 ? waiters.splice(idx, 1)[0] : waiters.shift();
    } else {
      next = waiters.shift();
    }
    if (next) {
      if (next.done) return release({ fair });
      next.done = true;
      clearTimeout(next.timer);
      const waited = Math.max(0, Date.now() - next.startedAt);
      lastWaitMs = waited;
      maxWaitMs = Math.max(maxWaitMs, waited);
      markServed(next.label);
      next.resolve(true);
      return;
    }
    running = Math.max(0, running - 1);
  }

  function stats() {
    return {
      running,
      waiting: waiters.length,
      timedOut,
      fairness,
      lastWaitMs,
      maxWaitMs,
      byLabel: Object.fromEntries(servedByLabel),
    };
  }

  return { acquire, release, stats };
}
