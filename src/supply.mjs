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
export function toolBridgePrompt(tools, maxChars = 3200, opts = {}) {
  const all = Array.isArray(tools) ? tools : [];
  if (!all.length) return opts.details ? { text: '', total: 0, bridged: 0, dropped: 0 } : '';
  const max = Math.max(120, Number(maxChars) || 3200);
  const tail = '\n需要调用工具时，只输出一行 JSON：{"tool_calls":[{"name":"工具名","arguments":{...}}]}；不需要工具就直接回答。';
  const prefix = '可用工具（只在确实需要时使用；不要编造工具结果；参数必须符合类型）：\n';
  const lines = [];
  for (const t of all) {
    const fn = t.function || t;
    const name = String(fn.name || '').slice(0, 64);
    const desc = String(fn.description || '').replace(/\s+/g, ' ').slice(0, 180);
    const props = fn.parameters?.properties && typeof fn.parameters.properties === 'object'
      ? Object.entries(fn.parameters.properties).slice(0, 8).map(([k, v]) => k + ':' + String(v?.type || 'any')).join(', ')
      : '';
    const required = Array.isArray(fn.parameters?.required) && fn.parameters.required.length
      ? ' required=' + fn.parameters.required.slice(0, 8).join('|')
      : '';
    lines.push(`- ${name}${props ? '(' + props + ')' : ''}${required}: ${desc}`);
  }
  // 尾部格式指令固定保留；目录从末尾开始丢，并在正文里明确丢了多少。
  let kept = [];
  let dropped = lines.length;
  for (let i = 0; i < lines.length; i += 1) {
    const candidate = prefix + lines.slice(0, i + 1).join('\n') +
      (i + 1 < lines.length ? `\n[工具目录已截断，未列出 ${lines.length - i - 1} 个]\n` : '\n') + tail;
    if (candidate.length > max && kept.length) break;
    kept = lines.slice(0, i + 1);
    dropped = lines.length - kept.length;
  }
  let text = prefix + kept.join('\n') +
    (dropped ? `\n[工具目录已截断，未列出 ${dropped} 个]\n` : '\n') + tail;
  if (text.length > max) {
    // 极端小预算：至少保住尾部指令，目录只留一行名字。
    const firstName = String((all[0].function || all[0]).name || 'tool').slice(0, 40);
    text = prefix + '- ' + firstName + '\n[工具目录已截断]\n' + tail;
  }
  const details = { text, total: all.length, bridged: kept.length || (all[0] ? 1 : 0), dropped };
  return opts.details ? details : text;
}

/** 解析文本工具桥的输出；只接受明确的 tool_calls 结构，避免把普通 JSON 当工具。 */
let toolCallSeq = 0;
export function newToolCallId(index = 0) {
  toolCallSeq = (toolCallSeq + 1) % 1_000_000;
  return 'call_local_' + Date.now().toString(36) + '_' + toolCallSeq + '_' + index;
}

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
          id: newToolCallId(i),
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

/** 解析 schema 内部的 JSON Pointer（支持 #/$defs/... 与 #/definitions/...）。 */
function resolveJsonPointer(ref, root) {
  const s = String(ref || '');
  if (!s.startsWith('#')) return null;
  if (s === '#' || s === '#/') return root;
  const parts = s.slice(2).split('/').map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  let cur = root;
  for (const p of parts) {
    if (!cur || typeof cur !== 'object' || !(p in cur)) return null;
    cur = cur[p];
  }
  return cur;
}

/** 轻量 JSON Schema 校验：覆盖 type/required/properties/items/enum/additionalProperties。
 *  支持本地 $ref（含 $defs/definitions）。真正未实现的关键字返回 supported:false，
 *  调用方据此透传并标记，而不是 502 拒绝。 */
export function validateJsonSchema(value, schema) {
  if (!schema || typeof schema !== 'object') return { ok: true, supported: true, errors: [] };
  const err = [];
  const unsupported = [];
  const UNSUPPORTED = ['oneOf', 'anyOf', 'allOf', 'not', 'if', 'then', 'else', 'patternProperties'];
  const walk = (v, s, at, depth = 0) => {
    if (!s || typeof s !== 'object') return;
    if (depth > 16) {
      unsupported.push(`${at} $ref 嵌套过深，校验未完成`);
      return;
    }
    if (typeof s.$ref === 'string') {
      const target = resolveJsonPointer(s.$ref, schema);
      if (target && typeof target === 'object') {
        walk(v, target, at, depth + 1);
      } else {
        unsupported.push(`${at} 无法解析 $ref ${s.$ref}`);
      }
      return;
    }
    for (const k of UNSUPPORTED) {
      if (Object.prototype.hasOwnProperty.call(s, k)) unsupported.push(`${at} 未实现关键字 ${k}`);
    }
    if (s.type) {
      const t = Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v;
      const want = String(s.type);
      if (want === 'integer' ? !Number.isInteger(v) : want !== t) err.push(`${at} 需要 ${want}，实际 ${t}`);
    }
    if (Array.isArray(s.enum) && !s.enum.some((x) => x === v)) err.push(`${at} 不在枚举范围`);
    if (Object.prototype.hasOwnProperty.call(s, 'const') && v !== s.const) err.push(`${at} 必须等于固定值`);
    if (typeof v === 'number') {
      if (Number.isFinite(Number(s.minimum)) && v < Number(s.minimum)) err.push(`${at} 小于 minimum ${s.minimum}`);
      if (Number.isFinite(Number(s.maximum)) && v > Number(s.maximum)) err.push(`${at} 大于 maximum ${s.maximum}`);
      if (Number.isFinite(Number(s.exclusiveMinimum)) && v <= Number(s.exclusiveMinimum)) err.push(`${at} 必须大于 ${s.exclusiveMinimum}`);
      if (Number.isFinite(Number(s.exclusiveMaximum)) && v >= Number(s.exclusiveMaximum)) err.push(`${at} 必须小于 ${s.exclusiveMaximum}`);
      if (Number.isFinite(Number(s.multipleOf)) && Number(s.multipleOf) > 0) {
        const q = v / Number(s.multipleOf);
        if (Math.abs(q - Math.round(q)) > 1e-9) err.push(`${at} 不是 ${s.multipleOf} 的整数倍`);
      }
    }
    if (typeof v === 'string') {
      if (Number.isFinite(Number(s.minLength)) && [...v].length < Number(s.minLength)) err.push(`${at} 长度小于 ${s.minLength}`);
      if (Number.isFinite(Number(s.maxLength)) && [...v].length > Number(s.maxLength)) err.push(`${at} 长度大于 ${s.maxLength}`);
      if (typeof s.pattern === 'string') {
        try {
          if (!new RegExp(s.pattern).test(v)) err.push(`${at} 不匹配 pattern`);
        } catch {
          err.push(`${at} pattern 不是合法正则`);
        }
      }
    }
    if (Array.isArray(v)) {
      if (Number.isFinite(Number(s.minItems)) && v.length < Number(s.minItems)) err.push(`${at} 少于 ${s.minItems} 项`);
      if (Number.isFinite(Number(s.maxItems)) && v.length > Number(s.maxItems)) err.push(`${at} 多于 ${s.maxItems} 项`);
    }
    if (s.required && v && typeof v === 'object') {
      for (const k of s.required) if (!(k in v)) err.push(`${at}.${k} 缺失`);
    }
    if (s.properties && v && typeof v === 'object') {
      for (const [k, sub] of Object.entries(s.properties)) if (k in v) walk(v[k], sub, `${at}.${k}`, depth + 1);
      if (s.additionalProperties === false) {
        for (const k of Object.keys(v)) if (!Object.prototype.hasOwnProperty.call(s.properties, k)) {
          err.push(`${at}.${k} 不允许的额外字段`);
        }
      }
    } else if (s.additionalProperties === false && v && typeof v === 'object' && !Array.isArray(v)) {
      for (const k of Object.keys(v)) err.push(`${at}.${k} 不允许的额外字段`);
    }
    if (s.items && Array.isArray(v)) v.forEach((x, i) => walk(x, s.items, `${at}[${i}]`, depth + 1));
  };
  walk(value, schema, '$');
  return {
    ok: err.length === 0 && unsupported.length === 0,
    supported: unsupported.length === 0,
    errors: [...err, ...unsupported.map((x) => x + '，校验未完成')].slice(0, 6),
  };
}
