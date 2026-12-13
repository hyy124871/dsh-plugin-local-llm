// W2-D1：把 llama.cpp 的 --fit 显存自适应接进启动参数。
//
// 规则（与迭代计划一致）：
// - 默认 auto：没有显式 ngl/ctx、extraArgs 也没有 --fit 时，加 --fit on --fit-ctx 4096；
// - runtime.ngl >= 0 或 runtime.ctx 不是默认 1M，或按模型覆盖了 ctx/ngl -> 自动转 --fit off；
// - extraArgs 里手工写了 --fit / --fit-ctx / --fit-target -> 完全尊重手工值，插件不再追加；
// - runtime.fit 显式 on/off 时以配置为准，但仍不能覆盖 extraArgs 的手工 --fit。

export const DEFAULT_RUNTIME_CTX = 1048576;
export const DEFAULT_FIT_CTX = 4096;
export const MIN_FIT_CTX = 1024;
export const MAX_FIT_CTX = 131072;

function splitArgs(text) {
  const s = String(text || '').trim();
  if (!s) return [];
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function positiveNumber(...values) {
  for (const value of values) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

function parseFitValue(raw) {
  const value = String(raw || '').trim().toLowerCase();
  if (['on', 'true', '1', 'yes'].includes(value)) return 'on';
  if (['off', 'false', '0', 'no'].includes(value)) return 'off';
  return '';
}

/**
 * 解析 extraArgs 里的手工 fit 设置。
 * 返回 manual=false 表示没有手工干预。
 */
export function parseFitArgs(value) {
  const tokens = splitArgs(value);
  const result = { manual: false, mode: '', fitCtx: 0, fitTarget: '' };
  for (let i = 0; i < tokens.length; i += 1) {
    const token = String(tokens[i] || '');
    const flag = token.split('=')[0];
    if (flag === '--fit') {
      result.manual = true;
      if (token.includes('=')) {
        result.mode = parseFitValue(token.slice(token.indexOf('=') + 1));
      } else if (i + 1 < tokens.length && !String(tokens[i + 1]).startsWith('-')) {
        result.mode = parseFitValue(tokens[i + 1]);
        i += 1;
      }
      // 裸 --fit 在 llama.cpp 里等同 on。
      if (!result.mode) result.mode = 'on';
      continue;
    }
    if (flag === '--fit-ctx' || flag === '--fit-target') {
      result.manual = true;
      let val = '';
      if (token.includes('=')) val = token.slice(token.indexOf('=') + 1);
      else if (i + 1 < tokens.length && !String(tokens[i + 1]).startsWith('-')) {
        val = tokens[i + 1];
        i += 1;
      }
      if (flag === '--fit-ctx') result.fitCtx = positiveNumber(val);
      else result.fitTarget = String(val || '');
    }
  }
  return result;
}

function explicitNgl(runtime, modelSettings) {
  const values = [modelSettings?.ngl, runtime?.ngl];
  for (const value of values) {
    const n = Number(value);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return -1;
}

function explicitCtx(runtime, modelSettings, defaultCtx) {
  const modelCtx = positiveNumber(modelSettings?.ctx);
  if (modelCtx > 0) return modelCtx;
  const runtimeCtx = positiveNumber(runtime?.ctx);
  if (runtimeCtx > 0 && runtimeCtx !== defaultCtx) return runtimeCtx;
  return 0;
}

/**
 * 计算本次启动的 fit 方案。
 * 返回的 args 只包含插件应追加的参数；手工 --fit 时为空，由 extraArgs 原样保留。
 */
export function resolveFitPlan({ runtime = {}, modelSettings = {}, extraArgs = '', defaultCtx = DEFAULT_RUNTIME_CTX } = {}) {
  const fitCtx = clampInt(runtime?.fitCtx, MIN_FIT_CTX, MAX_FIT_CTX, DEFAULT_FIT_CTX);
  const manual = parseFitArgs(extraArgs);
  if (manual.manual) {
    return {
      mode: manual.mode === 'off' ? 'off' : 'on',
      source: 'manual',
      reason: 'manual-extra-args',
      fitCtx: manual.fitCtx ? clampInt(manual.fitCtx, MIN_FIT_CTX, MAX_FIT_CTX, fitCtx) : fitCtx,
      fitTarget: manual.fitTarget || String(runtime?.fitTarget || ''),
      args: [],
    };
  }

  const configMode = String(runtime?.fit || 'auto').toLowerCase();
  const ngl = explicitNgl(runtime, modelSettings);
  const ctx = explicitCtx(runtime, modelSettings, defaultCtx);
  const explicit = ngl >= 0 || ctx > 0;
  let mode = 'on';
  let source = 'auto';
  let reason = 'default';
  if (configMode === 'on' || configMode === 'off') {
    mode = configMode;
    source = 'config';
    reason = `config-${configMode}`;
  } else if (explicit) {
    mode = 'off';
    reason = ngl >= 0 && ctx > 0 ? 'explicit-ngl-and-ctx' : ngl >= 0 ? 'explicit-ngl' : 'explicit-ctx';
  }

  const args = mode === 'on'
    ? ['--fit', 'on', '--fit-ctx', String(fitCtx)]
    : ['--fit', 'off'];
  const fitTarget = String(runtime?.fitTarget || '').trim();
  if (mode === 'on' && fitTarget) args.push('--fit-target', fitTarget);

  return { mode, source, reason, fitCtx, fitTarget, args };
}

/** 是否存在手工 --fit；面板用来提示“手工设置优先”。 */
export function hasManualFit(extraArgs) {
  return parseFitArgs(extraArgs).manual;
}

function deviceBytes(device) {
  if (!device || typeof device !== 'object') return 0;
  let sum = 0;
  for (const key of ['model', 'context', 'compute']) {
    const n = Number(device[key]);
    if (Number.isFinite(n) && n > 0) sum += n;
  }
  return sum;
}

/**
 * 把 /models.memory 归一成面板能直接显示的一组数。
 * llama.cpp 的 memory 里 min/max/effective 都是「n_ctx + devices[]」结构；
 * effective 缺失时才退回 max/min，并明确标注回退来源，不伪装成实测。
 */
export function summarizeMemory(memory) {
  if (!memory || typeof memory !== 'object') {
    return { available: false, status: '', nCtx: 0, bytes: 0, gb: 0, devices: 0, source: 'none' };
  }
  const source = memory.effective ? 'effective' : memory.max ? 'max' : memory.min ? 'min' : 'none';
  const node = memory[source] || null;
  const devices = Array.isArray(node?.devices) ? node.devices : [];
  let bytes = 0;
  for (const device of devices) bytes += deviceBytes(device);
  const nCtx = positiveNumber(node?.n_ctx);
  return {
    available: bytes > 0,
    status: String(memory.status || ''),
    nCtx,
    bytes,
    gb: Math.round((bytes / 1024 ** 3) * 100) / 100,
    devices: devices.length,
    source,
  };
}
