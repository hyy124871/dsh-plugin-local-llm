#!/usr/bin/env node
/**
 * 长时间写入回归：
 *  - 0.8B/安全文件模式的单步输出必须压到 6144，不再一次生成 2.9 万 token；
 *  - write 工具描述必须要求拆文件，避免把整个插件塞进一次 tool_call；
 *  - 大模型/普通 fast 档仍保留足够输出空间。
 */
import assert from 'node:assert/strict';
import { preparePayload } from '../src/gateway.mjs';
import { loadConfig } from '../src/settings.mjs';

const cfg = loadConfig();
const catalog = `<system-reminder>
<available_skills>
- \`dsh-doc\`: demo
</available_skills>
</system-reminder>`;
const skillTool = {
  type: 'function',
  function: {
    name: 'skill',
    description: 'Load a skill.',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  },
};
const writeTool = {
  type: 'function',
  function: {
    name: 'write',
    description: 'write a file',
    parameters: { type: 'object', properties: { file_path: { type: 'string' }, content: { type: 'string' } }, required: ['file_path', 'content'] },
  },
};
const tools = [skillTool, writeTool];

function run(messages, tier = 'fast') {
  const st = {
    modelId: 'local-test-model',
    modelName: 'local-test-model',
    ctx: 65536,
    capabilities: { supportsTools: true, contextLength: 65536, toolPolicy: 'native', tier },
    tokenProbe: null,
  };
  return preparePayload({ messages, tools, max_tokens: 32768 }, cfg, st);
}

const dshDocMessages = [
  { role: 'system', content: 'You are a coding agent.' },
  { role: 'user', content: catalog },
  { role: 'user', content: '制作deepseekharness番茄闹钟插件' },
  {
    role: 'assistant',
    content: null,
    tool_calls: [{ id: 's1', type: 'function', function: { name: 'skill', arguments: JSON.stringify({ name: 'dsh-doc' }) } }],
  },
  { role: 'tool', tool_call_id: 's1', content: '<skill_content name="dsh-doc">...</skill_content>' },
  { role: 'assistant', content: '开始创建文件。' },
];

// 1) dsh-doc 已加载：进入安全文件模式，单步输出压到 6144。
{
  const out = run(dshDocMessages);
  assert.equal(out.stats.dshDocLoaded, true, 'dsh-doc should be detected');
  assert.equal(out.stats.safeToolMode, true, 'dsh-doc should switch to safe tool mode');
  assert.equal(out.stats.outputCap, 6144, 'safe mode cap should be 6144');
  assert.ok(out.payload.max_tokens <= 6144, 'max_tokens must be capped | got=' + out.payload.max_tokens);
  const write = out.payload.tools.find((t) => t.function?.name === 'write');
  assert.ok(write, 'write tool should remain');
  assert.match(write.function.description, /6000 字符/, 'write description must ask for small files');
  assert.match(write.function.parameters.properties.content.description, /6000 字符/, 'content description must carry the limit');
  const system = String(out.payload.messages[0].content);
  assert.match(system, /6000 字符/, 'system guard should mention the write limit');
}

// 2) fast 档但没有安全模式：普通请求仍给 8192，不会把 0.8B 逼到 32768。
{
  const out = run([
    { role: 'system', content: 'You are a coding agent.' },
    { role: 'user', content: '写一个短脚本' },
  ]);
  assert.equal(out.stats.safeToolMode, false, 'plain fast request should not be safe mode');
  assert.equal(out.stats.outputCap, 8192, 'fast tier cap should be 8192');
  assert.ok(out.payload.max_tokens <= 8192, 'fast max_tokens must be capped');
}

// 3) 大模型 ordinary 请求：仍保留 32768，不被小模型策略误伤。
{
  const out = run([
    { role: 'system', content: 'You are a coding agent.' },
    { role: 'user', content: '写一个短脚本' },
  ], 'balanced');
  assert.equal(out.stats.outputCap, 32768, 'balanced tier should keep full output');
  assert.ok(out.payload.max_tokens <= 32768, 'balanced max_tokens should stay within normal cap');
}

console.log('test-output-cap: PASS (3 groups)');
