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
ok(long.stats.lean, '长请求进入精简模式');
ok(long.stats.toolBridge, '精简模式仍保留工具桥');
ok(long.payload.messages[0].content.includes('read_file'), '精简模式 system 注入工具名');

const native = preparePayload({
  messages: [{ role: 'user', content: '读一下 README' }],
  tools,
  stream: false,
}, cfg, { ...base, capabilities: { ...base.capabilities, supportsTools: true, toolPolicy: 'native' } });
eq(native.stats.toolBridge, false, '原生工具模型不启用桥');
ok(Array.isArray(native.payload.tools) && native.payload.tools.length === 1, '原生工具模型保留 tools');

const parsed = parseToolCalls('先看一下\n{"tool_calls":[{"name":"read_file","arguments":{"path":"README.md"}}]}');
eq(parsed.calls.length, 1, '解析文本工具调用');
eq(parsed.calls[0].function.name, 'read_file', '工具名');
ok(parsed.text.includes('先看一下'), '保留工具调用前文本');
eq(parseToolCalls('普通回答，没有工具').calls.length, 0, '普通文本不误判');
eq(validateJsonSchema({ path: 'x', limit: 4 }, { type: 'object', required: ['path'], properties: { path: { type: 'string' }, limit: { type: 'integer' } } }).ok, true, 'schema 通过');
eq(validateJsonSchema({ limit: '4' }, { type: 'object', required: ['path'], properties: { path: { type: 'string' }, limit: { type: 'integer' } } }).ok, false, 'schema 拦截类型错误');

console.log(JSON.stringify({ checks }));
console.log('TOOL BRIDGE TEST PASS');
