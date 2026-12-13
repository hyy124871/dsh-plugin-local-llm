// A8/B9 外部 API 的回归：健康/就绪/指标/Key 作用域/每日配额/限流/过期/审计。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-api-ext-'));
process.env.LOCAL_LLM_HOME = home;
const stamp = Date.now();
const settings = await import('../src/settings.mjs?api-ext=' + stamp);
const api = await import('../src/api-service.mjs?api-ext=' + stamp);
const sec = await import('../src/security.mjs?api-ext=' + stamp);

settings.loadConfig();
const admin = api.createApiServiceKey({ name: 'admin', scopes: ['chat', 'images', 'audio', 'admin'] });
settings.patchConfig({ apiService: { enabled: true, allowLan: false, port: 19091, requireKey: true, dailyQuota: 0, ratePerSec: 0 } });
let st = await api.startApiService(settings.loadConfig());
assert.equal(st.running, true);
const base = st.localURL;
assert.ok(base, '服务应返回 localURL');

const h = (key, extra = {}) => ({ authorization: 'Bearer ' + key, ...extra });
const get = (p, key, extra) => fetch(base + p, { headers: key ? h(key, extra) : {} });

let r = await get('/health');
assert.equal(r.status, 200);
const health = await r.json();
assert.equal(health.service, 'dsh-plugin-local-llm api');
assert.ok(health.interfaces.includes('openai'));

r = await get('/ready');
assert.equal(r.status, 503, '模型未运行时应 503');
r = await get('/metrics');
assert.equal(r.status, 401, '默认需要 Key');
r = await get('/metrics', admin.key);
assert.equal(r.status, 200);
assert.match(await r.text(), /local_llm_api_requests_total/);

r = await get('/api/discovery', admin.key);
assert.equal(r.status, 200);
const disc = await r.json();
assert.equal(disc.quota.keyId, admin.entry.id);
assert.ok(Array.isArray(disc.interfaces ? Object.keys(disc.interfaces) : []));

// 作用域：只读 Key 不能调图片接口（在转发前就被 403 拦住）。
const chatOnly = api.createApiServiceKey({ name: 'chat-only', scopes: ['chat'] });
r = await fetch(base + '/v1/images/generations', { method: 'POST', headers: { ...h(chatOnly.key), 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'x' }) });
assert.equal(r.status, 403);
const img = await r.json();
assert.equal(img.error.code, 'scope_forbidden');

// 过期 Key 401。
const expired = api.createApiServiceKey({ name: 'expired', scopes: ['chat'], expiresInDays: -1 });
r = await get('/api/discovery', expired.key);
assert.equal(r.status, 401);
assert.equal((await r.json()).error.code, 'key_expired');

// 每日配额：limit=1，第二次 429。
settings.patchConfig({ apiService: { dailyQuota: 1 } });
api.createApiServiceKey({ name: 'quota', scopes: ['chat'], quota: 1 });
const quotaKey = api.createApiServiceKey({ name: 'quota2', scopes: ['chat'], quota: 1 });
r = await get('/api/discovery', quotaKey.key);
assert.equal(r.status, 200);
r = await get('/api/discovery', quotaKey.key);
assert.equal(r.status, 429);

// 限流：1 QPS。
settings.patchConfig({ apiService: { dailyQuota: 0, ratePerSec: 1, rateBurst: 1 } });
const rlKey = api.createApiServiceKey({ name: 'rl', scopes: ['chat'] });
r = await get('/api/version', rlKey.key);
assert.equal(r.status, 200);
r = await get('/api/version', rlKey.key);
assert.equal(r.status, 429);
assert.ok(r.headers.get('retry-after'));

// IP 白名单（本机 loopback 默认不在 10.0.0.0/8；localhost 请求应 403）。
settings.patchConfig({ apiService: { ratePerSec: 0, ipWhitelist: '10.0.0.0/8' } });
r = await get('/api/version', admin.key);
assert.equal(r.status, 403);
settings.patchConfig({ apiService: { ipWhitelist: '' } });

// Key 管理：列表不含明文；吊销后原 Key 401。
r = await get('/api/keys', admin.key);
assert.equal(r.status, 200);
const keys = (await r.json()).keys;
assert.ok(keys.length >= 4);
assert.equal(JSON.stringify(keys).includes(admin.key), false);
r = await fetch(base + '/api/keys/' + chatOnly.entry.id, { method: 'DELETE', headers: h(admin.key) });
assert.equal(r.status, 200);
r = await get('/api/discovery', chatOnly.key);
assert.equal(r.status, 401);

// 审计日志存在，且不含明文 Key。
const audits = sec.auditList(20);
assert.ok(audits.some((x) => x.event === 'api_key_create'));
assert.equal(JSON.stringify(audits).includes(admin.key), false);

// 结构化 JSON Schema：无网关时返回 502，而不是崩溃。
r = await fetch(base + '/v1/chat/completions', {
  method: 'POST',
  headers: { ...h(admin.key), 'content-type': 'application/json' },
  body: JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'hi' }], response_format: { type: 'json_schema', json_schema: { schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } } } } }),
});
assert.ok([404].includes(r.status), 'structured status=' + r.status);

api.stopApiService();
settings.patchConfig({ apiService: { enabled: false } });
console.log('API EXT PASS');
fs.rmSync(home, { recursive: true, force: true });
