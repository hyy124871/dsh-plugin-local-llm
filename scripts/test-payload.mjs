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
    compactSystemChars: 6000,
    compactHistoryChars: 12000,
    compactToolChars: 4000,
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

// D4：工具结果超预算时只截断内容，不把整个工具回合丢掉（丢掉会让模型看不到刚查到的数据）。
const cfgTiny = { ...cfg, gateway: { ...cfg.gateway, compactHistoryChars: 500, compactToolChars: 120 } };
const longToolMessages = [
  { role: 'user', content: '旧问题' },
  { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 'c1', content: '工具结果'.repeat(100) },
  { role: 'user', content: '最新问题' },
];
out = preparePayload({ messages: longToolMessages, max_tokens: 2048 }, cfgTiny, st);
const tinyTool = out.payload.messages.find((m) => m.role === 'tool');
ok(Boolean(tinyTool), '工具结果超预算时仍然保留工具消息');
ok(tinyTool && tinyTool.content.length <= 120, '工具结果被截到预算内 | got=' + (tinyTool ? tinyTool.content.length : -1));
ok(tinyTool && tinyTool.tool_call_id === 'c1', '截断后 tool_call_id 不变');

// 裁剪预算足够时应保留完整工具回合，而不是留下半组。
const cfgWide = { ...cfg, gateway: { ...cfg.gateway, maxConversationChars: 500 } };
out = preparePayload({ messages: withTools, max_tokens: 2048 }, cfgWide, st);
const kept = out.payload.messages;
const toolIdx = kept.findIndex((m) => m.role === 'tool');
ok(toolIdx > 0 && kept[toolIdx - 1].role === 'assistant' && Array.isArray(kept[toolIdx - 1].tool_calls) && kept[toolIdx - 1].tool_calls.length,
  '工具回合整组保留');

// ctx=4096 + 大量输入：精简后要按新的输入量重算输出预算，不能停在 1 token。
const longText = '字'.repeat(5950);
ok(estimateTokens(longText) > 3400, '构造输入 token 足够大');
out = preparePayload({ messages: [{ role: 'user', content: longText }], max_tokens: 4096 }, cfg, st);
ok(out.payload.max_tokens <= 1024, '输出预算不超过 ctx/4 | got=' + out.payload.max_tokens);
ok(out.payload.max_tokens >= 256, '输出预算保留下限 | got=' + out.payload.max_tokens);
ok(out.payload.max_tokens > 1, '精简后不会只剩 1 token');
ok(out.stats.lean === true && out.payload.cache_prompt === true, '精简/裁剪请求默认保留 cache_prompt，靠 LCP 复用前缀');
const leanLegacy = preparePayload({ messages: [{ role: 'user', content: longText }], max_tokens: 4096 }, { ...cfg, gateway: { ...cfg.gateway, cacheBypassOnCompact: true } }, st);
ok(leanLegacy.payload.cache_prompt === false, '显式开关时精简请求关闭 cache_prompt');

const shortOut = preparePayload({ messages: [{ role: 'user', content: '你好' }], max_tokens: 512 }, cfg, st);
ok(shortOut.payload.cache_prompt !== false, '正常短请求保留 cache_prompt');

// R1 14B 现场回归：8K 上下文 + 31 个工具，Harness 因溢出只给 1 token；
// 网关精简后必须恢复出可用的输出预算。
const manyTools = Array.from({ length: 31 }, (_, i) => ({
  type: 'function',
  function: { name: 'tool_' + i, description: '工具说明 '.repeat(80), parameters: { type: 'object', properties: {} } },
}));
out = preparePayload({
  messages: [{ role: 'system', content: '系统提示'.repeat(400) }, { role: 'user', content: '介绍一下你自己' }],
  tools: manyTools,
  max_tokens: 1,
  max_completion_tokens: 1,
}, cfg, { ...st, ctx: 8192, capabilities: capabilitiesFor({ name: 'DeepSeek R1 Distill Qwen 14B', paramsB: 14 }, { id: 'Q4_K_M', bits: 4, gb: 8.4 }, { modelId: 'r1-14b', contextLength: 8192, chatTemplate: '<no tools loop>' }) });
ok(out.stats.lean, '8K + 31 工具触发精简');
ok(out.payload.max_tokens > 1, 'R1 1-token 预算被恢复 | got=' + out.payload.max_tokens);
ok(out.payload.max_tokens <= 1024, '恢复后的预算不超过 8K 的 1/4 | got=' + out.payload.max_tokens);
ok(out.payload.max_completion_tokens === out.payload.max_tokens, 'max_completion_tokens 必须同步 | got=' + out.payload.max_completion_tokens);

// 短请求不触发精简时，1-token 也必须恢复；Harness 新协议只带 max_completion_tokens 时不能漏。
out = preparePayload({
  messages: [{ role: 'user', content: '你好' }],
  max_tokens: 1,
  max_completion_tokens: 1,
}, cfg, st);
ok(!out.stats.lean, '短请求不触发精简');
ok(out.payload.max_tokens >= 256, '非精简路径也恢复 1-token | got=' + out.payload.max_tokens);
ok(out.payload.max_completion_tokens === out.payload.max_tokens, '非精简路径 max_completion_tokens 必须同步 | got=' + out.payload.max_completion_tokens);

// ctx=2048 时输出不能仍一口气给 2048。
const stSmall = { ...st, ctx: 2048, capabilities: capabilitiesFor({ name: 'Qwen3.5 2B', paramsB: 2, supportsTools: true }, { id: 'Q4', bits: 4, gb: 1.2 }, { modelId: 's', contextLength: 2048 }) };
out = preparePayload({ messages: [{ role: 'user', content: '你好' }], max_tokens: 2048 }, cfg, stSmall);
ok(out.payload.max_tokens <= 819, 'ctx=2048 时 max_tokens <= 819 | got=' + out.payload.max_tokens);

// Harness 会追加第二条 system（运行上下文/提醒）。Qwen 模板要求 system 只能在开头，
// 网关必须把后续 system 合并到 messages[0]，不能留在 history 里触发 500。
const multiSystem = [
  { role: 'system', content: '主系统提示' },
  { role: 'user', content: '制作一个番茄闹钟插件' },
  { role: 'system', content: '额外的运行规则' },
  { role: 'developer', content: '开发者补充规则' },
  { role: 'assistant', content: '收到' },
  { role: 'user', content: '继续' },
];
out = preparePayload({ messages: multiSystem, max_tokens: 1024 }, cfg, st);
const ordered = out.payload.messages;
ok(ordered[0] && ordered[0].role === 'system', 'system 必须在 messages[0]');
ok(ordered.filter((m) => m.role === 'system' || m.role === 'developer').length === 1, '只允许一条 system');
ok(ordered[0].content.includes('主系统提示'), '保留第一条 system');
ok(ordered[0].content.includes('额外的运行规则'), '第二条 system 合并进开头');
ok(ordered[0].content.includes('开发者补充规则'), 'developer 规则合并进开头');
ok(!ordered.slice(1).some((m) => m.role === 'system' || m.role === 'developer'), 'history 中不再有 system');

// 短请求走非精简路径，也必须做同样的 system 归一化（截图里的 502 正是这条路径）。
const cfgNoLean = { ...cfg, gateway: { ...cfg.gateway, leanThresholdChars: 18000, autoCompact: false } };
out = preparePayload({ messages: multiSystem, max_tokens: 1024 }, cfgNoLean, st);
ok(!out.stats.lean, '短请求走非精简路径');
const plainOrdered = out.payload.messages;
ok(plainOrdered[0] && plainOrdered[0].role === 'system', '非精简路径 system 在 messages[0]');
ok(plainOrdered.filter((m) => m.role === 'system' || m.role === 'developer').length === 1, '非精简路径只允许一条 system');
ok(plainOrdered[0].content.includes('额外的运行规则'), '非精简路径合并第二条 system');

// 大众默认档：64K 上下文 + 31 个工具不应被当成“小模型”剪掉工具或压低输入。
const cfgPublic = {
  ...cfg,
  gateway: {
    ...cfg.gateway,
    leanPromptRatio: 0.65,
    leanThresholdChars: 0,
    autoCompact: true,
    compactSystemChars: 16000,
    compactHistoryChars: 32000,
    compactToolChars: 24000,
    maxNativeTools: 0,
    maxOutputTokens: 32768,
    leanMaxOutputTokens: 16384,
  },
};
const st64 = {
  ...st,
  ctx: 65536,
  capabilities: capabilitiesFor(
    { name: 'Qwen3.5 7B', paramsB: 7, supportsTools: true },
    { id: 'Q4_K_M', bits: 4, gb: 4.5 },
    { modelId: 'local-7b', contextLength: 65536 },
  ),
};
out = preparePayload({
  messages: [{ role: 'system', content: '系统提示'.repeat(200) }, { role: 'user', content: '制作一个番茄闹钟插件' }],
  tools: manyTools,
  max_tokens: 20000,
}, cfgPublic, st64);
ok(!out.stats.lean, '64K + 31 工具不应触发精简 | lean=' + out.stats.lean);
ok(Array.isArray(out.payload.tools) && out.payload.tools.length === 31, '默认保留完整 31 个工具 | got=' + (out.payload.tools || []).length);
ok(out.payload.max_tokens === 20000, '大窗口输出预算可到 20000 | got=' + out.payload.max_tokens);
ok(out.stats.inputBudget === Math.floor(65536 * 0.65), '输入预算按 ctx 比例计算 | got=' + out.stats.inputBudget);

// Harness 压缩历史后可能留下没有对应 assistant tool_calls 的 tool 消息；
// 原生路径不能把它直接发给 llama-server，否则模板会 500。降级成 user 文本。
const orphanToolMessages = [
  { role: 'system', content: '你是助手' },
  { role: 'user', content: '读取文件' },
  { role: 'assistant', content: '', tool_calls: [{ id: 'call_ok', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 'call_ok', name: 'read_file', content: '正常结果' },
  { role: 'assistant', content: '', tool_calls: [{ id: 'call_lost', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 'call_lost', name: 'read_file', content: '正常结果二' },
  { role: 'tool', tool_call_id: 'call_ghost', name: 'read_file', content: '孤儿工具结果' },
  { role: 'user', content: '继续' },
];
out = preparePayload({
  messages: orphanToolMessages,
  tools: [manyTools[0]],
  max_tokens: 1024,
}, cfgPublic, st64);
ok(!out.payload.messages.some((m) => m.role === 'tool' && m.tool_call_id === 'call_ghost'), '孤儿 tool 消息不会原样发送');
ok(out.payload.messages.some((m) => m.role === 'user' && m.content.includes('孤儿工具结果')), '孤儿结果降级为 user 文本保留内容');

console.log(JSON.stringify({ checks }));
console.log('PAYLOAD TEST PASS');
