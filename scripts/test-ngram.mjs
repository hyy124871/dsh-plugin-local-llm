// W2-D4：ngram 免草稿档的纯函数回归。不启动 llama-server，不占显存。
// 实测数据来自 2026-12-10 本机 Qwen3.5-0.8B + llama-server b12606：
// 普通对话 drafts 0；长重复前缀 drafts 64 / accepted 5（7.8%）。
import {
  NGRAM_DEFAULTS,
  normalizeNgramConfig,
  modelParamsB,
  analyzeRepeat,
  ngramAdvice,
  parseSpecMetrics,
  specWindow,
  specFromTimings,
} from '../src/spec.mjs';
import { startRequest, finishRequest, metricsSnapshot } from '../src/metrics.mjs';

let checks = 0;
function ok(cond, label) {
  checks += 1;
  if (!cond) throw new Error('FAIL: ' + label);
}
function eq(a, b, label) {
  ok(JSON.stringify(a) === JSON.stringify(b), label + ' | got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b));
}

eq(NGRAM_DEFAULTS, { min: 48, max: 64, match: 24 }, '默认阈值与计划 48/64/24 一致');
eq(normalizeNgramConfig({ ngramMin: 2, ngramMax: 200, ngramMatch: 300 }), { min: 4, max: 128, match: 64 }, '阈值收敛到安全范围');
eq(normalizeNgramConfig({ ngramMin: 64, ngramMax: 48, ngramMatch: 24 }), { min: 64, max: 64, match: 24 }, 'n-max 不得小于 n-min');

eq(modelParamsB({ name: 'Qwen3.5-0.8B' }), 0.8, '从模型名识别 0.8B');
eq(modelParamsB({ label: 'MiniCPM5-2B' }), 2, '从标签识别 2B');
eq(modelParamsB({ paramsB: 0.8 }), 0.8, '优先读 paramsB');

const block = '本地模型在笔记本上运行时，最贵的不是权重读取，而是每一轮都要重新计算长上下文。把重复出现的前缀缓存下来，下一次遇到同样的开头就可以直接复用中间状态，减少提示处理时间。投机解码进一步利用重复文本里的连续片段：先猜一小段，再让目标模型一次性验证，猜对就省掉多次前向计算。';
const repeated = analyzeRepeat([{ role: 'user', content: '请原样续写。\n' + block + '\n' + block + '\n' + block.slice(0, 80) }]);
ok(repeated.longRepeat, '长重复段落被识别');
ok(repeated.prefixChars >= 48, '重复前缀长度足够');
eq(analyzeRepeat([{ role: 'user', content: '你好，请用一句话介绍你自己。' }]).longRepeat, false, '普通短对话不算长重复');

const smallAdvice = ngramAdvice({ paramsB: 0.8, specType: 'auto', messages: [{ role: 'user', content: '请原样续写。\n' + block + '\n' + block + '\n' + block.slice(0, 80) }] });
ok(smallAdvice.suggest, '0.8B + 长重复前缀 → 建议 ngram-mod');
const bigAdvice = ngramAdvice({ paramsB: 2, specType: 'auto', messages: [{ role: 'user', content: block + '\n' + block }] });
eq(bigAdvice.suggest, false, '2B 及以上不自动建议');
const activeAdvice = ngramAdvice({ paramsB: 0.8, specType: 'ngram-mod', messages: [{ role: 'user', content: block + '\n' + block }] });
eq(activeAdvice.suggest, false, '已经启用时不再重复建议');

const metrics = parseSpecMetrics([
  '# HELP llamacpp:spec_decode_num_draft_tokens_total ...',
  'llamacpp:spec_decode_num_draft_tokens_total 64',
  'llamacpp:spec_decode_num_accepted_tokens_total 5',
  'llamacpp:spec_decode_num_drafts_total 1',
].join('\n'));
eq(metrics, { draftTokens: 64, acceptedTokens: 5, steps: 1 }, '解析 /metrics 投机计数器');
eq(specWindow({ draftTokens: 0, acceptedTokens: 0, steps: 0 }, metrics), { draftTokens: 64, acceptedTokens: 5, steps: 1, acceptRatePct: 7.8 }, '本次窗口接受率 7.8%');
eq(specWindow(metrics, metrics).draftTokens, 0, '没有新草稿时差值为 0');
eq(specFromTimings({ draft_n: 64, draft_n_accepted: 5 }), { draftTokens: 64, acceptedTokens: 5, steps: 0, acceptRatePct: 7.8 }, 'timings 兜底字段');

const metricId = startRequest({ model: 'test', route: 'direct', stream: true });
finishRequest(metricId, {
  status: 'ok',
  promptTokens: 10,
  completionTokens: 20,
  spec: { draftTokens: 64, acceptedTokens: 5, steps: 1, acceptRatePct: 7.8 },
});
const snap = metricsSnapshot();
eq(snap.spec.draftTokens, 64, 'metrics 汇总 drafts');
eq(snap.spec.acceptedTokens, 5, 'metrics 汇总 accepted');
eq(snap.spec.acceptRatePct, 7.8, 'metrics 汇总接受率');
eq(snap.recent[0].spec.draftTokens, 64, 'recent 行保留 spec');

console.log('test-ngram PASS · ' + checks + ' checks');
