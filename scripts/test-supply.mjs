// 供给层回归测试：能力矩阵、路由降级、显存三档、上下文压缩、工具桥与 schema。
// 不启动 llama-server，不联网；可在 CI/本地直接跑。
import { capabilitiesFor, routeDecision, estimateTokens } from '../src/capabilities.mjs';
import { profilePlan, compactMessages, toolBridgePrompt, parseToolCalls, validateJsonSchema } from '../src/supply.mjs';
import { localError, classifyUpstream } from '../src/errors.mjs';

let checks = 0;
function ok(cond, label) {
  checks += 1;
  if (!cond) throw new Error('FAIL: ' + label);
}
function eq(a, b, label) {
  ok(JSON.stringify(a) === JSON.stringify(b), label + ' | got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b));
}

const tiny = capabilitiesFor(
  { id: 'qwen3.5-0.8b', name: 'Qwen3.5 0.8B', paramsB: 0.8, tag: '超轻量' },
  { id: 'Q4_K_M', bits: 4, gb: 0.5 },
  { modelId: 'local-qwen3.5-0.8b-q4_k_m', contextLength: 262144 },
);
eq(tiny.supportsTools, false, '0.8B 不宣称原生工具');
eq(tiny.toolParser, 'none', '0.8B parser none');
eq(tiny.toolParserFallback, 'qwen3', '0.8B 保留 qwen3 解析器提示');
eq(tiny.tier, 'fast', '0.8B fast tier');
ok(tiny.supportsReasoning, '0.8B 默认 reasoning');
ok(tiny.minVramGB > 0, 'minVram 估算');

const two = capabilitiesFor(
  { id: 'qwen3.5-2b', name: 'Qwen3.5 2B', paramsB: 2, tag: '轻量' },
  { id: 'Q4_K_M', bits: 4, gb: 1.19 },
  { modelId: 'local-qwen3.5-2b-q4_k_m', contextLength: 262144 },
);
eq(two.supportsTools, true, '2B 原生工具');
eq(two.toolParser, 'qwen3', '2B qwen3 parser');
eq(two.toolPolicy, 'native', '2B 原生工具策略');
ok(two.supportsStructured, '2B 结构化');

const vl = capabilitiesFor(
  { id: 'kimi-vl-a3b-2.8b', name: 'Kimi-VL A3B', paramsB: 16, tag: '2.8B 激活 · 视觉' },
  { id: 'Q4_K_M', bits: 4, gb: 10.5 },
  {},
);
ok(!vl.supportsVision, '没有 mmproj 不宣称视觉');
ok(vl.visionNote.includes('缺少 mmproj'), 'VL 显示未启用原因');
const vlReady = capabilitiesFor(
  { id: 'kimi-vl-a3b-2.8b', name: 'Kimi-VL A3B', paramsB: 16, tag: '2.8B 激活 · 视觉' },
  { id: 'Q4_K_M', bits: 4, gb: 10.5 },
  { mmprojPath: process.execPath },
);
ok(vlReady.supportsVision, 'mmproj 存在时才宣称视觉');

const dTools = routeDecision(two, { messages: [{ role: 'user', content: 'hi' }], tools: [{ type: 'function' }] });
ok(dTools.route.includes('native-tools'), '原生工具路由');
const dNoTools = routeDecision(tiny, { messages: [{ role: 'user', content: 'hi' }], tools: [{ type: 'function' }] });
ok(dNoTools.route.includes('text-tool-bridge'), '小模型文本工具桥');
eq(dNoTools.toolMode, 'text', '小模型工具模式');
const overflow = routeDecision({ ...two, contextLength: 4096 }, { messages: [{ role: 'user', content: '长'.repeat(50000) }] });
ok(overflow.route.includes('context-compress'), '上下文压缩路由');
eq(overflow.mode, 'compress', '压缩模式');

const plan = profilePlan({ modelGB: 0.5, paramsB: 0.8, ctx: 262144, vramGB: 2, ramGB: 15.8 });
eq(plan.profiles.length, 3, '三档方案');
ok(plan.recommended && ['quality', 'balanced', 'lean'].includes(plan.recommended.id), '推荐档');
ok(plan.recommended.ctx <= 262144, '上下文不超过声明');
ok(plan.profiles[2].kvCache === 'q4_0', '省显存档 q4_0');
ok(plan.profiles[2].vramGB <= 2.2, '省显存档适合 2GB 显存');
const lowVram = profilePlan({ modelGB: 1.19, paramsB: 2, ctx: 65536, vramGB: 2, ramGB: 15.8 });
eq(lowVram.recommended.id, 'lean', '2GB 显存推荐省显存档');
ok(lowVram.recommended.note.includes('CPU 推理'), '推荐档注明 CPU 推理');

const compact = compactMessages([
  { role: 'system', content: '系统提示' },
  { role: 'user', content: '旧问题'.repeat(300) },
  { role: 'assistant', content: '旧回答' },
  { role: 'tool', content: 'x'.repeat(2000) },
  { role: 'user', content: '现在的问题' },
], { maxTokens: 512, reserveTokens: 128 });
ok(compact.messages.some((m) => m.role === 'user' && m.content === '现在的问题'), '保留当前用户');
ok(compact.messages[0].role === 'system', '保留 system');
ok(compact.dropped >= 1, '有裁剪');
ok(compact.messages.find((m) => m.role === 'tool').content.length < 700, '工具结果截断');

const bridge = toolBridgePrompt([
  { type: 'function', function: { name: 'read_file', description: '读取文件'.repeat(100), parameters: {} } },
], 400);
ok(bridge.includes('read_file'), '工具目录含名字');
ok(bridge.length <= 420, '工具目录上限');
ok(bridge.includes('tool_calls'), '极小预算仍保留尾部 tool_calls 指令');
const many = Array.from({ length: 31 }, (_, i) => ({ type: 'function', function: { name: 'tool_' + i, description: 'x'.repeat(200), parameters: {} } }));
const manyBridge = toolBridgePrompt(many, 800);
ok(manyBridge.length <= 820, '31 工具总量受控');
ok(manyBridge.includes('tool_calls'), '31 工具仍保留尾部指令');
ok(manyBridge.includes('未列出'), '被丢弃工具有明确提示');
const details = toolBridgePrompt(many, 800, { details: true });
ok(details.total === 31 && details.bridged < 31 && details.dropped > 0, '工具桥 details 计数正确');

const parsed = parseToolCalls('好的\n```json\n{"tool_calls":[{"name":"read_file","arguments":{"path":"a.txt"}}]}\n```');
eq(parsed.calls.length, 1, '解析一个工具调用');
eq(parsed.calls[0].function.name, 'read_file', '工具名');
eq(JSON.parse(parsed.calls[0].function.arguments).path, 'a.txt', '工具参数');
eq(parseToolCalls('普通回答').calls.length, 0, '普通文本不误判');
eq(parseToolCalls('```json\n{"tool_calls":[{"name":"read_file","arguments":{}}]}\n```').text, '', '工具围栏不残留');

const schema = { type: 'object', required: ['name'], properties: { name: { type: 'string' }, age: { type: 'integer' } } };
ok(validateJsonSchema({ name: 'a', age: 2 }, schema).ok, 'schema 通过');
ok(!validateJsonSchema({ age: 2 }, schema).ok, 'schema 缺字段');
ok(!validateJsonSchema({ name: 'a', age: 2.5 }, schema).ok, 'schema 类型错误');
const unsupported = validateJsonSchema({ a: true }, { oneOf: [{ type: 'string' }, { type: 'number' }] });
eq(unsupported.ok, false, 'oneOf 未实现时不静默通过');
eq(unsupported.supported, false, 'oneOf 标注未实现');
ok(unsupported.errors.join('').includes('oneOf'), 'oneOf 错误说明');
eq(validateJsonSchema({ a: 1 }, { $ref: '#/x' }).supported, false, '$ref 标注未实现');

eq(localError('CTX_OVERFLOW', 'x').error.code, 'CTX_OVERFLOW', '错误码');
eq(localError('CTX_OVERFLOW', 'x').http, 413, '错误 HTTP');
eq(classifyUpstream('out of memory').error.code, 'LOCAL_OOM', 'OOM 分类');
eq(classifyUpstream('model not found', { status: 404 }).error.code, 'MODEL_NOT_FOUND', '404 分类');
eq(classifyUpstream('context window exceeded').error.code, 'CTX_OVERFLOW', '上下文分类');

ok(estimateTokens('你好世界') > 0, 'token 估算');

console.log(JSON.stringify({ checks, profiles: plan.profiles.map((p) => `${p.id}:${p.ctx}/${p.vramGB}GB`), recommended: plan.recommended.id }));
console.log('SUPPLY TEST PASS');
