#!/usr/bin/env node
/**
 * BUG-17 回归：本地模型把 skill 当“创建技能/查文档”入口，连续猜中文技能名。
 * 覆盖：
 *  - 从 <available_skills> 提取精确技能名并写入 skill 参数 enum
 *  - 无效 skill 回合折叠 + 本轮移除 skill 工具 + system 硬约束
 *  - 正常有效 skill 回合保留
 *  - 新一轮真实用户消息重置封锁
 */
import assert from 'node:assert/strict';
import { preparePayload } from '../src/gateway.mjs';
import { loadConfig } from '../src/settings.mjs';

const cfg = loadConfig();
const SKILLS = ['diagnose-windows-sandbox-acl', 'dsh-doc', 'office', 'office-docx', 'office-pptx', 'office-xlsx'];
const catalog = `<system-reminder>
A skill is a reusable set of task-specific instructions. The following skills are available in this session:

<available_skills>
${SKILLS.map((name) => `- \`${name}\`: demo skill`).join('\n')}
</available_skills>
</system-reminder>`;

const skillTool = {
  type: 'function',
  function: {
    name: 'skill',
    description: 'Load the full instructions for a skill.',
    parameters: { type: 'object', properties: { name: { type: 'string', description: 'The exact skill name.' } }, required: ['name'] },
  },
};
const writeTool = {
  type: 'function',
  function: {
    name: 'write',
    description: 'write a file',
    parameters: { type: 'object', properties: { file_path: { type: 'string' }, content: { type: 'string' } } },
  },
};
const jobTool = { type: 'function', function: { name: 'job_kill', description: 'kill a job', parameters: { type: 'object', properties: {} } } };
const goalTool = { type: 'function', function: { name: 'get_goal', description: 'get goal', parameters: { type: 'object', properties: {} } } };
const baseTools = [skillTool, writeTool, jobTool, goalTool];

function skillCall(id, name, content = '') {
  return {
    role: 'assistant',
    content,
    tool_calls: [{ id, type: 'function', function: { name: 'skill', arguments: JSON.stringify({ name }) } }],
  };
}

function result(id, text) {
  return { role: 'tool', tool_call_id: id, content: text };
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

function hasSkillTool(payload) {
  return (payload.tools || []).some((t) => t?.function?.name === 'skill');
}

// 1) 两次无效 skill：回合被折叠、工具被移除、system 写入合法名单和“不能创建”。
{
  const out = run([
    { role: 'system', content: 'You are a coding agent.' },
    { role: 'user', content: catalog },
    { role: 'user', content: '制作deepseekharness番茄闹钟插件' },
    skillCall('s1', '番茄闹钟'), result('s1', 'Error: invalid skill name "番茄闹钟"'),
    skillCall('s2', 'DSH 文档'), result('s2', 'Error: invalid skill name "DSH 文档"'),
  ]);
  assert.equal(out.stats.invalidSkillBlocked, true, 'invalid skill should block skill tool');
  assert.equal(out.stats.invalidSkillRoundsCollapsed, 2, 'both invalid rounds should be collapsed');
  assert.equal(hasSkillTool(out.payload), false, 'skill tool must be removed this turn');
  assert.equal(out.stats.safeToolMode, true, 'invalid skill should switch to safe file tools');
  assert.deepEqual((out.payload.tools || []).map((t) => t.function.name), ['write'], 'only safe file tools should remain');
  assert.equal((out.payload.messages || []).filter((m) => m.role === 'assistant' &&
    (m.tool_calls || []).some((tc) => tc.function?.name === 'skill')).length, 0, 'invalid skill rounds must be removed from history');
  const system = String(out.payload.messages[0].content);
  assert.match(system, /skill 工具只能加载当前会话里已经存在的技能/, 'system should explain skill semantics');
  assert.match(system, /不要声称自己无法创建插件/, 'system should not let the model refuse file creation');
  assert.match(system, /dsh-doc/, 'system should carry valid skill names');
}

// 2) 没有无效调用：skill 工具保留，name 参数收紧为 enum，描述禁止创建技能。
{
  const out = run([
    { role: 'system', content: 'You are a coding agent.' },
    { role: 'user', content: catalog },
    { role: 'user', content: '看一下 DSH 插件文档' },
  ]);
  assert.equal(out.stats.invalidSkillBlocked, false, 'no invalid history should keep skill tool');
  assert.equal(out.stats.availableSkillNames, SKILLS.length, 'all skill names should be extracted');
  assert.equal(hasSkillTool(out.payload), true, 'skill tool should stay available');
  const tool = out.payload.tools.find((t) => t.function?.name === 'skill');
  assert.deepEqual(tool.function.parameters.properties.name.enum, SKILLS, 'skill name must be constrained to enum');
  assert.match(tool.function.description, /不能创建、安装或定义技能/, 'description must forbid creating skills');
  assert.match(tool.function.description, /dsh-doc/, 'description should map DSH docs to dsh-doc');
}

// 3) 有效 skill 调用不能被折叠掉。
{
  const out = run([
    { role: 'system', content: 'You are a coding agent.' },
    { role: 'user', content: catalog },
    { role: 'user', content: '看一下 DSH 插件文档' },
    skillCall('s1', 'dsh-doc'), result('s1', 'Skill loaded: dsh-doc\n...'),
    { role: 'assistant', content: '已加载文档，继续。' },
  ]);
  assert.equal(out.stats.invalidSkillBlocked, false, 'valid skill result should not block');
  assert.equal(out.stats.invalidSkillRoundsCollapsed, 0, 'valid skill round must not be collapsed');
  const ask = (out.payload.messages || []).find((m) => m.role === 'assistant' &&
    (m.tool_calls || []).some((tc) => tc.function?.name === 'skill'));
  assert.ok(ask, 'valid skill call should remain in history');
}

// 4) 新一轮真实用户消息重置封锁。
{
  const out = run([
    { role: 'system', content: 'You are a coding agent.' },
    { role: 'user', content: catalog },
    { role: 'user', content: '制作番茄闹钟插件' },
    skillCall('s1', '番茄闹钟'), result('s1', 'Error: invalid skill name "番茄闹钟"'),
    { role: 'user', content: '重新做一个倒计时插件' },
  ]);
  assert.equal(out.stats.invalidSkillBlocked, false, 'a new real user turn should reset invalid skill block');
  assert.equal(hasSkillTool(out.payload), true, 'skill tool should be available in the new turn');
  const tool = out.payload.tools.find((t) => t.function?.name === 'skill');
  assert.deepEqual(tool.function.parameters.properties.name.enum, SKILLS, 'skill enum should remain active');
}

// 5) dsh-doc 加载成功后又猜 dsh-plugin-development / dsh-tool-design：
// 这是 Harness 的 “is unknown or no longer available” 文案，必须识别并折叠，
// 但前面成功的 dsh-doc 回合要保留。
{
  const out = run([
    { role: 'system', content: 'You are a coding agent.' },
    { role: 'user', content: catalog },
    { role: 'user', content: '制作deepseekharness番茄闹钟插件' },
    skillCall('s1', 'dsh-doc'), result('s1', '<skill_content name="dsh-doc">...</skill_content>'),
    skillCall('s2', 'dsh-plugin-development'), result('s2', 'Error: skill "dsh-plugin-development" is unknown or no longer available'),
    skillCall('s3', 'dsh-tool-design'), result('s3', 'Error: skill "dsh-tool-design" is unknown or no longer available'),
  ]);
  assert.equal(out.stats.invalidSkillBlocked, true, 'unknown/no-longer-available errors must block skill');
  assert.equal(out.stats.invalidSkillRoundsCollapsed, 2, 'both after-dsh-doc guesses should be collapsed');
  assert.equal(hasSkillTool(out.payload), false, 'skill tool must be removed after invalid names');
  const remaining = (out.payload.messages || []).filter((m) => m.role === 'assistant' &&
    (m.tool_calls || []).some((tc) => tc.function?.name === 'skill'));
  assert.equal(remaining.length, 1, 'the successful dsh-doc load must remain');
  assert.equal(remaining[0].tool_calls[0].function.arguments, JSON.stringify({ name: 'dsh-doc' }), 'remaining skill call should be dsh-doc');
}

// 6) dsh-doc 已成功加载、还没有任何无效调用时，也要提前隐藏 skill，
// 防止模型把文档章节名当技能名再猜一次。
{
  const out = run([
    { role: 'system', content: 'You are a coding agent.' },
    { role: 'user', content: catalog },
    { role: 'user', content: '制作deepseekharness番茄闹钟插件' },
    skillCall('s1', 'dsh-doc'), result('s1', '<skill_content name="dsh-doc">...</skill_content>'),
  ]);
  assert.equal(out.stats.dshDocLoaded, true, 'dsh-doc successful load should be detected');
  assert.equal(out.stats.invalidSkillBlocked, false, 'no invalid call yet');
  assert.equal(out.stats.safeToolMode, true, 'dsh-doc load should switch to safe file tools');
  assert.equal(hasSkillTool(out.payload), false, 'skill tool should be hidden right after dsh-doc');
  assert.deepEqual((out.payload.tools || []).map((t) => t.function.name), ['write'], 'only safe file tools should remain');
  const remaining = (out.payload.messages || []).filter((m) => m.role === 'assistant' &&
    (m.tool_calls || []).some((tc) => tc.function?.name === 'skill'));
  assert.equal(remaining.length, 1, 'the successful dsh-doc load must remain');
  const system = String(out.payload.messages[0].content);
  assert.match(system, /本轮已经成功加载 dsh-doc/, 'system should tell the model to use loaded doc');
  assert.match(system, /不要再调用 skill/, 'system should forbid another skill call');
}

console.log('PASS test-skill-loop: 6 groups');
