// D4：三段压缩（system / history / tool）回归。
// 重点不是“压了多少”，而是“没超限的段一个字都不动”。
import { preparePayload, gatewayStatus } from '../src/gateway.mjs';
import { capabilitiesFor } from '../src/capabilities.mjs';
import { loadConfig } from '../src/settings.mjs';
import {
  DEFAULT_SECTION_BUDGETS,
  sectionBudgets,
  measureSections,
  compactMessageSections,
  compactOptions,
  buildCompactionReport,
  formatCompactionLine,
} from '../src/compact.mjs';

let checks = 0;
function ok(cond, label) {
  checks += 1;
  if (!cond) throw new Error('FAIL: ' + label);
}

const text = (n, ch = '字') => ch.repeat(n);
const user = (s) => ({ role: 'user', content: s });
const assistant = (s) => ({ role: 'assistant', content: s });
const toolCall = (id) => ({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'read', arguments: '{"path":"a.txt"}' } }] });
const toolResult = (id, s) => ({ role: 'tool', tool_call_id: id, content: s });

// ---- 1. 配置读取 ----
{
  const b = sectionBudgets({ gateway: {} });
  ok(b.system === DEFAULT_SECTION_BUDGETS.system, '默认 system 预算');
  ok(b.history === DEFAULT_SECTION_BUDGETS.history, '默认 history 预算');
  ok(b.tool === DEFAULT_SECTION_BUDGETS.tool, '默认 tool 预算');
  const old = sectionBudgets({ gateway: { maxConversationChars: 7777, maxSystemChars: 1500 } });
  ok(old.history === DEFAULT_SECTION_BUDGETS.history, '旧 lean 预算不直接套到普通请求');
  ok(old.system === DEFAULT_SECTION_BUDGETS.system, '旧 maxSystemChars 不影响新 system 预算');
  const custom = sectionBudgets({ gateway: { compactSystemChars: 100, compactHistoryChars: 200, compactToolChars: 300 } });
  ok(custom.system === 100 && custom.history === 200 && custom.tool === 300, '三段预算可独立配置');
}

// ---- 2. 全部未超限：原样返回，引用不变 ----
{
  const messages = [user('系统外')];
  const system = { role: 'system', content: text(100) };
  messages.unshift(system);
  messages.push(assistant(text(100)), user(text(100)));
  const before = measureSections(messages);
  const out = compactMessageSections(messages, { system: 1000, history: 1000, tool: 1000 });
  ok(out.report.changed === false, '未超限不标记 changed');
  ok(out.report.system.ratio === 1 && out.report.history.ratio === 1 && out.report.tool.ratio === 1, '未超限三段比例都是 1');
  ok(out.messages[0] === system, '未超限 system 对象引用不变');
  ok(out.messages[1] === messages[1], '未超限历史对象引用不变');
  ok(before.totalChars === out.report.totalAfter, '未超限总字符不变');
}

// ---- 3. 只超 system：只截 system，历史与工具原样 ----
{
  const oldHistory = user(text(2000));
  const toolMsg = toolResult('c1', text(1000));
  const messages = [
    { role: 'system', content: text(12000) },
    oldHistory,
    toolCall('c1'),
    toolMsg,
    user('最新问题'),
  ];
  const out = compactMessageSections(messages, { system: 6000, history: 10000, tool: 5000 });
  ok(out.report.system.compacted, 'system 超限被压缩');
  ok(out.report.system.afterChars <= 6000, 'system 压到预算内 | got=' + out.report.system.afterChars);
  ok(out.messages[0].content.includes('[系统提示已按本地小模型模式精简]'), 'system 带精简标记');
  ok(out.report.history.compacted === false, 'system 超限不压历史');
  ok(out.messages[1] === oldHistory, '历史消息对象引用不变');
  ok(out.report.tool.compacted === false, 'system 超限不压工具结果');
  ok(out.messages[3] === toolMsg, '工具消息对象引用不变');
}

// ---- 4. 只超 tool：只截工具结果，system 与最近两轮原样 ----
{
  const sys = { role: 'system', content: text(3000) };
  const rounds = [];
  for (let i = 1; i <= 4; i += 1) {
    rounds.push(user('第' + i + '轮问题 ' + text(300)));
    rounds.push(assistant('第' + i + '轮回答 ' + text(300)));
  }
  const lastTwo = rounds.slice(-4).map((m) => m.content);
  const bigTool = toolResult('c9', text(20000));
  const messages = [sys, ...rounds, toolCall('c9'), bigTool, user('请总结工具结果')];
  const out = compactMessageSections(messages, { system: 6000, history: 12000, tool: 4000 });
  ok(out.report.tool.compacted, '长工具结果被压缩');
  ok(out.report.tool.afterChars <= 4000, '工具结果压到预算内 | got=' + out.report.tool.afterChars);
  ok(out.report.system.compacted === false, '长工具结果不压 system');
  ok(out.messages[0] === sys, 'system 对象引用不变');
  ok(out.report.history.compacted === false, '长工具结果不压历史');
  const kept = out.messages.filter((m) => m.role === 'user' || m.role === 'assistant').map((m) => m.content);
  ok(lastTwo.every((c) => kept.includes(c)), '最近两轮对话完整保留');
  const t = out.messages.find((m) => m.role === 'tool');
  ok(t && t.tool_call_id === 'c9', '工具结果保留 tool_call_id');
}

// ---- 5. 只超 history：默认保头删中段，head 跨轮不变 ----
{
  const sys = { role: 'system', content: text(2000) };
  const messages = [sys];
  for (let i = 1; i <= 20; i += 1) {
    messages.push(user('旧问题' + i + ' ' + text(500)));
    messages.push(assistant('旧回答' + i + ' ' + text(500)));
  }
  const toolMsg = toolResult('c2', '短工具结果');
  messages.push(toolCall('c2'), toolMsg, user('最后问题'), assistant('最后回答'));
  const lastQuestion = messages[messages.length - 2];
  const lastAnswer = messages[messages.length - 1];
  const out = compactMessageSections(messages, { system: 6000, history: 4000, tool: 4000 });
  ok(out.report.history.compacted, 'history 超限被压缩');
  ok(out.messages[0] === sys, 'history 压缩不动 system');
  ok(out.messages.some((m) => m === toolMsg), 'history 压缩不动工具结果');
  ok(out.messages.includes(lastQuestion) && out.messages.includes(lastAnswer), '最近两轮结构保留');
  ok(out.messages.some((m) => m === messages[1]), '保头：最旧一轮被保留');
  ok(!out.messages.some((m) => m === messages[9]), '中段被删除');
  ok(out.report.history.action === 'dropped-middle', '记录为删中段 | got=' + out.report.history.action);
  ok(out.report.history.headKept > 0, '记录 head 条数 | got=' + out.report.history.headKept);
  ok(out.report.history.droppedMessages > 0, '记录丢弃条数');
  ok(out.report.history.protectedLastTwoRounds === true, '标记最近两轮受保护');
  // 旧模式仍然可用：显式 drop-oldest 时不保留 head。
  const legacy = compactMessageSections(messages, { system: 6000, history: 4000, tool: 4000 }, { historyMode: 'drop-oldest' });
  ok(!legacy.messages.some((m) => m === messages[1]), 'drop-oldest 旧模式丢弃最旧一轮');
  ok(legacy.report.history.action === 'dropped-oldest', '旧模式记录为丢最旧');
  ok(legacy.report.history.headKept === 0, '旧模式 head 为 0');
  ok(legacy.messages.includes(lastQuestion) && legacy.messages.includes(lastAnswer), '旧模式最近两轮仍保留');
}

// ---- 6. 工具消息不会变成孤儿 ----
{
  const messages = [
    { role: 'system', content: text(100) },
    user('查文件'),
    toolCall('c3'),
    toolResult('c3', text(9000)),
    user('结果呢'),
  ];
  const out = compactMessageSections(messages, { system: 1000, history: 1000, tool: 1000 });
  for (let i = 0; i < out.messages.length; i += 1) {
    if (out.messages[i].role !== 'tool') continue;
    const prev = out.messages[i - 1];
    ok(prev && prev.role === 'assistant' && Array.isArray(prev.tool_calls) && prev.tool_calls.length > 0, '工具消息前仍有 assistant tool_calls');
  }
}

// ---- 7. buildCompactionReport：原始 vs 最终 ----
{
  const messages = [{ role: 'system', content: text(1000) }, user(text(500)), toolCall('c4'), toolResult('c4', text(5000)), user('完')];
  const out = compactMessageSections(messages, { system: 200, history: 1000, tool: 200 });
  const report = buildCompactionReport(messages, out.messages, { system: 200, history: 1000, tool: 200 });
  ok(report.system.ratio <= 0.25, '报告 system 比例正确');
  ok(report.tool.afterChars <= 200, '报告工具结果已压缩');
  ok(typeof formatCompactionLine(report) === 'string' && formatCompactionLine(report).includes('system'), '面板摘要可生成');
}

// ---- 8. preparePayload：长工具结果只压工具，system 与最近两轮原样 ----
const baseCfg = loadConfig();
const cfg = {
  ...baseCfg,
  gateway: {
    ...baseCfg.gateway,
    leanPrompt: true,
    leanThresholdChars: 18000,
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
  { modelId: 'local-2b', contextLength: 32768 },
);
const st = { modelName: 'local-2b', modelId: 'local-2b', ctx: 32768, capabilities: caps };
{
  const sys = { role: 'system', content: text(3000) };
  const rounds = [];
  for (let i = 1; i <= 3; i += 1) {
    rounds.push(user('第' + i + '轮 ' + text(400)));
    rounds.push(assistant('回答' + i + ' ' + text(400)));
  }
  const lastTwo = rounds.slice(-4).map((m) => m.content);
  const bigTool = toolResult('c5', text(20000));
  const messages = [sys, ...rounds, toolCall('c5'), bigTool, user('总结一下')];
  const out = preparePayload({ messages, max_tokens: 2048 }, cfg, st);
  ok(out.stats.lean === false, '长工具结果不再触发整体精简');
  ok(out.stats.compacted.tool.compacted === true, 'stats 记录工具段被压缩');
  ok(out.stats.compacted.system.compacted === false, 'stats 记录 system 未压缩');
  ok(out.stats.compacted.history.compacted === false, 'stats 记录 history 未压缩');
  ok(out.payload.messages[0].content === sys.content, 'payload system 原文保留');
  const kept = out.payload.messages.map((m) => m.content);
  ok(lastTwo.every((c) => kept.includes(c)), 'payload 最近两轮原文保留');
  const t = out.payload.messages.find((m) => m.role === 'tool');
  ok(t && t.content.length <= 4000, 'payload 工具结果不超过预算 | got=' + (t ? t.content.length : -1));
  ok(out.stats.compacted.tool.keptPct < 100, 'stats 工具段比例小于 100%');
  ok(out.stats.compacted.system.keptPct === 100, 'stats system 比例 100%');
}

// ---- 9. preparePayload：只超 system 时只压 system ----
{
  const sysText = text(12000);
  const hist = user('历史问题 ' + text(500));
  const messages = [{ role: 'system', content: sysText }, hist, user('最新')];
  const out = preparePayload({ messages, max_tokens: 2048 }, cfg, st);
  ok(out.stats.compacted.system.compacted === true, 'payload system 超限被压');
  ok(out.payload.messages[0].content.length <= 6000, 'payload system 进入预算');
  ok(out.stats.compacted.history.compacted === false, 'payload 历史未动');
  ok(out.payload.messages.some((m) => m.content === hist.content), 'payload 历史原文保留');
}

// ---- 10. preparePayload：只超 history 时保留最近两轮 ----
{
  const messages = [{ role: 'system', content: text(1000) }];
  for (let i = 1; i <= 12; i += 1) {
    messages.push(user('旧问题' + i + ' ' + text(600)));
    messages.push(assistant('旧回答' + i + ' ' + text(600)));
  }
  messages.push(user('最后问题'), assistant('最后回答'));
  const out = preparePayload({ messages, max_tokens: 2048 }, cfg, st);
  ok(out.stats.compacted.history.compacted === true, 'payload history 超限被压');
  const kept = out.payload.messages.map((m) => m.content);
  ok(kept.includes('最后问题') && kept.includes('最后回答'), 'payload 最近两轮保留');
  ok(kept.includes(messages[1].content), 'payload 保头：最旧一轮仍在');
  const keptSet = new Set(kept);
  const dropped = messages.filter((m, i) => i > 0 && !keptSet.has(m.content));
  ok(dropped.length > 0, 'payload 中段被删');
  ok(!dropped.includes(messages[1]), '被删集合里没有最旧一条');
  const firstTail = out.payload.messages[1 + out.stats.compacted.history.headKept];
  ok(!firstTail || firstTail.role === 'user' || firstTail.role === 'system', '尾段从 user 边界开始 | got=' + (firstTail && firstTail.role));
  ok(out.stats.compacted.system.compacted === false, 'history 压缩不动 system');
}

// ---- 12. 前缀稳定：连续两轮压缩后，system + head 一个对象都不变 ----
{
  const sys = { role: 'system', content: text(1000) };
  const base = [sys];
  for (let i = 1; i <= 10; i += 1) {
    base.push(user('旧问题' + i + ' ' + text(600)), assistant('旧回答' + i + ' ' + text(600)));
  }
  const turn1 = base.concat([user('第 11 轮 ' + text(600)), assistant('第 11 轮答 ' + text(600))]);
  const turn2 = turn1.concat([user('第 12 轮 ' + text(600)), assistant('第 12 轮答 ' + text(600))]);
  const budgets = { system: 6000, history: 8000, tool: 4000 };
  const o1 = compactMessageSections(turn1, budgets);
  const o2 = compactMessageSections(turn2, budgets);
  const headLen = o1.report.history.headKept;
  ok(headLen > 0, '保头模式至少保留一条');
  ok(o2.report.history.headKept === headLen, '两轮 head 条数一致 | ' + o2.report.history.headKept + ' vs ' + headLen);
  for (let k = 0; k <= headLen; k += 1) {
    ok(o1.messages[k] === o2.messages[k], '前缀第 ' + k + ' 条跨轮不变');
  }
}

// ---- 13. 协议闭合：压缩后不允许留下悬空的 tool_calls ----
{
  const messages = [{ role: 'system', content: text(200) }];
  for (let i = 1; i <= 8; i += 1) {
    messages.push(user('问' + i + ' ' + text(400)));
    messages.push(toolCall('t' + i));
    messages.push(toolResult('t' + i, text(300)));
    messages.push(assistant('答' + i + ' ' + text(400)));
  }
  messages.push(user('最后'));
  const out = compactMessageSections(messages, { system: 6000, history: 3000, tool: 4000 });
  const pending = new Set();
  for (const m of out.messages) {
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const c of m.tool_calls) pending.add(c.id);
    }
    if (m.role === 'tool') pending.delete(m.tool_call_id);
  }
  ok(pending.size === 0, '没有悬空的 tool_calls | ' + [...pending].join(','));
  for (let i = 0; i < out.messages.length; i += 1) {
    if (out.messages[i].role !== 'tool') continue;
    const prev = out.messages[i - 1];
    ok(prev && prev.role !== 'user', 'tool 消息前不是 user | i=' + i);
  }
}

// ---- 14. compactOptions：配置映射 ----
{
  const o = compactOptions({ gateway: { compactHistoryMode: 'drop-oldest', compactHeadShare: 0.3 } });
  ok(o.historyMode === 'drop-oldest' && o.headShare === 0.3, '配置映射到 opts');
  const d = compactOptions({ gateway: {} });
  ok(d.historyMode === 'head-tail' && d.headShare === 0.5, '默认 head-tail / 0.5');
  const extra = compactOptions({ gateway: {} }, { reserveSystemTailChars: 120 });
  ok(extra.reserveSystemTailChars === 120, '保留调用方额外 opts');
}

// ---- 11. 面板数据源：gatewayStatus 暴露 lastCompaction ----
{
  const status = gatewayStatus();
  ok(Object.prototype.hasOwnProperty.call(status, 'lastCompaction'), 'gatewayStatus 暴露 lastCompaction 字段');
}

console.log(JSON.stringify({ checks }));
console.log('COMPACT TEST PASS');
