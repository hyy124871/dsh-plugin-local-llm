#!/usr/bin/env node
/**
 * 编写信息回归：从 SSE 增量 tool_call 参数里提取 write 的路径、字符数和预览。
 */
import assert from 'node:assert/strict';
import {
  resetWriteStatus, feedWriteToolCall, finishWriteStatus, failWriteStatus, writeStatusSnapshot,
  writeArgPath, writeArgPreview, writeArgContentChars,
} from '../src/write-monitor.mjs';

// 1) 增量参数：第一段有 name/path/content 开头，第二段只有 arguments delta。
resetWriteStatus({ requestId: 'r1', model: 'local-0.8b', maxTokens: 6144 });
feedWriteToolCall({ index: 0, function: { name: 'write', arguments: '{"file_path":"src/番茄闹钟.mjs","content":"const a = 1;\\n' } });
let s = writeStatusSnapshot();
assert.equal(s.active, true, 'write stream should become active');
assert.equal(s.filePath, 'src/番茄闹钟.mjs', 'file path should be extracted');
assert.ok(s.contentChars >= 12, 'content chars should accumulate | got=' + s.contentChars);
assert.ok(s.preview.includes('const a = 1;'), 'preview should expose the beginning of content');

feedWriteToolCall({ index: 0, function: { arguments: 'const b = 2;\\n"}' } });
s = writeStatusSnapshot();
assert.ok(s.contentChars >= 26, 'second delta should add chars | got=' + s.contentChars);
assert.ok(s.preview.includes('const b = 2;'), 'preview should include the second line');

// 2) 其他工具 index 不能污染 write 状态。
feedWriteToolCall({ index: 1, function: { name: 'glob', arguments: '{"pattern":"**/*.mjs"}' } });
s = writeStatusSnapshot();
assert.equal(s.filePath, 'src/番茄闹钟.mjs', 'other tool calls must not change write path');

// 3) 结束态 + 超时态。
finishWriteStatus();
s = writeStatusSnapshot();
assert.equal(s.active, false, 'finish should deactivate');
assert.equal(s.status, 'done', 'finish status should be done');
resetWriteStatus({ requestId: 'r2' });
feedWriteToolCall({ index: 0, function: { name: 'write', arguments: '{"file_path":"a.txt","content":"x' } });
failWriteStatus('timeout');
s = writeStatusSnapshot();
assert.equal(s.active, false, 'timeout should deactivate');
assert.equal(s.status, 'timeout', 'timeout status should be visible');

// 4) 纯函数边界：未闭合 content 不报错，预览最长 600。
assert.equal(writeArgPath('{"path":"a\\\\b.txt"}'), 'a\\b.txt');
assert.ok(writeArgPreview('{"content":"' + 'x'.repeat(1000)).length <= 600, 'preview should be bounded');
assert.ok(writeArgContentChars('{"content":"abc\\ndef"}') >= 7, 'escaped newline counts as one char');

console.log('test-write-monitor: PASS (4 groups)');
