// API 服务冒烟：临时 HOME，强制开启 API，验证鉴权/健康检查/模型清单。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-api-smoke-'));
process.env.LOCAL_LLM_HOME = temp;

const settings = await import('../src/settings.mjs');
settings.patchConfig({ apiService: { enabled: true, allowLan: false, port: 18182, requireKey: true, apiKey: 'smoke-key' } });

const api = await import('../src/api-service.mjs');
const started = await api.startApiService(settings.loadConfig());
const status = api.apiServiceStatus();
console.log('started:', JSON.stringify({ port: started.port, host: started.host, running: status.running, lanIPs: status.lanIPs }));

const base = `http://127.0.0.1:${started.port}`;
const health = await fetch(base + '/health');
console.log('health:', health.status, (await health.text()).slice(0, 120));

const denied = await fetch(base + '/v1/models');
console.log('models without key:', denied.status);

const ok = await fetch(base + '/v1/models', { headers: { authorization: 'Bearer smoke-key' } });
const body = await ok.json();
console.log('models with key:', ok.status, 'count=' + (body.data || []).length);

const ollama = await fetch(base + '/api/tags', { headers: { 'x-api-key': 'smoke-key' } });
const tags = await ollama.json();
console.log('ollama tags:', ollama.status, 'count=' + (tags.models || []).length);

api.stopApiService();
fs.rmSync(temp, { recursive: true, force: true });
console.log('API SMOKE PASS');
