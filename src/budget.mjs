// D5：上下文预算视图（已用 / 剩余 / 预测输出）。
// 纯函数，snapshot 与面板共用；「已用」直接取最近一次请求的 stats.estimatedTokens，
// 不再二次估算，保证面板数字与网关日志逐字一致。

export const BUDGET_WARN_PCT = 80;

export function formatTokenCount(value) {
  const n = Math.max(0, Math.round(Number(value) || 0));
  if (n >= 1000000) {
    const m = Math.round((n / 1000000) * 100) / 100;
    return (Number.isInteger(m) ? String(m) : m.toFixed(2)) + 'M';
  }
  if (n >= 1000) {
    const k = Math.round((n / 1000) * 10) / 10;
    return (Number.isInteger(k) ? String(k) : k.toFixed(1)) + 'K';
  }
  return String(n);
}

// 水位配色只有四档，面板按 level 映射颜色：
// ok → 绿、watch → 橙、bad → 红、over → 红（超出窗口）。
export function budgetLevel(usedPct, { total = 0, used = 0 } = {}) {
  if (Number(total) <= 0) return 'unknown';
  if (Number(used) > Number(total)) return 'over';
  if (Number(usedPct) >= 85) return 'bad';
  if (Number(usedPct) >= 60) return 'watch';
  return 'ok';
}

function sectionTokens(report, used) {
  const total = Number(used) || 0;
  const raw = [
    ['system', Number(report?.system?.afterChars ?? report?.system?.beforeChars) || 0],
    ['history', Number(report?.history?.afterChars ?? report?.history?.beforeChars) || 0],
    ['tools', Number(report?.tool?.afterChars ?? report?.tool?.beforeChars) || 0],
  ];
  const chars = raw.reduce((n, [, value]) => n + value, 0);
  if (!chars || !total) return { system: 0, history: 0, tools: 0, sectionTotal: 0 };
  let left = total;
  const out = {};
  raw.forEach(([key, value], index) => {
    const n = index === raw.length - 1
      ? left
      : Math.max(0, Math.round((value / chars) * total));
    out[key] = n;
    left -= n;
  });
  return { ...out, sectionTotal: total };
}

export function budgetView({
  usedTokens = 0,
  outputTokens = 0,
  contextLimit = 0,
  tokenSource = 'estimate',
  modelName = '',
  at = '',
  requested = false,
  sections = null,
} = {}) {
  const total = Math.max(0, Math.round(Number(contextLimit) || 0));
  const used = Math.max(0, Math.round(Number(usedTokens) || 0));
  const reserved = Math.max(0, Math.round(Number(outputTokens) || 0));
  const usedPct = total > 0 ? Math.round((used / total) * 1000) / 10 : 0;
  const reservedPct = total > 0 ? Math.round((reserved / total) * 1000) / 10 : 0;
  // 剩余 = 上限 − 已用 − 预测输出；headroom 只看输入，用来说明「还能再塞多少历史」。
  const remaining = Math.max(0, total - used - reserved);
  const headroom = Math.max(0, total - used);
  const overflow = total > 0 && used > total;
  const squeezed = total > 0 && !overflow && used + reserved > total;
  const level = budgetLevel(usedPct, { total, used });
  const advice = total > 0 && usedPct >= BUDGET_WARN_PCT
    ? `建议新开会话或换长上下文模型（当前模型上限 ${formatTokenCount(total)}）`
    : '';
  const pieces = sectionTokens(sections, used);
  return {
    total,
    used,
    reserved,
    output: reserved,
    remaining,
    headroom,
    usedPct,
    reservedPct,
    overflow,
    squeezed,
    level,
    advice,
    tokenSource: tokenSource === 'exact' ? 'exact' : 'estimate',
    modelName: String(modelName || ''),
    at: String(at || ''),
    requested: Boolean(requested || at),
    system: pieces.system,
    history: pieces.history,
    tools: pieces.tools,
    sections: {
      system: pieces.system,
      history: pieces.history,
      tools: pieces.tools,
    },
  };
}

export function formatBudgetLine(view) {
  const v = view || {};
  if (!Number(v.total)) return '预算：模型未运行，暂无实际窗口';
  return '预算：已用 ' + formatTokenCount(v.used) + ' / ' + formatTokenCount(v.total)
    + '（' + v.usedPct + '%） · 剩余 ' + formatTokenCount(v.remaining)
    + ' · 预测输出 ' + formatTokenCount(v.reserved)
    + (v.tokenSource === 'exact' ? ' · 精确计数' : ' · 估算');
}
