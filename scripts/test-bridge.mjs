// 工具桥接回归：小模型不宣称工具时注入文本工具目录、移除原生 tools；
// 原生工具模型不注入；工具输出解析和 schema 校验保持一致。
import { preparePayload } from '../src/gateway.mjs';
import { parseToolCalls, validateJsonSchema } from '../src/supply.mjs';

let checks = 0;
function ok(v, label) { checks += 1; if (!v) throw new Error('FAIL: ' + label); }
function eq(a, b, label) { ok(a === b, label + ' got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b)); }

const tools = [{
  type: 'function',
  function: {
    name: 'read_file',
    description: '读取一个文本文件',
    parameters: { type: 'object', properties: { path: { type: 'string' }, limit: { type: 'integer' } }, required: ['path'] },
  },
}];
const cfg = {
  gateway: {
    toolBridge: true,
    toolBridgeMaxChars: 3200,
    maxOutputTokens: 4096,
    leanMaxOutputTokens: 4096,
    leanThresholdChars: 18000,
    leanPrompt: true,
    autoCompact: true,
    compactSystemChars: 6000,
    compactHistoryChars: 12000,
    compactToolChars: 8000,
    showThinking: false,
    thinkingBudget: 512,
  },
  harness: { reasoningEffort: 'none' },
};
const base = {
  modelName: 'local-test',
  ctx: 8192,
  capabilities: { contextLength: 8192, supportsTools: false, toolPolicy: 'text-bridge', tier: 'fast', supportsStructured: false, supportsReasoning: false },
};

const out = preparePayload({
  messages: [{ role: 'system', content: '你是助手' }, { role: 'user', content: '读一下 README' }],
  tools,
  stream: false,
}, cfg, base);
ok(out.stats.toolBridge, '短请求启用工具桥');
eq(out.payload.tools, undefined, '短请求移除原生 tools');
ok(out.payload.messages[0].content.includes('read_file'), '短请求注入工具名');
ok(out.payload.messages[0].content.includes('path:string'), '短请求注入参数类型');
ok(!out.payload.messages[0].content.includes('不要调用工具'), '工具桥不禁止工具');

const long = preparePayload({
  messages: [
    { role: 'system', content: '你是助手' },
    { role: 'user', content: '长上下文 ' + 'x'.repeat(20000) },
  ],
  tools,
  stream: false,
}, cfg, base);
// D4：20K 单条 user 先被 history 预算（12000）截断，截断后不再触发整体精简；
// 工具桥仍然要生效，不能因为“没进精简模式”就退回原生 tools。
ok(long.stats.compacted.history.compacted, '长请求按 history 预算截断');
ok(!long.stats.lean, '截断后不再触发整体精简');
ok(long.stats.toolBridge, '截断后仍保留工具桥');
ok(long.payload.messages[0].content.includes('read_file'), 'system 注入工具名');
const longUser = long.payload.messages.find((m) => m.role === 'user');
ok(longUser && longUser.content.length <= 12000, 'user 内容进入 history 预算 | got=' + (longUser ? longUser.content.length : -1));

// D4：system 超预算时保留头尾，不能把追加在末尾的工具桥目录整段切掉。
const longSys = preparePayload({
  messages: [
    { role: 'system', content: '规则'.repeat(5000) },
    { role: 'user', content: '读一下 README' },
  ],
  tools,
  stream: false,
}, cfg, base);
ok(longSys.payload.messages[0].content.length <= 6000, 'system 超限进入预算 | got=' + longSys.payload.messages[0].content.length);
ok(longSys.payload.messages[0].content.includes('read_file'), 'system 截断后工具桥仍在');

const native = preparePayload({
  messages: [{ role: 'user', content: '读一下 README' }],
  tools,
  stream: false,
}, cfg, { ...base, capabilities: { ...base.capabilities, supportsTools: true, toolPolicy: 'native' } });
eq(native.stats.toolBridge, false, '原生工具模型不启用桥');
ok(Array.isArray(native.payload.tools) && native.payload.tools.length === 1, '原生工具模型保留 tools');

// 指定模型强制桥：即使模型声明 supportsTools，也要把 30+ 工具目录压成文本，
// 避免 8K prompt 在 2GB 机器上 prefill 30 秒。
const cfgForce = { ...cfg, gateway: { ...cfg.gateway, forceToolBridgeModels: ['local-test'], toolBridgeMaxChars: 6000 } };
const forced = preparePayload({
  messages: [
    { role: 'system', content: '你是助手' },
    { role: 'user', content: '制作一个番茄闹钟插件' },
    { role: 'system', content: '额外规则' },
  ],
  tools,
  stream: false,
}, cfgForce, {
  ...base,
  modelId: 'local-test',
  capabilities: { ...base.capabilities, supportsTools: true, toolPolicy: 'native' },
});
ok(forced.stats.toolBridge, 'forceToolBridgeModels 强制启用文本桥');
eq(forced.payload.tools, undefined, '强制桥移除原生 tools');
ok(forced.payload.messages[0].role === 'system', '强制桥 system 在开头');
ok(forced.payload.messages[0].content.includes('read_file'), '强制桥注入工具名');

// 桥模式下，Harness 的 assistant tool_calls / tool 结果不能被丢掉；
// 否则第一轮调用完成后，第二轮模型看不到工具结果。
const forcedHistory = preparePayload({
  messages: [
    { role: 'system', content: '你是助手' },
    { role: 'user', content: '读 README' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"README.md"}' } }] },
    { role: 'tool', tool_call_id: 'c1', name: 'read_file', content: '文件内容' },
    { role: 'user', content: '继续' },
  ],
  tools,
  stream: false,
}, cfgForce, {
  ...base,
  modelId: 'local-test',
  capabilities: { ...base.capabilities, supportsTools: true, toolPolicy: 'native' },
});
ok(forcedHistory.payload.messages.some((m) => m.role === 'assistant' && m.content.includes('[工具调用]')), '桥模式保留 assistant 工具调用');
ok(forcedHistory.payload.messages.some((m) => m.role === 'user' && m.content.includes('[工具结果')), '桥模式保留 tool 结果');
ok(!forcedHistory.payload.messages.some((m) => m.role === 'tool'), '桥模式不再发送原生 tool 角色');

// 原生工具模型按用户问题裁剪工具目录：31 个只留 3 个，read_file 必须命中。
const manyTools = [tools[0], ...Array.from({ length: 30 }, (_, i) => ({
  type: 'function',
  function: {
    name: 'helper_' + i,
    description: '辅助工具 ' + i,
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
}))];
const cfgPrune = { ...cfg, gateway: { ...cfg.gateway, maxNativeTools: 3 } };
const pruned = preparePayload({
  messages: [{ role: 'system', content: '你是助手' }, { role: 'user', content: '读取 README 文件' }],
  tools: manyTools,
  stream: false,
}, cfgPrune, { ...base, capabilities: { ...base.capabilities, supportsTools: true, toolPolicy: 'native' } });
ok(pruned.stats.toolBridge === false, '裁剪工具仍走原生工具');
eq(pruned.payload.tools.length, 3, '原生工具目录裁剪到 3 个');
ok(pruned.payload.tools.some((t) => t.function?.name === 'read_file'), '裁剪保留 read_file');

// 工具被裁剪后，Harness 仍可能指定被删掉的工具；必须移除 tool_choice，避免上游 400。
const prunedChoice = preparePayload({
  messages: [{ role: 'system', content: '你是助手' }, { role: 'user', content: '读取 README 文件' }],
  tools: manyTools,
  tool_choice: { type: 'function', function: { name: 'helper_99' } },
  stream: false,
}, cfgPrune, { ...base, capabilities: { ...base.capabilities, supportsTools: true, toolPolicy: 'native' } });
ok(!Object.prototype.hasOwnProperty.call(prunedChoice.payload, 'tool_choice'), '失效的 tool_choice 被移除');

const parsed = parseToolCalls('先看一下\n{"tool_calls":[{"name":"read_file","arguments":{"path":"README.md"}}]}');
eq(parsed.calls.length, 1, '解析文本工具调用');
eq(parsed.calls[0].function.name, 'read_file', '工具名');
ok(parsed.text.includes('先看一下'), '保留工具调用前文本');
eq(parseToolCalls('普通回答，没有工具').calls.length, 0, '普通文本不误判');
eq(validateJsonSchema({ path: 'x', limit: 4 }, { type: 'object', required: ['path'], properties: { path: { type: 'string' }, limit: { type: 'integer' } } }).ok, true, 'schema 通过');
eq(validateJsonSchema({ limit: '4' }, { type: 'object', required: ['path'], properties: { path: { type: 'string' }, limit: { type: 'integer' } } }).ok, false, 'schema 拦截类型错误');

console.log(JSON.stringify({ checks }));
console.log('TOOL BRIDGE TEST PASS');
