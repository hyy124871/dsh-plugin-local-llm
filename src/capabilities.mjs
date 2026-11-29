// 本地模型能力矩阵：Harness 只负责编排，插件负责把每个 GGUF 的真实能力
// 明确声明出来，避免 Harness 按云端模型的习惯盲调本地小模型。
//
// 这里只做“声明 + 路由建议 + 降级标记”，不重复实现 Harness 的工具执行、
// 结构化输出编排或 MCP 桥接；真正的工具执行仍由 Harness 完成。

import fs from 'node:fs';

const TOOL_PARSERS = [
  { re: /qwen|qwq/i, parser: 'qwen3' },
  { re: /deepseek|r1|reason/i, parser: 'deepseek' },
  { re: /kimi|glm|minicpm|hermes|spark/i, parser: 'hermes' },
];

function parserFor(name) {
  const s = String(name || '');
  return TOOL_PARSERS.find((x) => x.re.test(s))?.parser || 'generic';
}

function familyText(family, quant, rec) {
  return [family?.name, family?.id, family?.tag, family?.note, quant?.id, quant?.note, rec?.familyName, rec?.label]
    .filter(Boolean)
    .join(' ');
}

function isReasoningModel(name, tag, note) {
  return /qwen3|deepseek|r1|reason|thinking|思维|推理|spark/i.test([name, tag, note].filter(Boolean).join(' '));
}

function isVisionModel(name, tag, note) {
  return /vl|vision|视觉|多模态|mmproj/i.test([name, tag, note].filter(Boolean).join(' '));
}

function isToolCapable(name, paramsB, family) {
  const explicit = family?.supportsTools;
  if (explicit === false) return false;
  if (explicit === true) return true;
  // 小于 2B 的模型可以“看懂”工具描述，但原生 tool_calls 不稳定；默认不向
  // Harness 宣称原生工具支持，交给 Harness 决定是否改用纯文本/兼容模式。
  if (paramsB > 0 && paramsB < 2) return false;
  if (/0\.8b|0\.5b|tiny|mini/i.test(name)) return false;
  // 已知不具备工具模板的模型，宁可声明纯文本，也不要在 Harness 里制造工具幻觉。
  if (/spark-x2\.6|kimi-vl|minicpm5/i.test(name)) return false;
  return true;
}

function toolPolicyFor({ supportsTools, bridgeEnabled }) {
  if (supportsTools) return 'native';
  return bridgeEnabled ? 'text-bridge' : 'text-only';
}

/** 生成给 Harness / 面板 / 网关共用的能力对象。 */
export function capabilitiesFor(family = {}, quant = {}, rec = {}, opts = {}) {
  const name = familyText(family, quant, rec);
  const note = [family.note, quant.note].filter(Boolean).join(' ');
  const paramsB = Number(family.paramsB ?? rec.paramsB) || 0;
  const gb = Number(rec.gb ?? quant.gb) || 0;
  const contextLength = Number(rec.contextLength || family.contextLength || 0) || 0;
  const parser = parserFor(name);
  const bridgeEnabled = opts.toolBridge !== false;
  const supportsTools = isToolCapable(name, paramsB, family);
  const supportsReasoning = isReasoningModel(name, family.tag, note);
  const visionCandidate = isVisionModel(name, family.tag, note);
  // 名字像视觉模型不代表能收图：下载/导入链路目前不带 mmproj 投影权重时，
  // 服务端只有文本编码器。只有投影文件真的落盘才向 Harness 宣称视觉能力。
  const mmprojPath = String(opts.mmprojPath || rec.mmprojPath || family.mmprojPath || '').trim();
  let hasMmproj = false;
  try { hasMmproj = Boolean(mmprojPath) && fs.existsSync(mmprojPath); } catch { /* ignore */ }
  const supportsVision = visionCandidate && hasMmproj;
  const visionNote = visionCandidate
    ? (hasMmproj ? '视觉投影已就绪' : '视觉：未启用（缺少 mmproj）')
    : '';
  const quantBits = Number(quant.bits) || 0;
  // weight + KV + 1.2GB 计算缓冲，具体 KV 由运行时的真实层数/KV 头校正；
  // 这里只给 Harness 一个“能不能选”的量级，不替代 runtime 的精确计算。
  const kvGuessGB = contextLength > 0
    ? Math.round((contextLength / 1024) * (paramsB <= 2 ? 0.012 : 0.030) * 10) / 10
    : 0;
  const minVramGB = gb > 0 ? Math.round((gb * 1.04 + Math.min(2, kvGuessGB) + 1.2) * 10) / 10 : 0;
  return {
    modelId: rec.modelId || '',
    familyId: family.id || rec.familyId || '',
    contextLength,
    ctx: contextLength,
    supportsTools,
    toolParser: supportsTools ? parser : 'none',
    toolParserFallback: parser,
    supportsReasoning,
    supportsStructured: paramsB >= 2 || Boolean(family.supportsStructured),
    supportsVision,
    visionNote,
    minVramGB,
    quant: quant.id || rec.quantId || '',
    quantBits,
    paramsB,
    tier: paramsB <= 2 ? 'fast' : paramsB <= 9 ? 'balanced' : 'deep',
    // 只描述建议，不替 Harness 做工具编排。
    toolPolicy: toolPolicyFor({ supportsTools, bridgeEnabled }),
    structuredPolicy: paramsB >= 2 ? 'json-schema' : 'prompt-only',
    engine: 'llama.cpp',
    source: 'gguf',
    bridge: supportsTools ? 'native' : (bridgeEnabled ? 'text-json' : 'none'),
    notes: [
      !supportsTools && bridgeEnabled ? '没有原生工具模板；可由 Harness 决定走文本工具桥。' : '',
      visionCandidate && !hasMmproj ? '名字/标签像视觉模型，但缺少 mmproj 投影权重，未向 Harness 宣称视觉能力。' : '',
      paramsB && paramsB < 2 ? '小模型上下文/工具稳定性有限，建议短会话。' : '',
    ].filter(Boolean),
  };
}

/** 给已经扫描到的模型记录补一份能力矩阵。 */
export function attachCapabilities(rec, family = {}, quant = {}, opts = {}) {
  return { ...rec, capabilities: capabilitiesFor(family, quant, rec, opts) };
}

/** 粗略 token 估算：中文约 1.7 字/token，英文约 4 字符/token。 */
export function estimateTokens(text) {
  const s = typeof text === 'string' ? text : JSON.stringify(text || '');
  if (!s) return 0;
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
  const rest = s.length - cjk;
  return Math.ceil(cjk / 1.7 + rest / 4);
}

/** 根据请求和模型能力给出路由决策；不包含任何云端/外部模型调用。 */
export function routeDecision(capabilities = {}, body = {}, opts = {}) {
  const tools = Array.isArray(body.tools) ? body.tools.length : 0;
  const chars = JSON.stringify({ messages: body.messages || [], tools: body.tools || [] }).length;
  const ctx = Number(capabilities.contextLength) || 0;
  const estimatedTokens = estimateTokens({ messages: body.messages || [], tools: body.tools || [] });
  const route = [];
  let mode = 'direct';
  let degradation = '';
  if (tools > 0) {
    if (capabilities.supportsTools) route.push('native-tools');
    else if (capabilities.toolPolicy === 'text-bridge') {
      route.push('text-tool-bridge');
      mode = 'compat';
      degradation = 'TOOL_PARSE_FAIL';
    } else {
      route.push('text-only-tools');
      mode = 'compat';
      degradation = 'TOOL_PARSE_FAIL';
    }
  }
  if (ctx > 0 && estimatedTokens > Math.floor(ctx * 0.8)) {
    route.push('context-compress');
    mode = 'compress';
    degradation = degradation || 'CTX_OVERFLOW';
  }
  if (capabilities.tier === 'fast') route.push('small-fast-lane');
  if (capabilities.tier === 'deep') route.push('deep-slow-lane');
  if (capabilities.supportsStructured && body.response_format) route.push('structured-output');
  return {
    mode,
    route,
    tools,
    chars,
    estimatedTokens,
    ctx,
    supportsTools: Boolean(capabilities.supportsTools),
    degradation,
    // Harness 可据此在工具不可用时选择纯文本回复，而不是硬塞 tool_calls。
    toolMode: tools > 0 ? (capabilities.supportsTools ? 'native' : 'text') : 'none',
  };
}

export const TOOL_PARSER_NAMES = TOOL_PARSERS.map((x) => x.parser);
