// D5：上下文预算回归。三档水位、80% 提示、超窗/挤压，以及面板「已用」与
// stats.estimatedTokens 的一致性（同一个数直接抄，不二次估算）。
import { budgetView, budgetLevel, formatBudgetLine, formatTokenCount, BUDGET_WARN_PCT } from '../src/budget.mjs';
import { preparePayload } from '../src/gateway.mjs';
import { capabilitiesFor } from '../src/capabilities.mjs';
import { loadConfig } from '../src/settings.mjs';

let checks = 0;
function ok(cond, label) {
  checks += 1;
  if (!cond) throw new Error('FAIL: ' + label);
}

// ---- 数值格式 ----
ok(formatTokenCount(0) === '0', '0 显示为 0');
ok(formatTokenCount(999) === '999', '999 不加 K');
ok(formatTokenCount(1000) === '1K', '1000 → 1K');
ok(formatTokenCount(1500) === '1.5K', '1500 → 1.5K');
ok(formatTokenCount(65536) === '65.5K', '65536 → 65.5K | got=' + formatTokenCount(65536));
ok(formatTokenCount(1048576) === '1.05M', '1048576 → 1.05M | got=' + formatTokenCount(1048576));

// ---- 30% 水位 ----
const low = budgetView({ usedTokens: 300, outputTokens: 100, contextLimit: 1000, tokenSource: 'exact' });
ok(low.total === 1000, '上限 1000');
ok(low.used === 300, '已用 300');
ok(low.reserved === 100, '预测输出 100');
ok(low.remaining === 600, '剩余 = 1000 − 300 − 100 | got=' + low.remaining);
ok(low.headroom === 700, '输入余量 = 1000 − 300');
ok(low.usedPct === 30, '水位 30% | got=' + low.usedPct);
ok(low.level === 'ok', '30% 为 ok（绿）');
ok(!low.advice, '30% 不提示换会话');
ok(low.tokenSource === 'exact', 'tokenSource 原样透传');

// ---- 70% 水位 ----
const mid = budgetView({ usedTokens: 700, outputTokens: 100, contextLimit: 1000 });
ok(mid.remaining === 200, '70% 时剩余 200');
ok(mid.usedPct === 70, '水位 70%');
ok(mid.level === 'watch', '70% 为 watch（橙）');
ok(!mid.advice, '70% 未到 80%，不提示换会话');

// ---- 95% 水位 + 80% 提示 ----
const high = budgetView({ usedTokens: 950, outputTokens: 40, contextLimit: 1000 });
ok(high.remaining === 10, '95% 时剩余 10');
ok(high.usedPct === 95, '水位 95%');
ok(high.level === 'bad', '95% 为 bad（红）');
ok(high.advice.includes('建议新开会话或换长上下文模型'), '95% 给换会话提示 | got=' + high.advice);
ok(high.advice.includes('当前模型上限 1K'), '提示里带当前模型上限 | got=' + high.advice);

// 80% 是提示阈值；80% 仍是 watch，但已经该提示。
const atWarn = budgetView({ usedTokens: 800, outputTokens: 50, contextLimit: 1000 });
ok(BUDGET_WARN_PCT === 80, '提示阈值常量是 80');
ok(atWarn.usedPct === 80 && atWarn.level === 'watch', '80% 仍是 watch');
ok(Boolean(atWarn.advice), '80% 起提示换会话');

// ---- 超窗与挤压 ----
const over = budgetView({ usedTokens: 1200, outputTokens: 100, contextLimit: 1000 });
ok(over.overflow === true, '输入超过上限标 overflow');
ok(over.level === 'over', '超窗为 over（红）');
ok(over.remaining === 0, '超窗时剩余不为负');
ok(over.usedPct === 120, '超窗水位可 >100 | got=' + over.usedPct);

const squeeze = budgetView({ usedTokens: 700, outputTokens: 400, contextLimit: 1000 });
ok(squeeze.squeezed === true, '输入 + 输出 > 上限标 squeezed');
ok(squeeze.remaining === 0, '挤压时剩余不为负');
ok(squeeze.overflow === false, '输入未超限，只是输出挤占');

// ---- 未运行 / 未知上限 ----
const unknown = budgetView({ usedTokens: 0, outputTokens: 0, contextLimit: 0 });
ok(unknown.level === 'unknown', '没有实际上限时为 unknown');
ok(unknown.advice === '', 'unknown 不提示换会话');
ok(formatBudgetLine(unknown).includes('模型未运行'), '未知上限的摘要说明原因');

const line = formatBudgetLine(high);
ok(line.includes('已用 950') || line.includes('已用 0.95K') || line.includes('已用 950'), '摘要包含已用 | got=' + line);
ok(line.includes('剩余'), '摘要包含剩余');
ok(line.includes('预测输出'), '摘要包含预测输出');

// ---- 与 preparePayload 的 stats.estimatedTokens 对齐（验收条件）----
const baseCfg = loadConfig();
const cfg = { ...baseCfg, gateway: { ...baseCfg.gateway, leanPrompt: true, leanThresholdChars: 18000 } };
const caps = capabilitiesFor(
  { name: 'Qwen3.5 2B', paramsB: 2, supportsTools: true },
  { id: 'Q4_K_M', bits: 4, gb: 1.2 },
  { modelId: 'local-2b', contextLength: 8192 },
);
const st = { modelName: 'local-2b', modelId: 'local-2b', ctx: 8192, capabilities: caps };

function budgetFromStats(stats) {
  return budgetView({
    usedTokens: stats.estimatedTokens,
    outputTokens: stats.maxTokens,
    contextLimit: stats.ctx || st.ctx,
    tokenSource: stats.tokenSource,
  });
}

const shortReq = preparePayload({ messages: [{ role: 'user', content: '你好，介绍一下你自己。' }], max_tokens: 2048 }, cfg, st);
const shortBudget = budgetFromStats(shortReq.stats);
ok(shortBudget.used === shortReq.stats.estimatedTokens, '面板已用 === stats.estimatedTokens（短请求）| ' + shortBudget.used + ' vs ' + shortReq.stats.estimatedTokens);
ok(shortBudget.reserved === shortReq.stats.maxTokens, '预测输出 === stats.maxTokens（短请求）');
ok(shortBudget.total === 8192, '上限取请求 ctx');
ok(shortBudget.usedPct === Math.round((shortReq.stats.estimatedTokens / 8192) * 1000) / 10, '水位按同一 token 计算');
ok(shortBudget.remaining === 8192 - shortReq.stats.estimatedTokens - shortReq.stats.maxTokens, '剩余算式一致');
ok(shortBudget.level === budgetLevel(shortBudget.usedPct, { total: 8192, used: shortReq.stats.estimatedTokens }), 'level 与水位一致');

// 精简路径：stats.estimatedTokens 在压缩后会被重算，预算必须跟着重算后的值。
const longText = '这是一段用来触发精简的中文材料。'.repeat(1200);
const leanReq = preparePayload({ messages: [{ role: 'user', content: longText }], max_tokens: 4096 }, cfg, st);
ok(leanReq.stats.lean || leanReq.stats.sectionTrimmed, '超长请求触发压缩');
const leanBudget = budgetFromStats(leanReq.stats);
ok(leanBudget.used === leanReq.stats.estimatedTokens, '面板已用 === 压缩后的 estimatedTokens | ' + leanBudget.used + ' vs ' + leanReq.stats.estimatedTokens);
ok(leanBudget.reserved === leanReq.stats.maxTokens, '压缩后预测输出 === stats.maxTokens');
ok(leanBudget.used < 8192, '压缩后已用不会超过窗口');

console.log(JSON.stringify({ checks }));
console.log('BUDGET TEST PASS');
