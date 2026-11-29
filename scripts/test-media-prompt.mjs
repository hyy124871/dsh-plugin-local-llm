import assert from 'node:assert/strict';
import { promptFromMessages } from '../src/gateway.mjs';

const user = {
  role: 'user',
  source: { kind: 'user' },
  content: [{ type: 'text', text: '图片生成：Generate an image of a cat lying on the ground.' }],
};
const runtime = {
  role: 'user',
  source: { kind: 'runtime-context' },
  content: [{ type: 'text', text: '<system-reminder> Current working directory: E:\\测试' }],
};
const time = {
  role: 'user',
  source: { kind: 'time-context' },
  content: [{ type: 'text', text: 'Time sampled while preparing turn 3, step 1: 2026-11-27T21:13:00+08:00[Asia/Shanghai]\nBrowser time zone for this request: Asia/Shanghai.' }],
};

assert.equal(promptFromMessages([user, runtime, time]), 'Generate an image of a cat lying on the ground.');
assert.equal(promptFromMessages([user, { ...time, source: undefined }]), 'Generate an image of a cat lying on the ground.');
assert.equal(promptFromMessages([user, runtime, { role: 'user', content: [{ type: 'text', text: 'Time sampled while preparing turn 4, step 1: 2026-11-27T21:47:55+08:00[Asia/Shanghai]' }] }]), 'Generate an image of a cat lying on the ground.');
assert.equal(promptFromMessages([runtime]), '');
// Harness 附带图片时会把附件说明塞进用户文本；它不能变成画面提示词。
const attachment = {
  role: 'user',
  content: [{
    type: 'text',
    text: 'Image "验证-SD-Turbo-256.png" (sha256:324fdd07ba5b234d68595b112382da8b395375a64128956065fe3706dde9b357); request preview 256x256px. Normalized copy (read-only; may be resized or re-encoded): "C:\\\\x\\\\a.jpg" (256x256px, image/jpeg). Source dimensions, format, and byte size may differ. Copy to a writable path ending in .jpg before editing. 把这张猫的照片变成水彩画，保留猫的姿势',
  }],
};
assert.equal(promptFromMessages([attachment]), '把这张猫的照片变成水彩画，保留猫的姿势');
console.log('MEDIA PROMPT PASS');
