// D3：上下文只有一个真相来源——llama-server 起来之后 /props 报的 n_ctx。
// GGUF 元数据里的 contextLength 是“模型能做多大”，不是“这台机器这次开了多大”。
// 以前把声明值当实际值写给 Harness，结果 1M 声明的模型在 16GB 机器上被当成 1M 用，
// 工具定义和系统提示按 1M 塞，最后 400 或输出 1 token。这里把两者彻底分开。

export const CONTEXT_SOURCE = Object.freeze({
  PROBE: 'probe',
  METADATA: 'metadata',
});

function positiveInt(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * 合并“请求的 ctx / 探针结果 / GGUF 声明”，给出一份可展示、可下发的上下文视图。
 *
 * - 探针成功：effective = probed.nCtx，source = 'probe'；declared 保留 GGUF 声明上限。
 * - 探针失败：effective 回退到这次启动真正传给 llama-server 的 -c 值（requested），
 *   source = 'metadata'，并带上失败原因，绝不把声明值伪装成实际值。
 */
export function resolveContextView({ requestedCtx = 0, probed = null, metaContextLength = 0, fallbackCtx = 0 } = {}) {
  const declaredRaw = Math.max(positiveInt(metaContextLength), positiveInt(probed?.nCtxTrain));
  const requested = positiveInt(requestedCtx);
  const fallback = requested || positiveInt(fallbackCtx) || declaredRaw;
  if (probed && probed.ok && positiveInt(probed.nCtx) > 0) {
    const effective = positiveInt(probed.nCtx);
    return {
      effective,
      declared: Math.max(declaredRaw, effective),
      source: CONTEXT_SOURCE.PROBE,
      requested,
      adjusted: requested > 0 && requested !== effective,
      reason: '',
    };
  }
  const effective = fallback;
  return {
    effective,
    declared: Math.max(declaredRaw, effective),
    source: CONTEXT_SOURCE.METADATA,
    requested,
    adjusted: false,
    reason: String(probed?.reason || probed?.error || (probed ? 'probe-failed' : 'probe-unavailable')),
  };
}

/**
 * 从落盘的 server.json 或内存里的 server 状态还原同一份视图，
 * 供面板 / snapshot 使用：重启插件后不需要再探一次也能说清来源。
 */
export function contextViewFromServer(server = {}, declaredContextLength = 0) {
  const effective = positiveInt(server.ctx);
  const declared = Math.max(positiveInt(declaredContextLength), positiveInt(server.nativeContextLength), effective);
  const source = server.ctxSource === CONTEXT_SOURCE.PROBE
    || (!server.ctxSource && server.probeSource === CONTEXT_SOURCE.PROBE)
    ? CONTEXT_SOURCE.PROBE
    : CONTEXT_SOURCE.METADATA;
  return {
    effective,
    declared,
    source,
    requested: positiveInt(server.ctxRequested),
    adjusted: Boolean(server.ctxAdjusted) || (positiveInt(server.ctxRequested) > 0 && positiveInt(server.ctxRequested) !== effective),
    reason: String(server.probeReason || server.ctxReason || ''),
  };
}

/**
 * 面板文案：运行中显示「实际 65536（GGUF 声明 262144）」；
 * 两者相同只显示实际值；回退时明确写“未探针”。
 */
export function formatContextLabel(view = {}) {
  const effective = positiveInt(view.effective);
  const declared = positiveInt(view.declared);
  if (!effective) return '上下文未知';
  const base = `实际 ${effective}`;
  const declaredPart = declared > effective ? `（GGUF 声明 ${declared}）` : '';
  if (view.source === CONTEXT_SOURCE.PROBE) return base + declaredPart;
  return base + declaredPart + '（未探针，来自启动值）';
}
