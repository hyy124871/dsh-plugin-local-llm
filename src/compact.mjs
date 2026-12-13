// D4：上下文压缩分级。
// 旧实现只有一个总字符阈值：一旦超过 18000 字，system、历史、工具结果一起被砍。
// 这里拆成三段独立预算，任何一段超限只处理那一段，其他段保持原样。
// 预算单位是“字符”，因为网关入口拿到的就是字符串，省一次不确定的 token 估算；
// 真正发给模型前仍会再用 estimateTokens / 精确计数复核。

export const SECTION_KEYS = ['system', 'history', 'tool'];

export const DEFAULT_SECTION_BUDGETS = {
  system: 16000,
  // history 预算是 prefill 的主要来源：32000 字 ≈ 11K token，本机实测要 84 秒。
  // 收到 12000 字（约 4K token，prefill 20–30 秒），需要更长历史时再手动调大。
  history: 12000,
  tool: 24000,
};

const SYSTEM_MARKER = '\n\n[系统提示已按本地小模型模式精简]';
const TOOL_MARKER = '\n[工具结果已截断]';
const HISTORY_MARKER = '\n[较早对话已按本地小模型模式截断]';

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((p) => (typeof p === 'string' ? p : (p && p.text) || '')).join('');
  }
  return content == null ? '' : String(content);
}

function messageChars(msg) {
  if (!msg) return 0;
  let n = textOf(msg.content).length;
  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
    // 原生工具调用的参数也在 prompt 里，不能只算 content。
    try { n += JSON.stringify(msg.tool_calls).length; } catch { /* 忽略循环引用 */ }
  }
  return n;
}

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

/** 从插件配置读取三段预算。
 * 用独立的新键，避免把旧版“仅在精简模式生效”的 maxSystemChars=1500 /
 * maxConversationChars=3000 直接套到每个普通请求上（那会把正常系统提示也砍掉）。
 * 传入 ctx 时按“总字符 ≈ ctx × 1.4”做整体缩放：64K 以上保留大众档的大预算，
 * 8K 小窗口自动收紧，避免三段预算本身把上下文塞爆。
 */
export function sectionBudgets(cfg = {}, ctx = 0) {
  const g = cfg.gateway || {};
  const b = {
    system: positiveInt(g.compactSystemChars, DEFAULT_SECTION_BUDGETS.system),
    history: positiveInt(g.compactHistoryChars, DEFAULT_SECTION_BUDGETS.history),
    tool: positiveInt(g.compactToolChars, DEFAULT_SECTION_BUDGETS.tool),
  };
  const c = Number(ctx) || 0;
  const total = b.system + b.history + b.tool;
  if (c > 0 && total > 0) {
    const maxChars = Math.floor(c * 1.4);
    if (total > maxChars) {
      const scale = maxChars / total;
      b.system = Math.floor(b.system * scale);
      b.history = Math.floor(b.history * scale);
      b.tool = Math.floor(b.tool * scale);
    }
  }
  return b;
}

/**
 * 从插件配置生成 compactMessageSections 的 opts。
 * historyMode：head-tail（默认，保头 + 删中段，前缀可复用）/ drop-oldest（旧行为）。
 * headShare：头段最多占 history 预算的比例，默认 0.5。
 */
export function compactOptions(cfg = {}, extra = {}) {
  const g = cfg.gateway || {};
  const share = Number(g.compactHeadShare);
  return {
    ...extra,
    historyMode: String(g.compactHistoryMode || 'head-tail') === 'drop-oldest' ? 'drop-oldest' : 'head-tail',
    headShare: Number.isFinite(share) ? Math.max(0, Math.min(0.8, share)) : 0.5,
  };
}

/** 找出第一段 system、普通历史消息下标、工具结果下标（保持原顺序）。 */
export function classifySections(messages) {
  const list = Array.isArray(messages) ? messages : [];
  let systemIndex = -1;
  const history = [];
  const tool = [];
  for (let i = 0; i < list.length; i += 1) {
    const msg = list[i];
    if (!msg) continue;
    if (msg.role === 'system' && systemIndex < 0) {
      systemIndex = i;
      continue;
    }
    if (msg.role === 'tool') tool.push(i);
    else history.push(i);
  }
  return { systemIndex, history, tool };
}

function emptySection(key, budget) {
  return {
    key,
    beforeChars: 0,
    afterChars: 0,
    budget,
    ratio: 1,
    keptPct: 100,
    over: false,
    compacted: false,
    action: 'none',
    droppedMessages: 0,
    truncatedMessages: 0,
    protectedLastTwoRounds: false,
  };
}

/** 只统计，不改消息；用于面板和测试断言。 */
export function measureSections(messages, budgets = DEFAULT_SECTION_BUDGETS) {
  const b = { ...DEFAULT_SECTION_BUDGETS, ...budgets };
  const list = Array.isArray(messages) ? messages : [];
  const { systemIndex, history, tool } = classifySections(list);
  const systemChars = systemIndex >= 0 ? messageChars(list[systemIndex]) : 0;
  const historyChars = history.reduce((n, i) => n + messageChars(list[i]), 0);
  const toolChars = tool.reduce((n, i) => n + messageChars(list[i]), 0);
  const mk = (key, chars, budget, count) => ({
    ...emptySection(key, budget),
    beforeChars: chars,
    afterChars: chars,
    ratio: 1,
    keptPct: 100,
    over: budget > 0 && chars > budget,
    count,
    beforeCount: count,
  });
  return {
    system: mk('system', systemChars, b.system, systemIndex >= 0 ? 1 : 0),
    history: mk('history', historyChars, b.history, history.length),
    tool: mk('tool', toolChars, b.tool, tool.length),
    historyCount: history.length,
    toolCount: tool.length,
    totalChars: systemChars + historyChars + toolChars,
    over: (b.system > 0 && systemChars > b.system)
      || (b.history > 0 && historyChars > b.history)
      || (b.tool > 0 && toolChars > b.tool),
  };
}

function markReport(section, beforeChars, afterChars) {
  section.beforeChars = beforeChars;
  section.afterChars = afterChars;
  section.ratio = beforeChars > 0 ? Math.round((afterChars / beforeChars) * 1000) / 1000 : 1;
  section.keptPct = Math.round(section.ratio * 1000) / 10;
  section.over = section.budget > 0 && beforeChars > section.budget;
  section.compacted = afterChars < beforeChars;
  return section;
}

/**
 * 按三段预算压缩消息。
 * 规则：
 * - system 超限 → 只截断第一段 system；
 * - tool 超限 → 只截断 role=tool 的结果，从最旧开始，最新一条尽量保留；
 * - history 超限 → 只从最旧开始丢，且至少保留最近两轮用户对话（第二条最近的 user 起）；
 * - 任何未超限的段原样返回（同一个对象引用），保证“只压该类”。
 */
export function compactMessageSections(messages, budgets = DEFAULT_SECTION_BUDGETS, opts = {}) {
  const b = { ...DEFAULT_SECTION_BUDGETS, ...budgets };
  const input = Array.isArray(messages) ? messages.filter(Boolean) : [];
  const before = measureSections(input, b);
  let list = input.slice();
  const { systemIndex, history, tool } = classifySections(list);

  // ---- system ----
  if (systemIndex >= 0 && b.system > 0 && before.system.beforeChars > b.system) {
    const raw = textOf(list[systemIndex].content);
    const keep = Math.max(0, b.system - SYSTEM_MARKER.length);
    // 保留头尾、省略中段：系统提示的开头是角色设定，结尾常是工具桥目录或硬性规则，
    // 只截尾会把工具桥最后一行“怎么输出 JSON”切掉，模型就不知道该怎么调工具了。
    // 工具桥长度可由调用方通过 reserveSystemTailChars 指定，保证整段桥接留在尾部。
    const defaultTail = Math.floor(keep * 0.35);
    const tailLen = Math.max(0, Math.min(keep, positiveInt(opts.reserveSystemTailChars, defaultTail)));
    const headLen = Math.max(0, keep - tailLen);
    list[systemIndex] = {
      ...list[systemIndex],
      content: raw.slice(0, headLen) + SYSTEM_MARKER + (tailLen ? raw.slice(-tailLen) : ''),
    };
  }

  // ---- tool 结果 ----
  if (tool.length && b.tool > 0 && before.tool.beforeChars > b.tool) {
    const floor = Math.max(80, positiveInt(opts.toolFloorChars, 240));
    let excess = before.tool.beforeChars - b.tool;
    // 第一轮：从最旧的工具结果开始，先压到 floor，保留最新一条的完整内容。
    for (let k = 0; k < tool.length && excess > 0; k += 1) {
      const i = tool[k];
      const isNewest = k === tool.length - 1;
      if (isNewest && tool.length > 1) continue;
      const raw = textOf(list[i].content);
      if (raw.length <= floor) continue;
      const target = Math.max(floor, raw.length - excess);
      const cut = raw.length - target;
      if (cut <= 0) continue;
      const keep = Math.max(0, target - TOOL_MARKER.length);
      list[i] = { ...list[i], content: raw.slice(0, keep) + TOOL_MARKER };
      excess -= cut;
    }
    // 第二轮：仍超预算时，所有工具结果（含最新）压到均分额度。
    if (excess > 0) {
      const per = Math.max(1, Math.floor(b.tool / tool.length));
      const share = Math.max(0, per - TOOL_MARKER.length);
      const marker = per >= TOOL_MARKER.length ? TOOL_MARKER : TOOL_MARKER.slice(0, per);
      for (const i of tool) {
        const raw = textOf(list[i].content);
        if (raw.length <= share) continue;
        list[i] = { ...list[i], content: raw.slice(0, share) + marker };
      }
    }
  }

  // ---- history ----
  // 先按当前（可能已截断工具结果）重新找下标，避免索引错位。
  const afterTool = classifySections(list);
  // head 段保留下来的消息对象引用；二次复核时不能再改它们，否则前缀会变。
  const headKeep = new Set();
  let historyAction = 'dropped-oldest';
  if (afterTool.history.length && b.history > 0) {
    const historyChars = afterTool.history.reduce((n, i) => n + messageChars(list[i]), 0);
    if (historyChars > b.history) {
      const userIdx = afterTool.history.filter((i) => list[i].role === 'user');
      // 最近两轮：从倒数第二条 user 开始整段保留（含它后面的 assistant / tool）。
      const protectFrom = userIdx.length >= 2 ? userIdx[userIdx.length - 2] : (userIdx[0] ?? 0);
      const firstIdx = afterTool.systemIndex >= 0 ? afterTool.systemIndex + 1 : 0;
      const mode = String(opts.historyMode || 'head-tail');
      const headShareRaw = Number(opts.headShare);
      const headShare = Number.isFinite(headShareRaw) ? Math.max(0, Math.min(0.8, headShareRaw)) : 0.5;
      // head-tail：固定保留最早的几条，删掉中段。前缀（system + head）跨轮不变，
      // llama.cpp 的 LCP 匹配就能整段复用，只有尾段需要重新 prefill。
      // drop-oldest：旧行为，head 预算为 0，等价于只留尾段。
      const headBudget = mode === 'drop-oldest' ? 0 : Math.floor(b.history * headShare);
      const tailBudget = Math.max(0, b.history - headBudget);
      let start = list.length;
      let used = 0;
      for (let i = list.length - 1; i >= 0; i -= 1) {
        if (i === afterTool.systemIndex) continue;
        // 工具结果有独立的 tool 预算，不能在 history 预算里再算一遍；
        // 否则一段长工具结果会把最近对话挤掉。
        const chars = list[i] && list[i].role === 'tool' ? 0 : messageChars(list[i]);
        if (i < protectFrom && used + chars > tailBudget) break;
        start = i;
        used += chars;
      }
      // 截断点不能落在 tool 结果上，否则会把 assistant tool_calls 留在窗口外，
      // 形成“孤儿 tool 消息”，llama.cpp 的模板会直接报错。
      while (start > 0 && list[start] && list[start].role === 'tool') start -= 1;
      // 尾段尽量从一条 user 消息开始：否则窗口里会出现“没有提问的回答”，小模型会跟着跑偏。
      // 只会丢 protectFrom 之前的消息，最近两轮不受影响。
      while (start < protectFrom && list[start] && list[start].role !== 'user') start += 1;
      // 头段：从 system 之后按顺序吃满 head 预算，且不能伸进尾段。
      let headEnd = firstIdx - 1;
      let headUsed = 0;
      if (headBudget > 0) {
        for (let i = firstIdx; i < start; i += 1) {
          const chars = list[i] && list[i].role === 'tool' ? 0 : messageChars(list[i]);
          if (headUsed + chars > headBudget) break;
          headEnd = i;
          headUsed += chars;
        }
        // 头段末条不能停在“已发起工具调用、结果却落在被删中段”的 assistant 上。
        while (headEnd >= firstIdx && list[headEnd] && Array.isArray(list[headEnd].tool_calls) && list[headEnd].tool_calls.length) {
          headEnd -= 1;
        }
      }
      // 头尾之间必须真的删掉了东西；否则退化成只留尾段，保证预算一定被满足。
      const keepHead = headEnd >= firstIdx && headEnd < start - 1;
      if (start > 0) {
        const head = [];
        if (afterTool.systemIndex >= 0 && afterTool.systemIndex < start) head.push(list[afterTool.systemIndex]);
        if (keepHead) {
          for (let i = firstIdx; i <= headEnd; i += 1) {
            head.push(list[i]);
            headKeep.add(list[i]);
          }
          historyAction = 'dropped-middle';
        }
        const tail = list.slice(start);
        list = head.concat(tail);
      }
      // 最近两轮必须保留“消息结构”，但允许截断单条超长正文，否则一条 10 万字的
      // 粘贴内容会突破任何上下文窗口。工具调用参数不截，避免破坏协议。
      for (let k = 0; k < list.length; k += 1) {
        if (k === afterTool.systemIndex) continue;
        if (list[k] && list[k].role === 'tool') continue; // 工具结果只受 tool 预算约束
        if (headKeep.has(list[k])) continue; // 头段保持原样，前缀才能复用
        if (messageChars(list[k]) <= b.history) continue;
        const raw = textOf(list[k].content);
        if (raw.length <= b.history) continue;
        const keep = Math.max(200, b.history - HISTORY_MARKER.length);
        list[k] = { ...list[k], content: raw.slice(0, keep) + HISTORY_MARKER };
      }
    }
  }

  // ---- history 二次复核 ----
  // 首轮按“最近两轮整段保留”可能仍超 history 预算（例如多段超长粘贴）。
  // 此处只截普通消息正文，不动 tool 结果与 tool_calls，保证协议闭合；
  // 头段消息一律不截，否则下一轮的前缀就变了，缓存全部作废。
  let list2 = list;
  const postHistory = classifySections(list2);
  if (postHistory.history.length && b.history > 0) {
    const total = postHistory.history.reduce((n, i) => (list2[i].role === 'tool' ? n : n + messageChars(list2[i])), 0);
    if (total > b.history) {
      const plain = postHistory.history.filter((i) => list2[i].role !== 'tool' && !headKeep.has(list2[i]));
      const share = Math.max(200, Math.floor(b.history / Math.max(1, plain.length)) - HISTORY_MARKER.length);
      for (const i of plain) {
        const raw = textOf(list2[i].content);
        if (raw.length > share) list2[i] = { ...list2[i], content: raw.slice(0, share) + HISTORY_MARKER };
      }
    }
  }

  let after = measureSections(list2, b);
  let afterIndex = classifySections(list2);
  // 不变量：原请求有 system 时，最终消息必须仍有且只有第一段 system。
  if (afterIndex.systemIndex < 0 && systemIndex >= 0) {
    const sys = input[systemIndex];
    if (sys) {
      list2 = [sys, ...list2];
      after = measureSections(list2, b);
      afterIndex = classifySections(list2);
    }
  }
  const report = {
    system: markReport({ ...before.system }, before.system.beforeChars, after.system.beforeChars),
    history: markReport({ ...before.history }, before.history.beforeChars, after.history.beforeChars),
    tool: markReport({ ...before.tool }, before.tool.beforeChars, after.tool.beforeChars),
    totalBefore: before.totalChars,
    totalAfter: after.totalChars,
    changed: after.totalChars < before.totalChars,
    budgets: { ...b },
    at: new Date().toISOString(),
  };
  if (report.system.compacted) report.system.action = 'truncated';
  if (report.tool.compacted) {
    report.tool.action = 'truncated';
    report.tool.truncatedMessages = tool.length;
  }
  if (report.history.compacted) {
    report.history.action = historyAction;
    report.history.droppedMessages = Math.max(0, before.historyCount - afterIndex.history.length);
    report.history.protectedLastTwoRounds = true;
    report.history.headKept = headKeep.size;
  }
  // 计数：system 只算第一段；history/tool 用最终分类结果。
  report.system.count = afterIndex.systemIndex >= 0 ? 1 : 0;
  report.history.count = afterIndex.history.length;
  report.history.beforeCount = before.historyCount;
  report.tool.count = afterIndex.tool.length;
  report.tool.beforeCount = before.toolCount;
  return { messages: list2, report };
}

/** 只生成“原始 vs 最终”的统计，不再次修改消息；供网关 stats 使用。 */
export function buildCompactionReport(originalMessages, finalMessages, budgets = DEFAULT_SECTION_BUDGETS) {
  const b = { ...DEFAULT_SECTION_BUDGETS, ...budgets };
  const before = measureSections(originalMessages, b);
  const after = measureSections(finalMessages, b);
  const report = {
    system: markReport({ ...before.system }, before.system.beforeChars, after.system.beforeChars),
    history: markReport({ ...before.history }, before.history.beforeChars, after.history.beforeChars),
    tool: markReport({ ...before.tool }, before.tool.beforeChars, after.tool.beforeChars),
    totalBefore: before.totalChars,
    totalAfter: after.totalChars,
    changed: after.totalChars < before.totalChars,
    budgets: { ...b },
    at: new Date().toISOString(),
  };
  if (report.system.compacted) report.system.action = 'truncated';
  if (report.tool.compacted) report.tool.action = 'truncated';
  if (report.history.compacted) {
    // 这里只有“原始 vs 最终”两堆消息，认不出压缩模式；用“最早一条普通消息是否还在”
    // 判断是保头删中段还是整段丢最旧。
    report.history.action = headKeptAfterCompaction(originalMessages, finalMessages)
      ? 'dropped-middle'
      : 'dropped-oldest';
  }
  return report;
}

/** 最终消息里是否仍保留着原始历史的最早一条普通消息（保头模式）。 */
function headKeptAfterCompaction(originalMessages, finalMessages) {
  const first = (Array.isArray(originalMessages) ? originalMessages : [])
    .find((m) => m && m.role !== 'system' && m.role !== 'tool');
  if (!first) return false;
  const probe = textOf(first.content).slice(0, 200);
  if (!probe) return false;
  return (Array.isArray(finalMessages) ? finalMessages : [])
    .some((m) => m && m.role !== 'system' && textOf(m.content).startsWith(probe));
}

/** 面板一行摘要：system 100% · history 42% · tool 18%。 */
export function formatCompactionLine(report) {
  if (!report || !report.system) return '';
  const pct = (s) => (s.beforeChars > 0 ? Math.round((s.afterChars / s.beforeChars) * 100) : 100);
  return `system ${pct(report.system)}% · history ${pct(report.history)}% · tool ${pct(report.tool)}%`;
}

/**
 * 最后一道硬保险：压缩后仍超窗时，保住 system 和最后一条 user，把其余消息
 * 从最旧开始丢；仍超就截断最后一条 user 正文。宁可丢历史，也不把超窗请求发出去。
 */
export function hardClampMessages(messages, maxChars = 8000, marker = '\n[内容已按上下文硬上限截断]') {
  const list = Array.isArray(messages) ? messages.filter(Boolean) : [];
  let system = list.find((m) => m && m.role === 'system') || null;
  let lastUser = list.slice().reverse().find((m) => m && m.role === 'user') || null;
  const rest = list.filter((m) => m !== system && m !== lastUser);
  const budget = Math.max(256, Number(maxChars) || 8000);
  let used = (system ? messageChars(system) : 0) + (lastUser ? messageChars(lastUser) : 0);
  const keptRest = [];
  for (let i = rest.length - 1; i >= 0; i -= 1) {
    const m = rest[i];
    const c = messageChars(m);
    if (used + c > budget) continue;
    keptRest.unshift(m);
    used += c;
  }
  let sysOut = system;
  let userOut = lastUser;
  if (sysOut && used > budget) {
    const raw = textOf(sysOut.content);
    const keep = Math.max(0, budget - (lastUser ? messageChars(lastUser) : 0) - marker.length);
    sysOut = { ...sysOut, content: raw.slice(0, keep) + marker };
    used = messageChars(sysOut) + (lastUser ? messageChars(lastUser) : 0);
  }
  if (userOut && used > budget) {
    const raw = textOf(userOut.content);
    const keep = Math.max(0, budget - (sysOut ? messageChars(sysOut) : 0) - marker.length);
    userOut = { ...userOut, content: raw.slice(0, keep) + marker };
  }
  const out = [];
  if (sysOut) out.push(sysOut);
  out.push(...keptRest);
  if (userOut) out.push(userOut);
  // 丢掉中间消息后，不能留下孤儿 tool 消息。
  const cleaned = out.filter((m, i) => !(m.role === 'tool' && i > 0 && !out[i - 1]?.tool_calls));
  return {
    messages: cleaned.length ? cleaned : list.slice(-1),
    changed: cleaned.length !== list.length,
    maxChars: budget,
  };
}

/** A3-020：相同内容的工具结果只保留最后一次，旧的替换成短标记，协议仍然闭合。 */
export function dedupeToolMessages(messages) {
  const list = Array.isArray(messages) ? messages.slice() : [];
  const seen = new Map();
  let deduped = 0;
  for (let i = 0; i < list.length; i += 1) {
    const msg = list[i];
    if (!msg || msg.role !== 'tool') continue;
    const text = textOf(msg.content).trim();
    if (!text) continue;
    const key = text.length + '|' + text.slice(0, 80) + '|' + text.slice(-80);
    if (seen.has(key)) {
      const old = seen.get(key);
      list[old] = { ...list[old], content: '[重复工具结果已省略]' };
      deduped += 1;
    }
    seen.set(key, i);
  }
  return { messages: list, deduped };
}

/**
 * A3-005 / A3-015：把钉住的条目与跨会话记忆注入 system 前缀。
 * 只加在 system 文本里，不改历史消息；注入内容不参与压缩，保证多轮后仍在。
 */
export function injectPinsAndMemory(messages, cfg = {}) {
  const list = Array.isArray(messages) ? messages.slice() : [];
  const pins = Array.isArray(cfg.pins) ? cfg.pins.filter((p) => p && String(p.text || '').trim()) : [];
  const memory = cfg.memory && cfg.memory.enabled ? (Array.isArray(cfg.memory.facts) ? cfg.memory.facts : []) : [];
  const lines = [];
  for (const p of pins.slice(0, 12)) lines.push('[重要] ' + String(p.text).trim());
  for (const f of memory.slice(0, 3)) lines.push('[记忆] ' + String(f.text || f).trim());
  if (!lines.length) return list;
  const block = '\n\n' + lines.join('\n');
  const sysIndex = list.findIndex((m) => m && m.role === 'system');
  if (sysIndex >= 0) {
    list[sysIndex] = { ...list[sysIndex], content: textOf(list[sysIndex].content) + block };
  } else {
    list.unshift({ role: 'system', content: lines.join('\n') });
  }
  return list;
}
