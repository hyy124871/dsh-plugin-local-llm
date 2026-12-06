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

// ---- 5. 只超 history：只丢最旧，system 与工具原样，最近两轮保留 ----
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
  ok(!out.messages.some((m) => m.content === messages[1].content), '最旧一轮被丢弃');
  ok(out.report.history.droppedMessages > 0, '记录丢弃条数');
  ok(out.report.history.protectedLastTwoRounds === true, '标记最近两轮受保护');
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
  ok(!kept.includes(messages[1].content), 'payload 最旧一轮被丢');
  ok(out.stats.compacted.system.compacted === false, 'history 压缩不动 system');
}

// ---- 11. 面板数据源：gatewayStatus 暴露 lastCompaction ----
{
  const status = gatewayStatus();
  ok(Object.prototype.hasOwnProperty.call(status, 'lastCompaction'), 'gatewayStatus 暴露 lastCompaction 字段');
}

console.log(JSON.stringify({ checks }));
console.log('COMPACT TEST PASS');
