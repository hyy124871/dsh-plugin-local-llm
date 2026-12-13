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
  // GGUF 的 chat template 比模型名可靠：R1-Distill 模板会渲染 tool_calls，
  // 但没有 tools 变量，llama.cpp 实测 supports_tools=false，不能当原生工具模型。
  const chatTemplate = String(opts.chatTemplate ?? rec.chatTemplate ?? '');
  const templateTools = chatTemplate ? /\btools\b/.test(chatTemplate) : null;
  let supportsTools = isToolCapable(name, paramsB, family);
  if (templateTools === false) supportsTools = false;
  else if (templateTools === true && family?.supportsTools !== false) supportsTools = true;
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
    nativeContextLength: contextLength,
    ctx: contextLength,
    supportsTools,
    toolParser: supportsTools ? parser : 'none',
    toolParserFallback: parser,
    supportsReasoning,
    supportsReasoningEffort: Boolean(opts.chatTemplateCaps?.supports_reasoning_effort),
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
    capabilitySource: templateTools === null ? 'heuristic' : 'gguf-template',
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

function pickBool(...values) {
  for (const value of values) {
    if (value === true || value === false) return value;
  }
  return null;
}

/**
 * 把 llama-server 的实测值合并进静态能力表。
 * 运行中的上下文以 /props 的 n_ctx 为准，模型声明的
 * GGUF contextLength 只保留在 nativeContextLength 里，避免 UI/Harness 把
 * 原生上限误当成当前可用窗口。
 */
export function effectiveCapabilities(capabilities = {}, probe = {}) {
  const caps = { ...(capabilities || {}) };
  const live = probe && typeof probe === 'object' ? probe : {};
  const liveCaps = live.capabilities && typeof live.capabilities === 'object' ? live.capabilities : {};
  // runtime 传进来的是扁平探测结果；service/gateway 传进来的是带 probe 的 server 状态。
  const source = live.probe && typeof live.probe === 'object' ? live.probe : live;
  const probeOk = source.ok === true || source.source === 'probe' || source.source === 'diskinfer' || source.source === 'stratum' || liveCaps.source === 'probe' || liveCaps.source === 'diskinfer' || liveCaps.source === 'stratum';
  const probeFailed = source.ok === false || source.source === 'heuristic' || liveCaps.source === 'heuristic';
  const staticSource = caps.staticSource || caps.source || 'gguf';
  const engine = String(source.engine || liveCaps.engine || '');
  if (engine) caps.engine = engine;

  if (probeOk) {
    caps.staticSource = staticSource;
    caps.source = engine === 'diskinfer' ? 'diskinfer' : engine === 'stratum' ? 'stratum' : 'probe';
    caps.capabilitySource = caps.source;
  } else if (probeFailed) {
    caps.staticSource = staticSource;
    caps.source = 'heuristic';
    caps.capabilitySource = 'heuristic';
    caps.probeReason = String(source.reason || liveCaps.probeReason || '');
  }

  const buildInfo = String(source.buildInfo || liveCaps.buildInfo || '');
  if (buildInfo) caps.buildInfo = buildInfo;
  if (source.chatTemplateCaps && typeof source.chatTemplateCaps === 'object') {
    caps.chatTemplateCaps = source.chatTemplateCaps;
  } else if (liveCaps.chatTemplateCaps && typeof liveCaps.chatTemplateCaps === 'object') {
    caps.chatTemplateCaps = liveCaps.chatTemplateCaps;
  }

  const modalities = source.modalities && typeof source.modalities === 'object'
    ? source.modalities
    : (liveCaps.modalities && typeof liveCaps.modalities === 'object' ? liveCaps.modalities : null);
  if (modalities) caps.modalities = modalities;
  const modelStatus = String(source.modelStatus || liveCaps.modelStatus || '');
  if (modelStatus) caps.modelStatus = modelStatus;
  const totalSlots = Number(source.totalSlots || liveCaps.totalSlots) || 0;
  if (totalSlots > 0) caps.totalSlots = totalSlots;
  const inputModalities = Array.isArray(source.inputModalities)
    ? source.inputModalities
    : (Array.isArray(liveCaps.inputModalities) ? liveCaps.inputModalities : null);
  if (inputModalities && inputModalities.length) caps.inputModalities = inputModalities;

  const actualCtx = Number(source.ctx)
    || Number(source.nCtx)
    || Number(live.ctx)
    || Number(liveCaps.ctx)
    || (probeOk ? Number(source.contextLength) || Number(liveCaps.contextLength) : 0)
    || 0;
  if (actualCtx > 0) {
    if (Number(source.nCtxTrain) > 0) caps.nativeContextLength = Number(source.nCtxTrain);
    else caps.nativeContextLength = Number(caps.nativeContextLength || caps.contextLength) || 0;
    caps.contextLength = actualCtx;
    caps.ctx = actualCtx;
    caps.contextSource = 'probe';
  } else if (Number(source.nCtxTrain) > 0) {
    caps.nativeContextLength = Number(source.nCtxTrain);
  }

  const toolSupport = pickBool(source.supportsTools, live.supportsTools, liveCaps.supportsTools);
  if (toolSupport !== null) {
    caps.supportsTools = toolSupport;
    caps.toolParser = toolSupport ? (caps.toolParser && caps.toolParser !== 'none' ? caps.toolParser : (caps.toolParserFallback || 'generic')) : 'none';
    caps.bridge = toolSupport ? 'native' : (caps.bridge && caps.bridge !== 'none' ? 'text-json' : 'none');
    caps.toolPolicy = toolSupport ? 'native' : (caps.bridge === 'text-json' ? 'text-bridge' : 'text-only');
    if (!probeFailed) caps.capabilitySource = 'probe';
  }
  const reasoningEffort = pickBool(source.supportsReasoningEffort, liveCaps.supportsReasoningEffort, live.supportsReasoningEffort);
  if (reasoningEffort !== null) caps.supportsReasoningEffort = reasoningEffort;
  const structured = pickBool(source.supportsStructured, liveCaps.supportsStructured, live.supportsStructured);
  if (structured !== null) {
    caps.supportsStructured = structured;
    caps.structuredPolicy = structured ? 'json-schema' : 'prompt-only';
  }
  const vision = pickBool(source.supportsVision, liveCaps.supportsVision, modalities?.vision, live.supportsVision);
  if (vision !== null) {
    caps.supportsVision = vision;
    caps.visionNote = vision ? '视觉：/props 已报告可用' : '视觉：/props 报告不可用';
  }
  return caps;
}

/** 粗略 token 估算：中文约 1.7 字/token，英文约 4 字符/token。 */
export function estimateTokens(text) {
  const s = typeof text === 'string' ? text : JSON.stringify(text || '');
  if (!s) return 0;
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
  const rest = s.length - cjk;
  return Math.ceil(cjk / 1.7 + rest / 4);
}

/** 输出 token 分档：小窗口保守，大窗口放开；网关 / tokens / Harness 共用这一份。 */
export function outputCeilingFor(ctx) {
  const c = Math.max(1, Number(ctx) || 0);
  if (c <= 8192) return Math.floor(c / 4);
  if (c <= 32768) return Math.floor(c / 3);
  return Math.floor(c / 2);
}

/** Harness compaction policy 用的输出上限：按模型真实窗口分档，封顶 32768。 */
export function outputLimitFor(contextWindow) {
  const c = Math.max(4096, Number(contextWindow) || 4096);
  const ceiling = outputCeilingFor(c);
  const out = Math.max(1024, Math.min(32768, ceiling));
  return Math.max(256, Math.min(out, ceiling));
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
