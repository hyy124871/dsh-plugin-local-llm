// 局域网 API 服务：把本机 llama.cpp 暴露成 OpenAI / Ollama 兼容接口。
// 与内部网关分离：内部网关只监听 127.0.0.1 给 Harness 用；这里可监听 0.0.0.0，
// 并强制外部 API Key，避免把本机模型裸奔到局域网。

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import { loadConfig, patchConfig, readCatalogCache, DATA_DIR, writeJsonAtomicSync } from './settings.mjs';
import { allFamilies } from './catalog.mjs';
import { scanModels } from './download.mjs';
import { gatewayStatus } from './gateway.mjs';
import { serverStatus } from './runtime.mjs';
import { generateMedia, mediaOutputPath } from './media-engine.mjs';

let apiServer = null;
let apiError = '';
let requestCount = 0;
let activeRequests = 0;
let lastRequestAt = '';
const USAGE_FILE = path.join(DATA_DIR, 'api-usage.json');
let usageCache = null;

function dayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function readUsage() {
  if (usageCache) return usageCache;
  try { usageCache = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8')); } catch { usageCache = {}; }
  if (!usageCache || typeof usageCache !== 'object') usageCache = {};
  // P2-20：只保留最近 30 天，旧日期不再无限累积。
  const days = Object.keys(usageCache).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort();
  if (days.length > 30) {
    for (const day of days.slice(0, days.length - 30)) delete usageCache[day];
    try { writeJsonAtomicSync(USAGE_FILE, usageCache); } catch { /* ignore */ }
  }
  return usageCache;
}

function usageFor(key) {
  const day = dayKey();
  const u = readUsage();
  if (!u[day]) u[day] = { total: 0, keys: {} };
  const fp = crypto.createHash('sha1').update(String(key || '')).digest('hex').slice(0, 10);
  return { day, u, fp, row: u[day] };
}

function noteUsage(key) {
  const { u, fp, row } = usageFor(key);
  row.total += 1;
  row.keys[fp] = (row.keys[fp] || 0) + 1;
  try { writeJsonAtomicSync(USAGE_FILE, u); } catch { /* ignore */ }
}

function noteRejected() {
  const day = dayKey();
  const u = readUsage();
  if (!u[day]) u[day] = { total: 0, keys: {}, rejected: 0 };
  u[day].rejected = (Number(u[day].rejected) || 0) + 1;
  try { writeJsonAtomicSync(USAGE_FILE, u); } catch { /* ignore */ }
}

export function usageBoard() {
  const u = readUsage();
  const days = Object.keys(u).sort().slice(-7).map((day) => {
    const row = u[day] || {};
    const keys = Object.entries(row.keys || {}).map(([fp, count]) => ({ key: fp, count: Number(count) || 0 }))
      .sort((a, b) => b.count - a.count).slice(0, 8);
    return { day, total: Number(row.total) || 0, rejected: Number(row.rejected) || 0, keys };
  });
  const today = days[days.length - 1] || { day: dayKey(), total: 0, rejected: 0, keys: [] };
  return { today, days, requestCount, activeRequests, lastRequestAt, note: '只记录请求次数与 key 哈希；不存正文、不存 IP。' };
}

function quotaView(cfg) {
  const { day, row } = usageFor(cfg.apiService?.apiKey || apiKeyOf(cfg));
  const limit = Math.max(0, Number(cfg.apiService?.dailyQuota) || 0);
  return { day, used: row.total, limit, remaining: limit ? Math.max(0, limit - row.total) : null };
}

function apiKeyOf(cfg) {
  return String(cfg.apiService?.apiKey || '');
}

function htmlPage() {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta name="theme-color" content="#0d1722"/>
<link rel="manifest" href="/manifest.webmanifest"/>
<title>本地模型 · 局域网共享</title>
<style>
:root{color-scheme:dark;--bg:#0d1722;--card:#141f2c;--fg:#eaf4ff;--muted:#8fa4b8;--brand:#4d6bfe;--ok:#22a06b}
*{box-sizing:border-box}body{margin:0;font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;background:radial-gradient(1000px 500px at 80% -10%,#1b2f4a,var(--bg));color:var(--fg);min-height:100vh}
.header{padding:28px 20px 18px;display:flex;justify-content:space-between;align-items:flex-end;gap:12px}
.brand{font-size:26px;font-weight:750;letter-spacing:-0.5px}.sub{color:var(--muted);font-size:13px;margin-top:4px}
.wrap{max-width:760px;margin:0 auto;padding:0 20px 40px}
.card{background:var(--card);border:1px solid #233244;border-radius:14px;padding:16px;margin-bottom:12px}
.row{display:flex;justify-content:space-between;gap:12px;align-items:center}
.btn{background:var(--brand);color:#fff;border:0;border-radius:10px;padding:10px 14px;font-weight:650;cursor:pointer}
.input{width:100%;padding:10px 12px;border-radius:10px;border:1px solid #2c3f55;background:#0f1925;color:var(--fg)}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:var(--muted);word-break:break-all}
.pill{display:inline-block;padding:3px 9px;border-radius:999px;background:rgba(77,107,254,.14);color:#8fb6ff;font-size:12px}
.bar{height:8px;border-radius:99px;background:#223247;overflow:hidden}.bar>i{display:block;height:100%;background:var(--brand)}
</style></head><body>
<div class="header"><div><div class="brand">本地模型 · 局域网共享</div><div class="sub">OpenAI / Ollama 兼容 · 这台设备的私有大模型</div></div><span class="pill" id="state">未连接</span></div>
<div class="wrap">
<div class="card"><div class="row"><b>API Key</div><div style="width:52%"><input class="input" id="key" type="password" placeholder="粘贴 API 服务里的 key"/></div></div>
<div style="margin-top:10px;display:flex;gap:10px"><button class="btn" id="connect">连接</button><button class="btn" style="background:#25364a" id="install">安装到桌面</button></div><div class="mono" id="msg" style="margin-top:8px"></div></div>
<div class="card"><div class="row"><b>今日额度</b><span class="mono" id="quota">-</span></div><div class="bar" style="margin-top:10px"><i id="qbar" style="width:0%"></i></div></div>
<div class="card"><b>可用模型</b><div id="models" class="mono" style="margin-top:8px">连接后显示</div></div>
<div class="card mono">OpenAI: <span id="base">-</span>/v1<br/>Ollama: <span id="ollama">-</span></div>
</div>
<script>
const $=id=>document.getElementById(id);let base=location.origin;let deferred=null;
$('key').value=localStorage.getItem('dsl_api_key')||'';
async function connect(){const key=$('key').value.trim();if(!key){$('msg').textContent='先填 API Key';return}
localStorage.setItem('dsl_api_key',key);const r=await fetch('/api/discovery',{headers:{authorization:'Bearer '+key}});
if(!r.ok){$('msg').textContent='Key 无效或服务未开启';$('state').textContent='未连接';return}
const j=await r.json();$('state').textContent='已连接';$('msg').textContent='服务正常 · '+j.models.length+' 个模型';
$('quota').textContent=j.quota.limit?j.quota.used+' / '+j.quota.limit:'今日已用 '+j.quota.used+' 次（不限）';
$('qbar').style.width=(j.quota.limit?Math.min(100,j.quota.used/j.quota.limit*100):0)+'%';
$('models').innerHTML=j.models.map(m=>'• '+m.id+' — '+m.display_name+' · '+m.details.context_length+' ctx').join('<br/>')||'无';
$('base').textContent=base;$('ollama').textContent=base;}
$('connect').onclick=connect;
$('install').onclick=async()=>{if(deferred){deferred.prompt();return}alert('浏览器菜单里选“添加到主屏幕”')};
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();deferred=e});
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
if(localStorage.getItem('dsl_api_key'))connect();
</script></body></html>`;
}

const MANIFEST = JSON.stringify({
  name: '本地模型 · 局域网共享', short_name: '本地模型', start_url: '/', display: 'standalone',
  background_color: '#0d1722', theme_color: '#0d1722', icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }],
});
const SW = `const C='dsl-api-v1';self.addEventListener('install',e=>e.waitUntil(caches.open(C).then(c=>c.addAll(['/','/manifest.webmanifest','/icon.svg']))));self.addEventListener('fetch',e=>{if(e.request.method!=='GET')return;e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request)))});`;
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><rect width="192" height="192" rx="36" fill="#0d1722"/><rect x="36" y="36" width="120" height="120" rx="26" fill="none" stroke="#4d6bfe" stroke-width="10"/><rect x="66" y="66" width="60" height="60" rx="14" fill="#4d6bfe" opacity=".55"/></svg>`;

function modelList(cfg) {
  const families = allFamilies(cfg.customModels, readCatalogCache().families);
  return scanModels(cfg, families).map((m) => {
    const shortId = String(m.modelId || '').replace(/^local-/, '');
    const pretty = `${m.familyName} ${m.label}`.trim();
    return {
      id: shortId,
      canonical_id: m.modelId,
      object: 'model',
      created: Math.floor(Date.now() / 1000),
      owned_by: 'local-llm',
      name: shortId,
      short_id: shortId,
      display_name: pretty,
      size: m.bytes,
      details: {
        family: m.familyName,
        quantization: m.label,
        parameter_size: m.label,
        format: 'gguf',
        context_length: m.contextLength || 0,
      },
    };
  });
}

function normalizeModelName(value) {
  return String(value || '').trim().toLowerCase().replace(/[·•]/g, ' ').replace(/\s+/g, ' ');
}

function modelAliases(m) {
  const short = String(m.id || '').replace(/^local-/, '');
  const family = m.details?.family || '';
  const quant = m.details?.quantization || '';
  return [...new Set([m.id, m.canonical_id, m.short_id, short, m.name, m.display_name, `${family} ${quant}`.trim()].filter(Boolean))];
}

/** 兼容 canonical id、去掉 local- 的短名、显示名和“家族 + 量化”组合。 */
function resolveApiModel(models, wanted) {
  const raw = String(wanted || '').trim();
  if (!raw) return null;
  const exact = models.find((m) => m.id === raw || m.canonical_id === raw || m.short_id === raw || m.name === raw || m.display_name === raw);
  if (exact) return exact;
  const lower = normalizeModelName(raw);
  return models.find((m) => modelAliases(m).some((a) => normalizeModelName(a) === lower)) || null;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  if (x.length !== y.length || !x.length) return false;
  try { return crypto.timingSafeEqual(x, y); } catch { return false; }
}

function suppliedKey(req) {
  const auth = String(req.headers.authorization || '');
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return String(req.headers['x-api-key'] || req.headers['api-key'] || '').trim();
}

function lanIPs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item && item.family === 'IPv4' && !item.internal) out.push(item.address);
    }
  }
  return [...new Set(out)].filter((ip) => /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(ip));
}

function corsHeaders(cfg) {
  return {
    'access-control-allow-origin': cfg.apiService?.cors || '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'authorization,content-type,x-api-key,api-key',
    'access-control-max-age': '86400',
    'cache-control': 'no-store',
  };
}

function json(res, code, obj, cfg) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    ...corsHeaders(cfg || loadConfig()),
  });
  res.end(body);
}

function readBody(req, limit = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (e) {
        reject(new Error('bad json: ' + e.message));
      }
    });
    req.on('error', reject);
  });
}

function gatewayPort() {
  const st = gatewayStatus();
  return st.running ? st.port : Number(loadConfig().gateway?.actualPort) || 0;
}

function openAiBase() {
  return 'http://127.0.0.1:' + gatewayPort();
}

function authOk(req, cfg) {
  if (cfg.apiService?.requireKey === false) return true;
  return safeEqual(suppliedKey(req), cfg.apiService?.apiKey);
}

/** 把请求原样转给内部网关，保留 SSE 流与状态码。 */
async function proxy(req, res, cfg) {
  const port = gatewayPort();
  if (!port) return json(res, 503, { error: { message: '内部网关未启动，请先在插件里重启网关', type: 'gateway_down' } }, cfg);
  const headers = { ...req.headers, host: '127.0.0.1:' + port };
  delete headers['x-api-key'];
  delete headers['api-key'];
  delete headers.authorization;
  const upstream = http.request({
    host: '127.0.0.1',
    port,
    path: req.url,
    method: req.method,
    headers,
  }, (up) => {
    res.writeHead(up.statusCode || 502, { ...up.headers, ...corsHeaders(cfg) });
    up.pipe(res);
  });
  upstream.on('error', (e) => {
    if (!res.headersSent) json(res, 502, { error: { message: '转发失败：' + e.message, type: 'gateway_error' } }, cfg);
    else res.end();
  });
  req.pipe(upstream);
}

async function proxyChat(req, res, cfg) {
  let body;
  try {
    body = await readBody(req, 32 * 1024 * 1024);
  } catch (e) {
    return json(res, 400, { error: { message: e.message, type: 'invalid_request_body' } }, cfg);
  }
  // Harness 自定义模型可能把显示名（带 ·）直接当 model 发过来；先换成 canonical id，
  // 否则内部网关只认 local-* 和短名，会返回 404。
  const hit = resolveApiModel(modelList(cfg), body.model);
  if (hit) body.model = hit.canonical_id;
  return forwardJson(req, res, cfg, body);
}

async function forwardJson(req, res, cfg, body) {
  const port = gatewayPort();
  if (!port) return json(res, 503, { error: { message: '内部网关未启动，请先在插件里重启网关', type: 'gateway_down' } }, cfg);
  const text = JSON.stringify(body);
  const upstream = http.request({
    host: '127.0.0.1',
    port,
    path: req.url,
    method: req.method,
    headers: {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(text),
      accept: req.headers.accept || 'application/json',
    },
  }, (up) => {
    res.writeHead(up.statusCode || 502, { ...up.headers, ...corsHeaders(cfg) });
    up.pipe(res);
  });
  upstream.on('error', (e) => {
    if (!res.headersSent) json(res, 502, { error: { message: '转发失败：' + e.message, type: 'gateway_error' } }, cfg);
    else res.end();
  });
  upstream.end(text);
}

async function fetchOpenAI(cfg, pathname, body) {
  const port = gatewayPort();
  if (!port) throw new Error('内部网关未启动，请先在插件里重启网关');
  const r = await fetch(openAiBase() + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error('本地模型返回 HTTP ' + r.status + '：' + text.slice(0, 300));
  return JSON.parse(text);
}

async function ollamaChat(req, res, cfg) {
  const body = await readBody(req);
  const models = modelList(cfg);
  const hit = resolveApiModel(models, body.model) || (!body.model ? models[0] : null);
  if (!hit) return json(res, 404, { error: 'model not found' }, cfg);
  const model = hit.canonical_id;
  const payload = {
    model,
    messages: Array.isArray(body.messages) ? body.messages : [{ role: 'user', content: body.prompt || '' }],
    stream: false,
    temperature: body.options?.temperature,
    max_tokens: body.options?.num_predict,
  };
  if (body.stream) {
    const port = gatewayPort();
    if (!port) return json(res, 503, { error: '内部网关未启动' }, cfg);
    const up = await fetch(openAiBase() + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ ...payload, stream: true }),
    });
    if (!up.ok || !up.body) {
      const text = await up.text().catch(() => '');
      return json(res, up.status || 502, { error: text.slice(0, 300) }, cfg);
    }
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      ...corsHeaders(cfg),
    });
    const reader = up.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith('data:')) continue;
        const data = t.slice(5).trim();
        if (data === '[DONE]') continue;
        try {
          const j = JSON.parse(data);
          const delta = j.choices?.[0]?.delta?.content || '';
          if (delta) {
            res.write(JSON.stringify({
              model,
              created_at: new Date().toISOString(),
              message: { role: 'assistant', content: delta },
              done: false,
            }) + '\n');
          }
        } catch { /* ignore malformed SSE */ }
      }
    }
    res.write(JSON.stringify({
      model,
      created_at: new Date().toISOString(),
      message: { role: 'assistant', content: '' },
      done: true,
      done_reason: 'stop',
      eval_count: 0,
    }) + '\n');
    return res.end();
  }
  const result = await fetchOpenAI(cfg, '/v1/chat/completions', payload);
  const text = result.choices?.[0]?.message?.content || '';
  return json(res, 200, {
    model,
    created_at: new Date().toISOString(),
    message: { role: 'assistant', content: text },
    done: true,
    done_reason: result.choices?.[0]?.finish_reason || 'stop',
    prompt_eval_count: result.usage?.prompt_tokens || 0,
    eval_count: result.usage?.completion_tokens || 0,
  }, cfg);
}

async function ollamaGenerate(req, res, cfg) {
  const body = await readBody(req);
  const prompt = String(body.prompt || body.raw || '').trim();
  if (!prompt) return json(res, 400, { error: 'prompt 不能为空' }, cfg);
  const models = modelList(cfg);
  const hit = resolveApiModel(models, body.model) || (!body.model ? models[0] : null);
  if (!hit) return json(res, 404, { error: 'model not found' }, cfg);
  const model = hit.canonical_id;
  const result = await fetchOpenAI(cfg, '/v1/chat/completions', {
    model,
    messages: [{ role: 'user', content: prompt }],
    stream: false,
    temperature: body.options?.temperature,
    max_tokens: body.options?.num_predict,
  });
  return json(res, 200, {
    model,
    created_at: new Date().toISOString(),
    response: result.choices?.[0]?.message?.content || '',
    done: true,
    done_reason: 'stop',
    prompt_eval_count: result.usage?.prompt_tokens || 0,
    eval_count: result.usage?.completion_tokens || 0,
  }, cfg);
}

async function handle(req, res) {
  const cfg = loadConfig();
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(cfg));
    return res.end();
  }
  if (req.method === 'GET' && pathname === '/manifest.webmanifest') {
    res.writeHead(200, { 'content-type': 'application/manifest+json; charset=utf-8', ...corsHeaders(cfg) });
    return res.end(MANIFEST);
  }
  if (req.method === 'GET' && pathname === '/sw.js') {
    res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', ...corsHeaders(cfg) });
    return res.end(SW);
  }
  if (req.method === 'GET' && pathname === '/icon.svg') {
    res.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8', ...corsHeaders(cfg) });
    return res.end(ICON);
  }
  if (req.method === 'GET' && pathname === '/') {
    const wantsJson = String(req.headers.accept || '').includes('application/json') || url.searchParams.get('format') === 'json';
    if (!wantsJson) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...corsHeaders(cfg) });
      return res.end(htmlPage());
    }
    return json(res, 200, {
      status: 'ok',
      service: 'dsh-plugin-local-llm api',
      models: modelList(cfg).length,
      interfaces: ['openai', 'ollama'],
      requests: requestCount,
      page: '/',
    }, cfg);
  }
  if (req.method === 'GET' && (pathname === '/health')) {
    return json(res, 200, {
      status: 'ok',
      service: 'dsh-plugin-local-llm api',
      models: modelList(cfg).length,
      interfaces: ['openai', 'ollama'],
      requests: requestCount,
    }, cfg);
  }
  if (!authOk(req, cfg)) {
    return json(res, 401, { error: { message: 'API Key 无效。请在插件的「API 服务」里复制 key。', type: 'invalid_api_key' } }, cfg);
  }
  if (pathname === '/api/discovery') {
    return json(res, 200, {
      ok: true,
      service: 'dsh-plugin-local-llm',
      version: '1.0.5',
      base: 'http://' + (req.headers.host || '127.0.0.1'),
      models: modelList(cfg).map(({ id, display_name, object, details }) => ({ id, display_name, object, details })),
      quota: quotaView(cfg),
      interfaces: { openai: '/v1', ollama: '/api' },
    }, cfg);
  }
  const quota = quotaView(cfg);
  if (quota.limit && quota.used >= quota.limit) {
    noteRejected();
    return json(res, 429, { error: { message: '今日 API 配额已用完（' + quota.limit + ' 次）', type: 'quota_exceeded' } }, cfg);
  }

  requestCount += 1;
  activeRequests += 1;
  lastRequestAt = new Date().toISOString();
  noteUsage(cfg.apiService?.apiKey || apiKeyOf(cfg));
  try {
    if (pathname === '/api/version') {
      return json(res, 200, { version: '1.0.5', service: 'dsh-plugin-local-llm' }, cfg);
    }
    if (pathname === '/api/tags') {
      return json(res, 200, { models: modelList(cfg) }, cfg);
    }
    if (pathname === '/api/ps') {
      const st = serverStatus();
      if (st.status !== 'running') return json(res, 200, { models: [] }, cfg);
      return json(res, 200, {
        models: [{
          name: st.modelName || 'local',
          model: st.modelName || 'local',
          size: 0,
          digest: '',
          details: { format: 'gguf', family: 'local-llm' },
          expires_at: null,
          size_vram: 0,
        }],
      }, cfg);
    }
    if (pathname === '/api/show') {
      const body = await readBody(req);
      const m = resolveApiModel(modelList(cfg), body.model);
      if (!m) return json(res, 404, { error: 'model not found' }, cfg);
      return json(res, 200, {
        modelfile: '# local gguf',
        parameters: 'format gguf',
        template: '',
        details: m.details,
        model_info: { 'local-llm.size': m.size, 'local-llm.context_length': m.details.context_length },
      }, cfg);
    }
    if (req.method === 'POST' && pathname === '/api/chat') return await ollamaChat(req, res, cfg);
    if (req.method === 'POST' && pathname === '/api/generate') return await ollamaGenerate(req, res, cfg);
    if (req.method === 'POST' && pathname === '/api/embeddings') {
      return json(res, 501, { error: '本地 llama.cpp 当前没有加载 embedding 模型' }, cfg);
    }
    if (req.method === 'GET' && pathname === '/v1/models') {
      return json(res, 200, { object: 'list', data: modelList(cfg).map(({ id, canonical_id, object, created, owned_by, name, short_id, display_name }) => ({ id, canonical_id, object, created, owned_by, name, short_id, display_name })) }, cfg);
    }
    if (req.method === 'GET' && pathname.startsWith('/v1/models/')) {
      const id = decodeURIComponent(pathname.slice('/v1/models/'.length));
      const m = resolveApiModel(modelList(cfg), id);
      if (!m) return json(res, 404, { error: { message: 'model not found', type: 'invalid_request_error' } }, cfg);
      return json(res, 200, m, cfg);
    }
    if (req.method === 'POST' && pathname === '/v1/images/generations') {
      try {
        const body = await readBody(req, 2 * 1024 * 1024);
        const prompt = String(body.prompt || '').trim();
        if (!prompt) return json(res, 400, { error: { message: 'prompt is required', type: 'invalid_request_error' } }, cfg);
        const size = String(body.size || '512x512').toLowerCase().split('x');
        const out = await generateMedia(cfg, {
          mode: 'image', prompt,
          width: Number(size[0]) || 512, height: Number(size[1]) || 512,
          steps: Number(body.steps) || 4,
        });
        const file = mediaOutputPath(out.name);
        if (!file) throw new Error('生成文件不存在');
        const b64 = fs.readFileSync(file).toString('base64');
        return json(res, 200, {
          created: Math.floor(Date.now() / 1000),
          data: [{ b64_json: b64, revised_prompt: prompt }],
          model: 'sd-turbo-local',
        }, cfg);
      } catch (e) {
        return json(res, 500, { error: { message: e.message, type: 'local_media_error' } }, cfg);
      }
    }
    if (req.method === 'POST' && pathname === '/v1/videos/generations') {
      return json(res, 503, { error: { message: '本地视频生成请在 Harness 对话框选择「本地视频」模型使用；对外 API 暂只开放图片生成。', type: 'media_backend_required' } }, cfg);
    }
    if (req.method === 'POST' && (pathname === '/v1/chat/completions' || pathname === '/chat/completions' || pathname === '/v1/completions')) {
      return await proxyChat(req, res, cfg);
    }
    return json(res, 404, { error: { message: 'not found', type: 'invalid_request_url' } }, cfg);
  } finally {
    activeRequests = Math.max(0, activeRequests - 1);
  }
}

function listen(port, host) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      handle(req, res).catch((e) => {
        try {
          if (!res.headersSent) json(res, 500, { error: { message: e.message, type: 'api_error' } });
          else res.end();
        } catch { /* ignore */ }
      });
    });
    srv.once('error', reject);
    srv.listen(port, host, () => resolve(srv));
  });
}

export async function startApiService(cfg = loadConfig()) {
  stopApiService();
  apiError = '';
  if (!cfg.apiService?.enabled) return apiServiceStatus();
  const preferred = Number(cfg.apiService.port) || 18082;
  const host = cfg.apiService.allowLan ? '0.0.0.0' : '127.0.0.1';
  let lastErr = null;
  for (let i = 0; i < 12; i++) {
    try {
      apiServer = await listen(preferred + i, host);
      patchConfig({ apiService: { actualPort: preferred + i, lastError: '' } });
      return apiServiceStatus();
    } catch (e) {
      lastErr = e;
      if (e.code === 'EADDRINUSE') continue;
      break;
    }
  }
  apiError = lastErr ? lastErr.message : 'no free port';
  patchConfig({ apiService: { lastError: apiError } });
  return apiServiceStatus();
}

export function stopApiService() {
  if (apiServer) {
    try { apiServer.close(); } catch { /* ignore */ }
    apiServer = null;
  }
  return apiServiceStatus();
}

export async function restartApiService(cfg = loadConfig()) {
  stopApiService();
  return startApiService(cfg);
}

export function apiServiceStatus() {
  const cfg = loadConfig();
  const actual = apiServer && apiServer.listening ? apiServer.address()?.port : null;
  const lan = cfg.apiService?.allowLan !== false;
  const ips = lanIPs();
  const publicHost = lan ? (ips[0] || '127.0.0.1') : '127.0.0.1';
  return {
    running: Boolean(apiServer && apiServer.listening),
    enabled: Boolean(cfg.apiService?.enabled),
    port: actual || null,
    configuredPort: Number(cfg.apiService?.port) || 18082,
    host: lan ? '0.0.0.0' : '127.0.0.1',
    allowLan: lan,
    baseURL: actual ? `http://${publicHost}:${actual}` : '',
    localURL: actual ? `http://127.0.0.1:${actual}` : '',
    apiKeyMasked: cfg.apiService?.apiKey ? String(cfg.apiService.apiKey).slice(0, 3) + '••••' + String(cfg.apiService.apiKey).slice(-4) : '',
    lanIPs: ips,
    requireKey: cfg.apiService?.requireKey !== false,
    requests: requestCount,
    activeRequests,
    lastRequestAt,
    quota: quotaView(cfg),
    pageURL: actual ? `http://${publicHost}:${actual}/` : '',
    manifestURL: actual ? `http://${publicHost}:${actual}/manifest.webmanifest` : '',
    error: apiError || cfg.apiService?.lastError || '',
  };
}

export function apiServiceKey() {
  return loadConfig().apiService?.apiKey || '';
}

export function newApiServiceKey() {
  const key = 'api-' + crypto.randomBytes(16).toString('hex');
  patchConfig({ apiService: { apiKey: key } });
  return key;
}


