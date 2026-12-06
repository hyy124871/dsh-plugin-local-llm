#!/usr/bin/env node
/**
 * 回归：本地小模型把“找文件”变成 glob 自回归循环。
 * 覆盖：
 *  - 同一轮 4 次查找后移除 glob、注入停止指令
 *  - 查找次数不足时不干预
 *  - 新一轮真实用户消息后重新允许查找
 *  - 注入的 repeat-tool-reminder 不算新用户轮次
 */
import assert from 'node:assert/strict';
import { preparePayload } from '../src/gateway.mjs';
import { loadConfig } from '../src/settings.mjs';

const cfg = loadConfig();
const baseTools = [
  { type: 'function', function: { name: 'glob', description: 'find files', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'read', description: 'read file', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'write', description: 'write file', parameters: { type: 'object', properties: {} } } },
];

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

function globRound(i, pattern = '**/*.js', result = 'No files found') {
  return [
    { role: 'assistant', content: '', tool_calls: [{ id: `g${i}`, type: 'function', function: { name: 'glob', arguments: JSON.stringify({ pattern }) } }] },
    { role: 'tool', tool_call_id: `g${i}`, content: result },
  ];
}

function hasGlob(payload) {
  return (payload.tools || []).some((t) => t?.function?.name === 'glob');
}

// 1) 找到上限：glob 被移除，system 带停止指令，统计正确。
{
  const messages = [{ role: 'system', content: 'You are a coding agent.' }, { role: 'user', content: '找到番茄钟插件源码' }];
  for (let i = 1; i <= 5; i += 1) messages.push(...globRound(i, `**/*.${i}`));
  const out = run(messages);
  assert.equal(out.stats.searchLoopDetected, true, '5 glob calls should trigger loop guard');
  assert.equal(out.stats.searchCalls, 5);
  assert.equal(out.stats.searchToolBlocked, true);
  assert.equal(hasGlob(out.payload), false, 'glob must be removed from tools');
  const system = String(out.payload.messages[0].content);
  assert.match(system, /立即停止查找/);
  assert.match(system, /不要再调用 glob/);
}

// 2) 只有 2 次：不触发，glob 保留。
{
  const messages = [{ role: 'system', content: 'You are a coding agent.' }, { role: 'user', content: '找到番茄钟插件源码' }];
  for (let i = 1; i <= 2; i += 1) messages.push(...globRound(i, `**/*.${i}`));
  const out = run(messages);
  assert.equal(out.stats.searchLoopDetected, false);
  assert.equal(hasGlob(out.payload), true);
  assert.doesNotMatch(String(out.payload.messages[0].content), /立即停止查找/);
}

// 3) 新用户消息重置计数。
{
  const messages = [{ role: 'system', content: 'You are a coding agent.' }, { role: 'user', content: '找出所有源码' }];
  for (let i = 1; i <= 5; i += 1) messages.push(...globRound(i, `**/*.${i}`));
  messages.push({ role: 'user', content: '算了，只读 README.md' });
  const out = run(messages);
  assert.equal(out.stats.searchLoopDetected, false, 'new user turn should reset the search counter');
  assert.equal(hasGlob(out.payload), true);
}

// 4) Harness 注入的 repeat 提醒不算新用户轮次。
{
  const messages = [{ role: 'system', content: 'You are a coding agent.' }, { role: 'user', content: '找出所有源码' }];
  for (let i = 1; i <= 3; i += 1) messages.push(...globRound(i, `**/*.${i}`));
  messages.push({ role: 'user', content: '上下文注入 · repeat-tool-reminder · glob × 3' });
  messages.push(...globRound(4, '**/*.mjs'));
  const out = run(messages);
  assert.equal(out.stats.searchLoopDetected, true, 'injected reminder must not reset counter');
  assert.equal(hasGlob(out.payload), false);
}

console.log('PASS test-search-loop: 4 groups');
