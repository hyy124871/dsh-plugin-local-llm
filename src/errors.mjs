// 本地供给层统一错误码：把 llama.cpp / fetch 的错误收敛成 Harness 可判断的
// 结构化错误。只负责分类与建议，不在这里重试或替 Harness 做业务决策。

export const ERROR_CODES = {
  LOCAL_OOM: {
    http: 503,
    retryable: true,
    suggestion: '显存/内存不足：换成更低量化档、减小上下文，或关闭其他占用显存的应用后重试。',
  },
  CTX_OVERFLOW: {
    http: 413,
    retryable: true,
    suggestion: '上下文超出本地模型窗口：已尝试压缩历史；仍失败时请新建会话或换长上下文模型。',
  },
  TOOL_PARSE_FAIL: {
    http: 502,
    retryable: true,
    suggestion: '本地模型没有按 Harness 的工具格式返回；请重试，或换支持工具调用的模型。',
  },
  SCHEMA_MISMATCH: {
    http: 502,
    retryable: true,
    suggestion: '结构化输出不符合 schema；请重试一次，或降低输出约束。',
  },
  ENGINE_TIMEOUT: {
    http: 504,
    retryable: true,
    suggestion: '本地推理超时：降低 max_tokens/上下文，或换更小的模型。',
  },
  ENGINE_UNAVAILABLE: {
    http: 503,
    retryable: true,
    suggestion: '本地推理进程短暂不可用：网关会先在同实例重试；仍失败请重启模型。',
  },
  MODEL_NOT_FOUND: {
    http: 404,
    retryable: false,
    suggestion: '先在「本地模型」设置页下载或导入模型。',
  },
  BAD_REQUEST: {
    http: 400,
    retryable: false,
    suggestion: '检查请求体、模型名与采样参数。',
  },
  GATEWAY_BUSY: {
    http: 503,
    retryable: true,
    suggestion: '本地模型正在处理其他请求；排队超时后再试。',
  },
  GATEWAY_ERROR: {
    http: 502,
    retryable: true,
    suggestion: '网关转发失败：查看 logs/requests.jsonl 或重启网关。',
  },
  READ_ONLY: {
    http: 403,
    retryable: false,
    suggestion: '只读模式已开启：先关闭只读模式，再执行写入 / 下载 / 启动操作。',
  },
  SENSITIVE_BLOCKED: {
    http: 400,
    retryable: false,
    suggestion: '输入命中敏感词过滤：请修改措辞，或由管理员调整敏感词表后再试。',
  },
  MINOR_BLOCKED: {
    http: 403,
    retryable: false,
    suggestion: '未成年人模式下已拦截图片/视频/音频生成；关闭该模式后再使用生成能力。',
  },
  CONFIRM_REQUIRED: {
    http: 400,
    retryable: false,
    suggestion: '该操作需要输入确认词；请按返回的 phrase 原文输入后再试。',
  },
};

export function localError(code, message, extra = {}) {
  const def = ERROR_CODES[code] || ERROR_CODES.GATEWAY_ERROR;
  const text = message || code;
  return {
    error: {
      message: text,
      type: code,
      code,
      retryable: def.retryable,
      suggestion: def.suggestion,
      ...extra,
    },
    http: def.http,
  };
}

function textOf(error) {
  return String(error?.message || error?.stack || error || '');
}

function memoryGB(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : undefined;
}

/** 从 llama.cpp 的分配失败文本里提取“这次要多少显存/内存”。 */
function parseNeedGB(text) {
  const m = String(text || '').match(/(?:failed to allocate|allocating|need(?:ed|s)?|required?|request(?:ed|ing)?)[^\d]{0,32}(\d+(?:\.\d+)?)\s*(GiB|GB|MiB|MB)/i);
  if (!m) return undefined;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return undefined;
  return memoryGB(/g/i.test(m[2]) ? n : n / 1024);
}

function oomExtra(text, context = {}) {
  const extra = {};
  const needGB = memoryGB(context.needGB) ?? parseNeedGB(text);
  const haveGB = memoryGB(context.haveGB) ?? memoryGB(context.availableGB)
    ?? memoryGB(context.vramGB) ?? memoryGB(context.freeGB);
  if (needGB !== undefined) extra.needGB = needGB;
  if (haveGB !== undefined) extra.haveGB = haveGB;
  if (context.stage) extra.stage = String(context.stage);
  return extra;
}

/** 把上游 HTTP / fetch / llama.cpp 文本归类为统一错误码。 */
export function classifyUpstream(error, context = {}) {
  const text = textOf(error);
  const status = Number(context.status) || 0;
  if (status === 404) return localError('MODEL_NOT_FOUND', text, { upstreamStatus: status });
  const OVERFLOW = /n_ctx|too many tokens|exceed(?:ed|s|ing)?[^.\n]*(?:context|n_ctx|token)|context[^.\n]*(?:size|window|length)[^.\n]*(?:exceed|overflow|too (?:large|long))|kv cache.*(?:full|overflow)/i;
  if (status === 400 && OVERFLOW.test(text)) {
    return localError('CTX_OVERFLOW', '上下文超出本地模型窗口：' + text.slice(0, 180), { upstreamStatus: status });
  }
  if (/out of memory|oom|failed to allocate|cuda error|vram|显存不足|内存不足|outofdevicememory|device memory allocation/i.test(text)) {
    return localError('LOCAL_OOM', '本地显存/内存不足：' + text.slice(0, 180), {
      upstreamStatus: status || undefined,
      ...oomExtra(text, context),
    });
  }
  // 超时判定必须先于泛化的 context/overflow：很多超时文本里也带 "context"，
  // 先判 context 会把 504 误报成 CTX_OVERFLOW。
  if (status === 504 || /timeout|timed out|abort|aborted|ECONNRESET|socket hang up|ENGINE_TIMEOUT/i.test(text)) {
    return localError('ENGINE_TIMEOUT', '本地推理超时或连接中断：' + text.slice(0, 180), { upstreamStatus: status || undefined });
  }
  if (OVERFLOW.test(text)) {
    return localError('CTX_OVERFLOW', '上下文超出本地模型窗口：' + text.slice(0, 180), { upstreamStatus: status || undefined });
  }
  if (/tool.*parse|function.*parse|invalid tool|tool_call/i.test(text)) {
    return localError('TOOL_PARSE_FAIL', '本地模型工具调用解析失败：' + text.slice(0, 180), { upstreamStatus: status || undefined });
  }
  if (/schema|json.*invalid|json parse|grammar/i.test(text)) {
    return localError('SCHEMA_MISMATCH', '结构化输出不符合约束：' + text.slice(0, 180), { upstreamStatus: status || undefined });
  }
  if (status === 502 || status === 503 || status === 504 || /fetch failed|ECONN|connect|terminated/i.test(text)) {
    return localError('ENGINE_UNAVAILABLE', '本地推理进程短暂不可用：' + text.slice(0, 180), { upstreamStatus: status || undefined });
  }
  if (status === 401 || status === 403) {
    return localError('BAD_REQUEST', '本地网关鉴权失败：' + text.slice(0, 180), { upstreamStatus: status });
  }
  if (status === 400) return localError('BAD_REQUEST', '本地模型拒绝了请求：' + text.slice(0, 180), { upstreamStatus: status });
  return localError('GATEWAY_ERROR', '本地网关错误：' + text.slice(0, 220), { upstreamStatus: status || undefined });
}
