// W2-D3：给滑动窗口模型接上 --ctx-checkpoints。
//
// llama.cpp 的检查点只对 SWA（sliding window attention）模型有意义：
// 每次上下文滚过窗口后，运行时可以在旧位置上留一个 KV 快照，下一次长对话
// 从最近的检查点继续，而不是从头重算。Spark-X2.6 是 7 层全注意力 + 21 层
// 512 窗口的混合结构，正是这个参数的典型对象。
//
// 策略与 fit/parallel 保持同一套写法：
// - auto：只对检测到的滑窗模型追加 --ctx-checkpoints 8，普通模型不追加；
// - manual：按配置的 0–64 固定值追加，0 表示关闭；
// - extraArgs 手工写参数时完全尊重手工值，插件不重复追加；
// - diskinfer 有自己的上下文管理，不叠加 llama.cpp 检查点。

export const MIN_CTX_CHECKPOINTS = 0;
export const MAX_CTX_CHECKPOINTS = 64;
export const DEFAULT_CTX_CHECKPOINTS = 8;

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

/** 兼容 llama.cpp 的三个写法：--ctx-checkpoints / --swa-checkpoints / -ctxcp。 */
function isCheckpointFlag(flag) {
  return flag === '--ctx-checkpoints' || flag === '--swa-checkpoints' || flag === '-ctxcp';
}

/**
 * 判断一个模型是不是滑窗模型。
 *
 * GGUF 元数据优先：sliding_window > 0 且带 sliding_window_pattern 时最可靠。
 * 元数据缺失时再按架构名/模型名兜底（Spark2_5 的目录名和 arch 都含 spark）。
 */
export function isSlidingWindowModel(model = {}, meta = {}) {
  const arch = String(meta.arch || model.arch || '').toLowerCase();
  const name = [meta.name, model.name, model.modelId, model.path]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  const window = Number(meta.slidingWindow) || 0;
  const pattern = Array.isArray(meta.slidingWindowPattern) && meta.slidingWindowPattern.length > 0;
  if (window > 0 && pattern) return true;
  if (/spark/.test(arch)) return true;
  // 名称兜底只认 Spark-X2.6/独立 Spark；GLM 的「DGX Spark」是硬件型号，不是滑窗架构。
  if (/spark[\s_-]?x2[._-]?6/.test(name)) return true;
  return /(?:^|[^a-z0-9])spark(?:[^a-z0-9]|$)/.test(name) && !/dgx[\s_-]*spark/.test(name);
}

/**
 * 解析 extraArgs 里的手工检查点参数。
 * manual=false 表示没有手工干预；checkpoints=0 表示手工写了参数但没给合法值。
 */
export function parseCheckpointArgs(value) {
  const tokens = splitArgs(value);
  const result = { manual: false, checkpoints: 0 };
  for (let i = 0; i < tokens.length; i += 1) {
    const token = String(tokens[i] || '');
    const flag = token.split('=')[0];
    if (!isCheckpointFlag(flag)) continue;
    result.manual = true;
    let raw = '';
    if (token.includes('=')) raw = token.slice(token.indexOf('=') + 1);
    else if (i + 1 < tokens.length && !String(tokens[i + 1]).startsWith('-')) {
      raw = tokens[i + 1];
      i += 1;
    }
    const n = Number(raw);
    if (Number.isFinite(n) && n >= MIN_CTX_CHECKPOINTS) {
      result.checkpoints = clampInt(n, MIN_CTX_CHECKPOINTS, MAX_CTX_CHECKPOINTS, 0);
    }
    continue;
  }
  return result;
}

/**
 * 给出本次启动的检查点方案。
 *
 * 返回的 args 只包含插件自己该追加的参数；手工模式返回空数组，
 * 避免和 extraArgs 里的同名参数重复。
 */
export function resolveCheckpointPlan({ runtime = {}, extraArgs = '', meta = {}, model = {}, engine = 'llamacpp' } = {}) {
  if (engine === 'diskinfer') {
    return {
      checkpoints: 0,
      source: 'engine',
      reason: 'diskinfer',
      sliding: false,
      mode: 'off',
      args: [],
    };
  }

  const manual = parseCheckpointArgs(extraArgs);
  if (manual.manual) {
    return {
      checkpoints: manual.checkpoints,
      source: 'manual',
      reason: 'extra-args',
      sliding: isSlidingWindowModel(model, meta),
      mode: 'manual',
      args: [],
    };
  }

  const mode = ['auto', 'manual'].includes(runtime.ctxCheckpointsMode) ? runtime.ctxCheckpointsMode : 'auto';
  const sliding = isSlidingWindowModel(model, meta);
  if (mode === 'manual') {
    const n = clampInt(runtime.ctxCheckpoints, MIN_CTX_CHECKPOINTS, MAX_CTX_CHECKPOINTS, DEFAULT_CTX_CHECKPOINTS);
    return {
      checkpoints: n,
      source: 'config',
      reason: 'manual',
      sliding,
      mode,
      args: n > 0 ? ['--ctx-checkpoints', String(n)] : [],
    };
  }

  if (!sliding) {
    return {
      checkpoints: 0,
      source: 'default',
      reason: 'not-sliding-window',
      sliding: false,
      mode,
      args: [],
    };
  }
  return {
    checkpoints: DEFAULT_CTX_CHECKPOINTS,
    source: 'auto',
    reason: 'sliding-window',
    sliding: true,
    mode,
    args: ['--ctx-checkpoints', String(DEFAULT_CTX_CHECKPOINTS)],
  };
}

/** 把方案翻译成 llama-server 启动参数；手工模式不重复追加。 */
export function checkpointArgs(plan = {}) {
  if (plan.source === 'manual') return [];
  const n = clampInt(plan.checkpoints, MIN_CTX_CHECKPOINTS, MAX_CTX_CHECKPOINTS, 0);
  return n > 0 ? ['--ctx-checkpoints', String(n)] : [];
}
