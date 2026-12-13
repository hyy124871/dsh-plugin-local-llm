// B9-001：旧明文 Key 首次读取迁移为 salt+hash；配置文件与 .bak 都不再留明文。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-api-key-'));
process.env.LOCAL_LLM_HOME = home;
const legacy = 'api-cd5c998b86a7e68cb818f39317bc3c18';
fs.mkdirSync(home, { recursive: true });
fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
  apiService: { apiKey: legacy, keys: [], requireKey: true },
}, null, 2));

const settings = await import('../src/settings.mjs?api-key=' + Date.now());
const api = await import('../src/api-service.mjs?api-key=' + Date.now());
const cfg = settings.loadConfig();
assert.equal(cfg.apiService.apiKey, '');
assert.equal(cfg.apiService.keys.length, 1);
assert.ok(cfg.apiService.keys[0].salt);
assert.equal(cfg.apiService.keys[0].hash, api.hashApiServiceKey(legacy, cfg.apiService.keys[0].salt));
assert.equal(cfg.apiService.keyMask, api.maskApiServiceKey(legacy));
assert.equal(api.authOk({ headers: { authorization: 'Bearer ' + legacy } }, cfg), true);
assert.equal(api.authOk({ headers: { authorization: 'Bearer wrong' } }, cfg), false);
assert.equal(api.authOk({ headers: { 'x-api-key': legacy } }, cfg), true);

const onDisk = fs.readFileSync(settings.CONFIG_FILE, 'utf8');
const onBak = fs.readFileSync(settings.CONFIG_BACKUP_FILE, 'utf8');
assert.equal(onDisk.includes(legacy), false);
assert.equal(onBak.includes(legacy), false);

const raw = api.newApiServiceKey();
const next = settings.loadConfig();
assert.equal(next.apiService.apiKey, '');
assert.equal(next.apiService.keys.length, 2);
assert.equal(next.apiService.keyId, next.apiService.keys[1].id);
assert.equal(next.apiService.keyMask, api.maskApiServiceKey(raw));
assert.equal(api.apiServiceStatus().apiKeyMasked, next.apiService.keyMask);
assert.equal(api.authOk({ headers: { authorization: 'Bearer ' + raw } }, next), true);
// B9-002 才负责吊销旧 Key；当前轮换语义下旧 Key 仍可用。
assert.equal(api.authOk({ headers: { authorization: 'Bearer ' + legacy } }, next), true);
assert.equal(api.authOk({ headers: { authorization: 'Bearer wrong' } }, next), false);
assert.equal(api.apiServiceKey(), '');
const disk2 = fs.readFileSync(settings.CONFIG_FILE, 'utf8');
assert.equal(disk2.includes(raw), false);
assert.equal(disk2.includes(legacy), false);

// 全新安装 + 普通设置保存，也不能凭空生成明文 Key。
const home2 = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-api-key-fresh-'));
process.env.LOCAL_LLM_HOME = home2;
const fresh = await import('../src/settings.mjs?api-key-fresh=' + Date.now());
fresh.loadConfig();
fresh.patchConfig({ source: 'hf' });
const freshDisk = fs.readFileSync(fresh.CONFIG_FILE, 'utf8');
assert.equal(/"apiKey"\s*:\s*"api-/.test(freshDisk), false);
assert.equal(JSON.parse(freshDisk).apiService.keys.length, 0);
console.log('API KEY HASH PASS');
fs.rmSync(home, { recursive: true, force: true });
fs.rmSync(home2, { recursive: true, force: true });
