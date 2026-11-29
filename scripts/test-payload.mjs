// 上下文裁剪/输出预算回归：工具回合完整性 + 不超窗 + 小上下文下界收缩。
import { preparePayload } from '../src/gateway.mjs';
import { capabilitiesFor, estimateTokens } from '../src/capabilities.mjs';
import { loadConfig } from '../src/settings.mjs';

let checks = 0;
function ok(cond, label) {
  checks += 1;
  if (!cond) throw new Error('FAIL: ' + label);
}

const baseCfg = loadConfig();
const cfg = {
  ...baseCfg,
  gateway: {
    ...baseCfg.gateway,
    leanPrompt: true,
    leanThresholdChars: 100,
    maxConversationChars: 10,
    maxSystemChars: 100,
    maxOutputTokens: 32768,
    leanMaxOutputTokens: 4096,
  },
};
const caps = capabilitiesFor(
  { name: 'Qwen3.5 2B', paramsB: 2, supportsTools: true },
  { id: 'Q4_K_M', bits: 4, gb: 1.2 },
  { modelId: 'local-2b', contextLength: 4096 },
);
const st = { modelName: 'local-2b', modelId: 'local-2b', ctx: 4096, capabilities: caps };

const withTools = [
  { role: 'user', content: '旧问题' },
  { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 'c1', content: '工具结果' },
  { role: 'user', content: '最新问题' },
];
let out = preparePayload({ messages: withTools, max_tokens: 2048 }, cfg, st);
const leanMsgs = out.payload.messages;
const orphan = leanMsgs.findIndex((m, i) => m.role === 'tool' && (
  i === 0 || leanMsgs[i - 1].role !== 'assistant' || !Array.isArray(leanMsgs[i - 1].tool_calls) || !leanMsgs[i - 1].tool_calls.length
));
ok(orphan < 0, '裁剪后不存在孤儿 tool 消息');
ok(leanMsgs.some((m) => m.role === 'user' && m.content === '最新问题'), '保留最新用户问题');

// 预算小到连工具组都放不下时，整组丢弃。
const cfgTiny = { ...cfg, gateway: { ...cfg.gateway, maxConversationChars: 3 } };
out = preparePayload({ messages: withTools, max_tokens: 2048 }, cfgTiny, st);
ok(!out.payload.messages.some((m) => m.role === 'tool'), '工具组超预算时整组丢弃');

// 裁剪预算足够时应保留完整工具回合，而不是留下半组。
const cfgWide = { ...cfg, gateway: { ...cfg.gateway, maxConversationChars: 500 } };
out = preparePayload({ messages: withTools, max_tokens: 2048 }, cfgWide, st);
const kept = out.payload.messages;
const toolIdx = kept.findIndex((m) => m.role === 'tool');
ok(toolIdx > 0 && kept[toolIdx - 1].role === 'assistant' && Array.isArray(kept[toolIdx - 1].tool_calls) && kept[toolIdx - 1].tool_calls.length,
  '工具回合整组保留');

// ctx=4096 + 约 3500 token 输入：输出预算必须给输入让位。
const longText = '字'.repeat(5950);
ok(estimateTokens(longText) > 3400, '构造输入 token 足够大');
out = preparePayload({ messages: [{ role: 'user', content: longText }], max_tokens: 4096 }, cfg, st);
ok(out.payload.max_tokens <= 360, '输出预算被压到剩余上下文');
ok(out.payload.max_tokens >= 256, '输出预算保留下限');

// ctx=2048 时输出不能仍一口气给 2048。
const stSmall = { ...st, ctx: 2048, capabilities: capabilitiesFor({ name: 'Qwen3.5 2B', paramsB: 2, supportsTools: true }, { id: 'Q4', bits: 4, gb: 1.2 }, { modelId: 's', contextLength: 2048 }) };
out = preparePayload({ messages: [{ role: 'user', content: '你好' }], max_tokens: 2048 }, cfg, stSmall);
ok(out.payload.max_tokens <= 819, 'ctx=2048 时 max_tokens <= 819 | got=' + out.payload.max_tokens);

console.log(JSON.stringify({ checks }));
console.log('PAYLOAD TEST PASS');
