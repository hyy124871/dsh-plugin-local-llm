// A3-005/A3-015/A3-020 与 A1-039 的轻量回归。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dedupeToolMessages, injectPinsAndMemory } from '../src/compact.mjs';
import { modelHealth } from '../src/model-health.mjs';

let checks = 0;
function ok(cond, label) {
  checks += 1;
  if (!cond) throw new Error('FAIL: ' + label);
}

const messages = [
  { role: 'system', content: '系统规则' },
  { role: 'user', content: '读文件' },
  { role: 'assistant', content: '', tool_calls: [{ id: 't1', function: { name: 'read' } }] },
  { role: 'tool', tool_call_id: 't1', content: '内容是 A' },
  { role: 'assistant', content: '', tool_calls: [{ id: 't2', function: { name: 'read' } }] },
  { role: 'tool', tool_call_id: 't2', content: '内容是 A' },
];
const dedupe = dedupeToolMessages(messages);
ok(dedupe.deduped === 1, '重复工具结果计数');
ok(dedupe.messages[3].content === '[重复工具结果已省略]', '旧的重复结果被折叠');
ok(dedupe.messages[5].content === '内容是 A', '最后一次保留原文');
ok(dedupe.messages[2].tool_calls[0].id === 't1', 'tool_call 协议仍在');

const injected = injectPinsAndMemory(messages, { pins: [{ text: '不能删用户文件' }], memory: { enabled: true, facts: [{ text: '用户住在南京' }] } });
ok(injected[0].content.includes('[重要] 不能删用户文件'), 'pin 注入 system');
ok(injected[0].content.includes('[记忆] 用户住在南京'), '记忆注入 system');
ok(injected.filter((m) => m.role === 'system').length === 1, '仍然只有一条 system');

const tmp = path.join(os.tmpdir(), 'dsh-health-' + process.pid);
fs.mkdirSync(tmp, { recursive: true });
const file = path.join(tmp, 'tiny.gguf');
const buf = Buffer.alloc(24);
buf.write('GGUF', 0, 'ascii');
buf.writeUInt32LE(3, 4);
buf.writeUInt32LE(2, 8);
fs.writeFileSync(file, buf);
const health = modelHealth({ firstGguf: file, shards: [], contextLength: 4096 });
ok(health.ok === true, '健康检查通过');
ok(health.checks.gguf.status === 'ok', 'GGUF 头通过');
const bad = path.join(tmp, 'bad.gguf');
fs.writeFileSync(bad, 'not gguf');
const badHealth = modelHealth({ firstGguf: bad, shards: [], contextLength: 0 });
ok(badHealth.ok === false && badHealth.checks.gguf.status === 'fail', '坏文件被判定失败');
fs.rmSync(tmp, { recursive: true, force: true });

console.log('COMPACT META PASS (' + checks + ' checks)');
