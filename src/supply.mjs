// 本地供给层的“显存/量化档/上下文”规划器。
// 目标不是替 llama.cpp 算精确字节，而是把用户选择（质量/均衡/省显存）
// 换算成插件实际传给 llama-server 的参数，并在启动前给出可解释的预估。

import { estimateTokens } from './capabilities.mjs';
import { kvEstimateGB } from './runtime.mjs';

function gb(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}

function kvBytesPer(type) {
  const t = String(type || 'f16').toLowerCase();
  if (t === 'f32') return 4;
  if (t === 'f16' || t === 'bf16') return 2;
  if (t === 'q8_0') return 1;
  if (t === 'q5_1') return 0.75;
  if (t === 'q5_0') return 0.6875;
  if (t === 'q4_1') return 0.625;
  if (t === 'q4_0' || t === 'iq4_nl') return 0.5625;
  return 1;
}

/**
 * KV 缓存估算。优先用 GGUF 元数据里的真实层数 / KV 头数 / 滑动窗口；
 * 只有元数据缺失时才回退到参数量启发式，并把 KV 头按 GQA 4:1 折算，
 * 避免旧公式把 attention 头当成 KV 头，动辄高估 4–8 倍。
 */
export function estimateKvGB(paramsB, ctx, kvCache = 'q4_0', meta = null) {
  let p = paramsB;
  let m = meta;
  if (paramsB && typeof paramsB === 'object') {
    m = paramsB;
    p = Number(m.paramsB) || 1;
  }
  if (m && Number(m.blockCount) > 0) {
    return kvEstimateGB(m, Number(ctx) || 8192, kvCache);
  }
  const pv = Math.max(0.4, Number(p) || 1);
  const blocks = pv <= 1 ? 24 : pv <= 2.5 ? 28 : pv <= 5 ? 32 : pv <= 10 ? 40 : 64;
  const heads = pv <= 1 ? 16 : pv <= 2.5 ? 24 : 32;
  const kvHeads = Math.max(1, Math.round(heads / 4));
  const headDim = pv <= 1 ? 64 : 128;
  const bytes = kvBytesPer(kvCache);
  const window = Number(m?.slidingWindow) || 0;
  const effectiveCtx = window > 0 ? Math.min(Number(ctx) || 8192, window) : (Number(ctx) || 8192);
  return gb(2 * blocks * kvHeads * headDim * Math.max(512, effectiveCtx) * bytes / 1073741824);
}

/**
 * VRAM ≈ 权重 + KV + 计算缓冲（1–2GB）。
 * 返回三档：quality / balanced / lean，供 UI 选择，也供 runtime 参数换算。
 */
export function profilePlan({ modelGB = 0, paramsB = 0, ctx = 8192, vramGB = 0, ramGB = 0, meta = null } = {}) {
  const m = Math.max(0.1, Number(modelGB) || 0.1);
  const p = Math.max(0.4, Number(paramsB) || 0.8);
  const c = Math.max(2048, Number(ctx) || 8192);
  const v = Math.max(0, Number(vramGB) || 0);
  const r = Math.max(0, Number(ramGB) || 0);
  const plan = (name, label, ctxN, kv, buffer) => {
    const kvGB = estimateKvGB(p, ctxN, kv, meta);
    const total = gb(m + kvGB + buffer);
    const fitsGpu = v > 0 && total <= v;
    const fitsRam = r <= 0 || m + kvGB + 0.8 <= r;
    return {
      id: name,
      label,
      ctx: ctxN,
      kvCache: kv,
      modelGB: gb(m),
      kvGB,
      bufferGB: buffer,
      vramGB: total,
      ngl: fitsGpu ? 'auto' : 0,
      gpuFit: fitsGpu,
      ramFit: fitsRam,
      note: fitsGpu ? `权重+KV+缓冲约 ${total}GB，可全量进 ${gb(v)}GB 显存`
        : fitsRam ? `显存不足，全部层走内存（CPU 推理，约 ${gb(m + kvGB)}GB）`
          : '内存也不够，需要 mmap 从硬盘流式读取',
    };
  };
  // 质量档优先保留用户上下文；均衡档把 ctx 收到显存能承受的 64K/32K；
  // 省显存档强制 q4_0 KV，并把上下文压到 16K，保证先能跑。
  const qualityCtx = Math.min(c, 131072);
  const balancedCtx = Math.min(c, v > 0 && v <= 4 ? 65536 : 131072);
  const leanCtx = Math.min(c, 16384);
  const profiles = [
    plan('quality', '质量优先', qualityCtx, 'f16', 1.5),
    plan('balanced', '均衡', balancedCtx, v > 0 && v <= 4 ? 'q4_0' : 'q8_0', 1.2),
    plan('lean', '省显存', leanCtx, 'q4_0', 1.0),
  ];
  // 推荐顺序：能进显存优先；都不能进显存时选总占用最小的档，而不是数组里最靠前的 balanced。
  const recommended = profiles.find((x) => x.gpuFit)
    || [...profiles].filter((x) => x.ramFit).sort((a, b) => a.vramGB - b.vramGB)[0]
    || profiles[2];
  return { modelGB: gb(m), paramsB: p, requestedCtx: c, vramGB: gb(v), ramGB: gb(r), profiles, recommended };
}

/** 按 token 预算压缩消息：保留 system、最近对话和当前用户；工具结果单独截断。 */
export function compactMessages(messages, opts = {}) {
  const list = Array.isArray(messages) ? messages.filter(Boolean) : [];
  const maxTokens = Math.max(256, Number(opts.maxTokens) || 4096);
  const reserve = Math.max(128, Number(opts.reserveTokens) || 512);
  const budget = Math.max(256, maxTokens - reserve);
  const system = list.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const rest = list.filter((m) => m.role !== 'system');
  const kept = [];
  let used = estimateTokens(system);
  const clip = (m) => {
    const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
    if (m.role !== 'tool' || text.length <= 600) return m;
    return { ...m, content: text.slice(0, 600) + '\n[工具结果已截断]' };
  };
  for (let i = rest.length - 1; i >= 0; i -= 1) {
    const m = clip(rest[i]);
    const t = estimateTokens(m.content) + 4;
    if (kept.length && used + t > budget) break;
    kept.unshift(m);
    used += t;
  }
  // 最后一条用户消息必须留下，即使它本身超出预算（由上层决定是否再截断）。
  const lastUser = rest.slice().reverse().find((m) => m.role === 'user');
  if (lastUser && !kept.some((m) => m === lastUser)) kept.push(clip(lastUser));
  return {
    messages: system ? [{ role: 'system', content: system }, ...kept] : kept,
    estimatedTokens: estimateTokens(kept.map((m) => m.content).join('\n')),
    kept: kept.length,
    dropped: Math.max(0, rest.length - kept.length),
  };
}

/** 给不支持原生 tool_calls 的小模型一段最小工具目录，由 Harness 决定是否启用。 */
export function toolBridgePrompt(tools, maxChars = 3200) {
  const list = (Array.isArray(tools) ? tools : []).slice(0, 24);
  if (!list.length) return '';
  const lines = list.map((t) => {
    const fn = t.function || t;
    const name = String(fn.name || '').slice(0, 64);
    const desc = String(fn.description || '').replace(/\s+/g, ' ').slice(0, 180);
    const props = fn.parameters?.properties && typeof fn.parameters.properties === 'object'
      ? Object.entries(fn.parameters.properties).slice(0, 8).map(([k, v]) => k + ':' + String(v?.type || 'any')).join(', ')
      : '';
    const required = Array.isArray(fn.parameters?.required) && fn.parameters.required.length
      ? ' required=' + fn.parameters.required.slice(0, 8).join('|')
      : '';
    return `- ${name}${props ? '(' + props + ')' : ''}${required}: ${desc}`;
  });
  let text = '可用工具（只在确实需要时使用；不要编造工具结果；参数必须符合类型）：\n' + lines.join('\n') +
    '\n需要调用工具时，只输出一行 JSON：{"tool_calls":[{"name":"工具名","arguments":{...}}]}；不需要工具就直接回答。';
  if (text.length > maxChars) text = text.slice(0, maxChars) + '\n[工具目录已截断]';
  return text;
}

/** 解析文本工具桥的输出；只接受明确的 tool_calls 结构，避免把普通 JSON 当工具。 */
export function parseToolCalls(text) {
  const s = String(text || '').trim();
  if (!s) return { calls: [], text: '' };
  const candidates = [];
  const block = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (block) candidates.push(block[1]);
  const brace = s.match(/\{[\s\S]*\}/);
  if (brace) candidates.push(brace[0]);
  for (const c of candidates) {
    try {
      const obj = JSON.parse(c);
      const raw = obj.tool_calls || obj.toolCalls || (obj.name ? [obj] : null);
      if (!Array.isArray(raw) || !raw.length) continue;
      const calls = raw.map((x, i) => {
        const fn = x.function || x;
        if (!fn || !fn.name) return null;
        return {
          id: 'call_local_' + i,
          type: 'function',
          function: {
            name: String(fn.name),
            arguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || {}),
          },
        };
      }).filter(Boolean);
      if (calls.length) {
        const before = s.slice(0, Math.max(0, s.indexOf(c))).trim();
        // 模型常把调用包在 ```json 里；回显正文前清掉残余围栏。
        const clean = before.replace(/```[a-z]*\n?/gi, '').replace(/```/g, '').trim();
        return { calls, text: clean };
      }
    } catch {
      /* 不是工具调用 JSON */
    }
  }
  return { calls: [], text: s };
}

/** 轻量 JSON Schema 校验：覆盖 type/required/properties/items/enum/additionalProperties。
 *  对 $ref/oneOf/anyOf 等未实现关键字返回 supported:false，绝不静默判为通过。 */
export function validateJsonSchema(value, schema) {
  if (!schema || typeof schema !== 'object') return { ok: true, supported: true, errors: [] };
  const err = [];
  const unsupported = [];
  const UNSUPPORTED = ['$ref', 'oneOf', 'anyOf', 'allOf', 'not', 'if', 'then', 'else', 'patternProperties'];
  const walk = (v, s, at) => {
    if (!s || typeof s !== 'object') return;
    for (const k of UNSUPPORTED) {
      if (Object.prototype.hasOwnProperty.call(s, k)) unsupported.push(`${at} 未实现关键字 ${k}`);
    }
    if (s.type) {
      const t = Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v;
      const want = String(s.type);
      if (want === 'integer' ? !Number.isInteger(v) : want !== t) err.push(`${at} 需要 ${want}，实际 ${t}`);
    }
    if (Array.isArray(s.enum) && !s.enum.some((x) => x === v)) err.push(`${at} 不在枚举范围`);
    if (s.required && v && typeof v === 'object') {
      for (const k of s.required) if (!(k in v)) err.push(`${at}.${k} 缺失`);
    }
    if (s.properties && v && typeof v === 'object') {
      for (const [k, sub] of Object.entries(s.properties)) if (k in v) walk(v[k], sub, `${at}.${k}`);
      if (s.additionalProperties === false) {
        for (const k of Object.keys(v)) if (!Object.prototype.hasOwnProperty.call(s.properties, k)) {
          err.push(`${at}.${k} 不允许的额外字段`);
        }
      }
    } else if (s.additionalProperties === false && v && typeof v === 'object' && !Array.isArray(v)) {
      for (const k of Object.keys(v)) err.push(`${at}.${k} 不允许的额外字段`);
    }
    if (s.items && Array.isArray(v)) v.forEach((x, i) => walk(x, s.items, `${at}[${i}]`));
  };
  walk(value, schema, '$');
  return {
    ok: err.length === 0,
    supported: unsupported.length === 0,
    errors: [...err, ...unsupported.map((x) => x + '，已跳过校验')].slice(0, 6),
  };
}
