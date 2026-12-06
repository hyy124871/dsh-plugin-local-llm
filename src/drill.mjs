// N11 工具演练场：用真实模型生成 tool_call，再按传入的 JSON Schema 校验。
// 注意：这里不执行任何 Harness 工具；只验证“模型选没选对工具、参数能不能过 schema”。

import { chat } from './runtime.mjs';
import { parseToolCalls, toolBridgePrompt, validateJsonSchema } from './supply.mjs';

export async function runToolDrill(cfg, body = {}) {
  const tools = Array.isArray(body.tools) ? body.tools.slice(0, 64) : [];
  if (!tools.length) throw new Error('演练场需要至少 1 个工具 schema');
  const prompt = String(body.prompt || '按用户请求选择最合适的工具并给出参数。').trim();
  const maxChars = Math.max(400, Math.min(12000, Number(body.maxChars) || 6000));
  const bridge = toolBridgePrompt(tools, maxChars, { details: true });
  const messages = [
    { role: 'system', content: bridge.text },
    { role: 'user', content: prompt },
  ];
  const result = await chat(cfg, messages, { maxTokens: Math.max(64, Math.min(1024, Number(body.maxTokens) || 256)), timeoutMs: 120000 });
  const parsed = parseToolCalls(result.text);
  const checks = parsed.calls.map((call) => {
    const name = String(call.function?.name || '');
    let args = {};
    try { args = JSON.parse(call.function?.arguments || '{}'); } catch { /* 保留空对象 */ }
    const tool = tools.find((t) => String(t?.function?.name || t?.name || '') === name);
    const schema = tool?.function?.parameters || tool?.parameters || {};
    const v = validateJsonSchema(args, schema);
    return {
      name,
      arguments: args,
      ok: Boolean(tool) && v.ok,
      knownTool: Boolean(tool),
      schemaErrors: v.errors || [],
      unsupported: v.supported === false ? (v.errors || []) : [],
      supported: v.supported !== false,
    };
  });
  return {
    ok: true,
    raw: result.text.slice(0, 4000),
    parsedCalls: parsed.calls,
    checks,
    passed: checks.filter((c) => c.ok).length,
    failed: checks.filter((c) => !c.ok).length,
    readOnly: true,
    note: '只读演练：不执行工具，只检查模型选择与参数 schema。',
    bridge: { total: bridge.total, bridged: bridge.bridged, dropped: bridge.dropped },
  };
}
