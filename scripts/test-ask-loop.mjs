#!/usr/bin/env node
/**
 * BUG-16 回归：本地模型在 ask_user_question 收到答案后反复发同一个确认问题。
 * 覆盖：
 *  - 已回答：移除 ask_user_question 工具、折叠重复回合、注入答案约束
 *  - 未回答：保留工具、不注入约束
 *  - 新一轮真实用户消息：重新允许 ask_user_question
 */
import assert from 'node:assert/strict';
import { preparePayload } from '../src/gateway.mjs';
import { loadConfig } from '../src/settings.mjs';

const cfg = loadConfig();
const ASK = 'ask_user_question';
const baseTools = [
  { type: 'function', function: { name: ASK, description: 'ask', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } } },
];

function askCall(id, question = 'Do you want me to create the plugin?') {
  return {
    role: 'assistant',
    content: '',
    tool_calls: [{
      id,
      type: 'function',
      function: { name: ASK, arguments: JSON.stringify({ questions: [{ id: 'confirm-create', question }] }) },
    }],
  };
}

function result(id, answer = 'Yes') {
  return {
    role: 'tool',
    tool_call_id: id,
    content: JSON.stringify({ answers: [{ id: 'confirm-create', selected: [answer] }] }),
  };
}

function run(messages, tools = baseTools) {
  const st = {
    modelId: 'local-test-model',
    modelName: 'local-test-model',
    ctx: 65536,
    capabilities: { supportsTools: true, contextLength: 65536, toolPolicy: 'native' },
    tokenProbe: null,
  };
  return preparePayload({ messages, tools }, cfg, st);
}

function hasAskTool(payload) {
  return (payload.tools || []).some((t) => t?.function?.name === ASK);
}

function askRounds(payload) {
  return (payload.messages || []).filter((m) => m.role === 'assistant' &&
    Array.isArray(m.tool_calls) && m.tool_calls.some((tc) => tc?.function?.name === ASK)).length;
}

// 1) 已回答 + 连续重复 3 次：只保留第一次，工具被移除，system 带答案。
{
  const messages = [
    { role: 'system', content: 'You are a coding agent.' },
    { role: 'user', content: '制作番茄闹钟插件' },
    askCall('a1'), result('a1', 'Yes'),
    askCall('a2'), result('a2', 'Yes'),
    { role: 'user', content: 'You are repeating the exact same tool call with identical arguments.' },
    askCall('a3'), result('a3', 'No'),
  ];
  const out = run(messages);
  assert.equal(out.stats.askToolBlocked, true, 'answered ask should block tool');
  assert.equal(out.stats.askRoundsCollapsed, 2, 'two duplicate rounds should be collapsed');
  assert.equal(hasAskTool(out.payload), false, 'ask_user_question must be removed from tools');
  assert.equal(askRounds(out.payload), 1, 'only the first ask round should remain');
  const system = String(out.payload.messages[0].content);
  assert.match(system, /已经.*回答过 ask_user_question/, 'system should state the question was answered');
  assert.match(system, /不要再次调用 ask_user_question/, 'system should forbid repeating the tool');
  assert.match(system, /Yes/, 'system should carry the actual answer');
}

// 2) 未回答：工具保留，不注入“已回答”约束。
{
  const out = run([
    { role: 'system', content: 'You are a coding agent.' },
    { role: 'user', content: '制作番茄闹钟插件' },
    askCall('a1'),
  ]);
  assert.equal(out.stats.askToolBlocked, false, 'unanswered ask must not block tool');
  assert.equal(hasAskTool(out.payload), true, 'ask tool should remain available');
  assert.doesNotMatch(String(out.payload.messages[0].content), /已经.*回答过 ask_user_question/);
}

// 3) 用户回答了，随后又提出新的任务：新一轮应重新允许提问。
{
  const out = run([
    { role: 'system', content: 'You are a coding agent.' },
    { role: 'user', content: '制作番茄闹钟插件' },
    askCall('a1'), result('a1', 'Yes'),
    { role: 'user', content: '再帮我做一个倒计时插件' },
  ]);
  assert.equal(out.stats.askToolBlocked, false, 'a new user turn should reset the ask guard');
  assert.equal(hasAskTool(out.payload), true, 'ask tool should be enabled for the new turn');
}

// 4) 注入的 repeat 提醒不应被当成新的真实用户请求。
{
  const out = run([
    { role: 'system', content: 'You are a coding agent.' },
    { role: 'user', content: '制作番茄闹钟插件' },
    askCall('a1'), result('a1', 'Yes'),
    { role: 'user', content: 'Repeated tool call detected: - tool: ask_user_question - consecutive_calls: 3' },
    askCall('a2'), result('a2', 'Yes'),
  ]);
  assert.equal(out.stats.askToolBlocked, true, 'repeat reminder must not count as a new user turn');
  assert.equal(hasAskTool(out.payload), false, 'ask tool must stay blocked under reminders');
}

// 5) 拿到答案后已经继续做别的工具调用：下一轮恢复 ask 工具，允许提出新的问题。
{
  const out = run([
    { role: 'system', content: 'You are a coding agent.' },
    { role: 'user', content: '制作番茄闹钟插件' },
    askCall('a1'), result('a1', 'Yes'),
    { role: 'assistant', content: '', tool_calls: [{ id: 'r1', type: 'function', function: { name: 'read_file', arguments: '{"path":"README.md"}' } }] },
    { role: 'tool', tool_call_id: 'r1', content: 'README content' },
  ]);
  assert.equal(out.stats.askToolAnswered, true, 'answer should still be detected');
  assert.equal(out.stats.askToolProgressed, true, 'other tool work should count as progress');
  assert.equal(out.stats.askToolBlocked, false, 'progress should re-enable ask tool');
  assert.equal(hasAskTool(out.payload), true, 'ask tool should be available after progress');
  assert.match(String(out.payload.messages[0].content), /新的、不同的信息/, 'guard should allow new questions');
}

console.log('PASS test-ask-loop: 5 groups');
