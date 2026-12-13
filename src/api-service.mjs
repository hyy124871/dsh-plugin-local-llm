// 局域网 API 服务：把本机 llama.cpp 暴露成 OpenAI / Ollama 兼容接口。
// 与内部网关分离：内部网关只监听 127.0.0.1 给 Harness 用；这里可监听 0.0.0.0，
// 并强制外部 API Key，避免把本机模型裸奔到局域网。

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadConfig, patchConfig, readCatalogCache, DATA_DIR, writeJsonAtomicSync } from './settings.mjs';
import { allFamilies } from './catalog.mjs';
import { scanModels } from './download.mjs';
import { gatewayStatus } from './gateway.mjs';
import { serverStatus } from './runtime.mjs';
import { generateMedia, mediaOutputPath } from './media-engine.mjs';
import { tts, transcribe } from './audio.mjs';
import {
  audit, auditList, ipAllowed, rateCheck, redactText, sniffFile, safeUploadName, publicError, verifyHmac,
} from './security.mjs';
import { validateSchema, extractJson } from './schema.mjs';

const API_VERSION = '1.0.5';
const SERVER_STARTED_AT = Date.now();

let apiServer = null;
let apiError = '';
let requestCount = 0;
let activeRequests = 0;
let queuedRequests = 0;
let lastRequestAt = '';
const USAGE_FILE = path.join(DATA_DIR, 'api-usage.json');
const REQUEST_LOG_FILE = path.join(DATA_DIR, 'api-requests.json');
const BATCH_FILE = path.join(DATA_DIR, 'api-batches.json');
const FILES_DIR = path.join(DATA_DIR, 'api-files');
const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
const idempotencyCache = new Map();
const requestLogs = [];
const batches = new Map();
const fileRegistry = new Map();
let usageCache = null;
let lastQueuePosition = 0;
let lastRateHeaders = {};
let streamHeartbeats = 0;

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

function noteUsage(key, meta = {}) {
  const { u, fp, row } = usageFor(key);
  row.total = (Number(row.total) || 0) + 1;
  row.keys[fp] = (Number(row.keys[fp]) || 0) + 1;
  row.tokens = (Number(row.tokens) || 0) + (Number(meta.tokens) || 0);
  if (meta.error) row.errors = (Number(row.errors) || 0) + 1;
  const p = String(meta.path || '/');
  row.byPath = row.byPath || {};
  row.byPath[p] = (Number(row.byPath[p]) || 0) + 1;
  const mk = 'month-' + monthKey();
  if (!u[mk]) u[mk] = { total: 0, keys: {}, tokens: 0 };
  u[mk].total += 1;
  u[mk].keys[fp] = (Number(u[mk].keys[fp]) || 0) + 1;
  u[mk].tokens += Number(meta.tokens) || 0;
  try { writeJsonAtomicSync(USAGE_FILE, u); } catch { /* ignore */ }
}

function noteRejected() {
  const day = dayKey();
  const u = readUsage();
  if (!u[day]) u[day] = { total: 0, keys: {}, rejected: 0 };
  u[day].rejected = (Number(u[day].rejected) || 0) + 1;
  try { writeJsonAtomicSync(USAGE_FILE, u); } catch { /* ignore */ }
}

function persistRequestLogs() {
  try {
    const cfg = loadConfig();
    const max = Math.max(20, Math.min(500, Number(cfg.apiService?.logRetention) || 200));
    const rows = requestLogs.slice(-max).map((r) => ({ ...r, body: undefined }));
    writeJsonAtomicSync(REQUEST_LOG_FILE, rows);
  } catch { /* ignore */ }
}

export function apiRequestLogs(limit = 100) {
  return requestLogs.slice(-Math.max(1, Math.min(500, Number(limit) || 100))).reverse();
}

function noteRequest(row) {
  requestLogs.push({ ...row });
  const cfg = loadConfig();
  const max = Math.max(20, Math.min(500, Number(cfg.apiService?.logRetention) || 200));
  while (requestLogs.length > max) requestLogs.shift();
  if (requestLogs.length % 3 === 0) persistRequestLogs();
}

export function usageBoard() {
  const u = readUsage();
  const days = Object.keys(u).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort().slice(-7).map((day) => {
    const row = u[day] || {};
    const keys = Object.entries(row.keys || {}).map(([fp, count]) => ({ key: fp, count: Number(count) || 0 }))
      .sort((a, b) => b.count - a.count).slice(0, 8);
    return { day, total: Number(row.total) || 0, rejected: Number(row.rejected) || 0, tokens: Number(row.tokens) || 0, errors: Number(row.errors) || 0, keys };
  });
  const today = days[days.length - 1] || { day: dayKey(), total: 0, rejected: 0, keys: [] };
  return { today, days, requestCount, activeRequests, queuedRequests, lastRequestAt, note: '只记录请求次数、token 估算与 key 指纹；不存正文、不存 IP。' };
}

function apiKeyOf(cfg) {
  const plain = String(cfg.apiService?.apiKey || '');
  if (plain) return plain;
  const first = Array.isArray(cfg.apiService?.keys) ? cfg.apiService.keys[0] : null;
  return String(first?.id || first?.mask || '');
}

function suppliedKeyOf(req) {
  const auth = String(req.headers.authorization || '');
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return String(req.headers['x-api-key'] || req.headers['api-key'] || '').trim();
}

/** 识别请求对应哪一把 Key；返回条目、指纹和失败原因。 */
function keyInfo(req, cfg) {
  const supplied = suppliedKeyOf(req);
  const keys = keyEntries(cfg);
  if (!supplied) return { ok: false, reason: 'missing_key', supplied: '', entry: null, fp: '' };
  const hit = keys.find((k) => k.enabled !== false && safeEqual(hashApiServiceKey(supplied, k.salt || ''), k.hash));
  if (hit) {
    const expired = hit.expiresAt && Date.parse(hit.expiresAt) <= Date.now();
    return {
      ok: !expired,
      reason: expired ? 'key_expired' : '',
      supplied,
      entry: hit,
      fp: String(hit.id || ''),
    };
  }
  if (safeEqual(supplied, cfg.apiService?.apiKey)) {
    return { ok: true, reason: '', supplied, entry: null, fp: 'legacy-' + crypto.createHash('sha1').update(supplied).digest('hex').slice(0, 8) };
  }
  return { ok: false, reason: 'invalid_key', supplied, entry: null, fp: '' };
}

function scopeList(entry) {
  const list = Array.isArray(entry?.scopes) ? entry.scopes : ['chat', 'images', 'audio', 'admin'];
  return list.length ? list : ['chat'];
}

function hasScope(entry, scope) {
  if (!entry) return true; // 兼容旧版单 Key：旧 Key 保持全权限
  const list = scopeList(entry);
  return list.includes('*') || list.includes(scope) || (scope === 'chat' && list.includes('completion'));
}

function entryModelAllowed(entry, modelId) {
  const list = Array.isArray(entry?.models) ? entry.models.filter(Boolean) : [];
  if (!list.length) return true;
  const id = String(modelId || '').replace(/^local\//, '').replace(/^local-/, '').toLowerCase();
  return list.some((m) => String(m).replace(/^local\//, '').replace(/^local-/, '').toLowerCase() === id);
}

function quotaForEntry(entry, cfg, kind = 'daily') {
  if (entry && Number(entry.quota) > 0) return Number(entry.quota);
  if (kind === 'monthly') return Math.max(0, Number(cfg.apiService?.monthlyQuota) || 0);
  return Math.max(0, Number(cfg.apiService?.dailyQuota) || 0);
}

function monthKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function usageRow(key, day = dayKey()) {
  const u = readUsage();
  if (!u[day]) u[day] = { total: 0, keys: {}, rejected: 0, tokens: 0, errors: 0, byPath: {} };
  const fp = crypto.createHash('sha1').update(String(key || '')).digest('hex').slice(0, 10);
  return { u, fp, row: u[day] };
}

function quotaViewFor(req, cfg) {
  const info = keyInfo(req, cfg);
  const { row, fp } = usageRow(info.fp || apiKeyOf(cfg));
  const dailyLimit = quotaForEntry(info.entry, cfg, 'daily');
  const monthlyLimit = quotaForEntry(info.entry, cfg, 'monthly');
  const used = Number(row.keys?.[fp]) || 0;
  const month = readUsage()['month-' + monthKey()] || { total: 0, keys: {} };
  const monthlyUsed = Number(info.entry?.monthlyUsed) || Number(month.keys?.[fp]) || 0;
  return {
    keyId: info.entry?.id || '',
    keyName: info.entry?.name || '旧版 Key',
    day: dayKey(),
    used,
    limit: dailyLimit,
    remaining: dailyLimit ? Math.max(0, dailyLimit - used) : null,
    monthlyUsed,
    monthlyLimit,
    monthlyRemaining: monthlyLimit ? Math.max(0, monthlyLimit - monthlyUsed) : null,
    tokens: Number(row.tokens) || 0,
    errors: Number(row.errors) || 0,
    scopes: info.entry ? scopeList(info.entry) : ['*'],
  };
}

function quotaView(cfg) {
  const first = Array.isArray(cfg.apiService?.keys) ? cfg.apiService.keys[0] : null;
  const key = first?.id || apiKeyOf(cfg);
  const { day, row } = usageFor(key);
  const limit = Math.max(0, Number(cfg.apiService?.dailyQuota) || 0);
  return { day, used: row.total, limit, remaining: limit ? Math.max(0, limit - row.total) : null };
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
      alias: m.alias || '',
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
  return [...new Set([m.id, m.canonical_id, m.short_id, short, m.name, m.alias, m.display_name, `${family} ${quant}`.trim()].filter(Boolean))];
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

/** API Key 只存 SHA-256(salt + key)；前缀/掩码单独存，用于面板识别。 */
export function hashApiServiceKey(raw, salt = '') {
  return crypto.createHash('sha256').update(String(salt || '') + String(raw || '')).digest('hex');
}

export function maskApiServiceKey(raw) {
  const s = String(raw || '');
  if (!s) return '';
  return s.slice(0, 3) + '••••' + s.slice(-4);
}

function keyEntries(cfg) {
  const list = cfg.apiService?.keys;
  return Array.isArray(list) ? list.filter((x) => x && typeof x.hash === 'string' && /^[a-f0-9]{64}$/i.test(x.hash)) : [];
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

function corsHeaders(cfg, req = null) {
  const configured = String(cfg.apiService?.cors || '*').trim();
  let origin = '*';
  if (configured !== '*') {
    const reqOrigin = String(req?.headers?.origin || '');
    const allow = String(cfg.apiService?.corsAllowlist || configured).split(/[\s,;]+/).filter(Boolean);
    origin = allow.includes(reqOrigin) ? reqOrigin : (allow[0] || 'null');
  }
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'authorization,content-type,x-api-key,api-key,x-priority,idempotency-key,x-request-id',
    'access-control-expose-headers': 'x-request-id,x-queue-position,x-ratelimit-remaining,x-ratelimit-reset',
    'access-control-max-age': '600',
    vary: 'origin',
    'cache-control': 'no-store',
    ...lastRateHeaders,
  };
}

function json(res, code, obj, cfg, req = null, extra = {}) {
  const body = JSON.stringify(obj);
  const actualReq = req || res.req || null;
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    ...corsHeaders(cfg || loadConfig(), actualReq),
    ...extra,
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

export function authOk(req, cfg) {
  if (cfg.apiService?.requireKey === false) return true;
  return keyInfo(req, cfg).ok;
}

/** 并发闸门：超过 maxConcurrent 时排队，返回排队位次与 release。 */
const inferQueue = [];
let inferActive = 0;
let inferSeq = 0;

function priorityRank(value) {
  const v = String(value || 'normal').toLowerCase();
  return v === 'high' ? 0 : v === 'low' ? 2 : 1;
}

function acquireInferSlot(priority = 'normal') {
  const cfg = loadConfig();
  const max = Math.max(1, Math.min(16, Number(cfg.apiService?.maxConcurrent) || 2));
  if (inferActive < max) {
    inferActive += 1;
    return Promise.resolve({ position: 0, release: releaseInferSlot });
  }
  queuedRequests += 1;
  const rank = priorityRank(priority);
  const entry = { rank, seq: ++inferSeq };
  const promise = new Promise((resolve) => { entry.resolve = resolve; });
  inferQueue.push(entry);
  inferQueue.sort((a, b) => a.rank - b.rank || a.seq - b.seq);
  entry.promise = promise;
  return promise;
}

function releaseInferSlot() {
  const next = inferQueue.shift();
  if (next) {
    queuedRequests = Math.max(0, queuedRequests - 1);
    next.resolve({ position: 0, release: releaseInferSlot });
    return;
  }
  inferActive = Math.max(0, inferActive - 1);
}

function queuePosition() {
  const pos = inferQueue.length + inferActive + 1;
  lastQueuePosition = pos;
  return pos;
}

/** 把请求原样转给内部网关，保留 SSE 流与状态码。 */
async function proxy(req, res, cfg) {
  const port = gatewayPort();
  if (!port) return json(res, 503, { error: { message: '内部网关未启动，请先在插件里重启网关', type: 'gateway_down' } }, cfg);
  const slot = await acquireInferSlot(req.headers['x-priority']);
  const queue = slot.position || queuePosition();
  const headers = { ...req.headers, host: '127.0.0.1:' + port, 'x-queue-position': String(queue) };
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
    res.writeHead(up.statusCode || 502, { ...up.headers, ...corsHeaders(cfg, req), 'x-queue-position': String(queue) });
    up.pipe(res);
    up.on('end', slot.release);
    up.on('error', slot.release);
  });
  upstream.on('error', (e) => {
    if (!res.headersSent) json(res, 502, { error: { message: '转发失败：' + e.message, type: 'gateway_error' } }, cfg);
    else res.end();
  });
  req.on('aborted', () => { try { upstream.destroy(); } catch { /* ignore */ } });
  req.pipe(upstream);
}

async function proxyChat(req, res, cfg, entry = null) {
  let body;
  try {
    body = await readBody(req, Number(cfg.apiService?.maxBodyMB || 32) * 1024 * 1024);
  } catch (e) {
    const code = e.message.includes('too large') ? 413 : 400;
    return json(res, code, { error: { message: e.message, type: code === 413 ? 'request_too_large' : 'invalid_request_body' } }, cfg);
  }
  if (typeof body.model === 'string') body.model = body.model.replace(/^local\//, '');
  // Harness 自定义模型可能把显示名（带 ·）直接当 model 发过来；先换成 canonical id，
  // 否则内部网关只认 local-* 和短名，会返回 404。
  const hit = resolveApiModel(modelList(cfg), body.model);
  if (hit) body.model = hit.canonical_id;
  if (body.model) {
    const allow = modelAllowedByKey(entry, cfg, body.model);
    if (!allow.ok) return json(res, allow.code === 'model_not_found' ? 404 : 403, errObj(allow.code, allow.message, allow.code === 'model_not_found' ? 'invalid_request_error' : 'permission_error'), cfg);
  }
  res._model = body.model || '';
  const idem = String(req.headers['idempotency-key'] || '').trim().slice(0, 120);
  const idemFp = idem ? crypto.createHash('sha256').update(idem + ':' + JSON.stringify(body)).digest('hex') : '';
  if (idemFp && idempotencyCache.has(idemFp)) {
    const hit = idempotencyCache.get(idemFp);
    if (Date.now() - hit.at < (Number(cfg.apiService?.idempotencyTtlSec) || 600) * 1000) {
      return json(res, hit.status, JSON.parse(hit.body), cfg, req, { 'x-idempotent-replay': '1' });
    }
  }
  const rf = body.response_format;
  if (!body.stream && rf && rf.type === 'json_schema') {
    const schema = rf.json_schema?.schema || rf.json_schema || {};
    let last = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await fetchOpenAI(cfg, '/v1/chat/completions', body);
        const text = r.choices?.[0]?.message?.content || '';
        const parsed = extractJson(text);
        const v = validateSchema(parsed, schema);
        if (v.ok) return json(res, 200, r, cfg);
        last = { text, errors: v.errors };
      } catch (e) { last = { text: '', errors: [e.message], fatal: /内部网关未启动/.test(e.message) }; }
    }
    if (last?.fatal) return json(res, 503, errObj('gateway_down', '内部网关未启动，请先在插件里启动模型'), cfg);
    return json(res, 422, {
      error: {
        code: 'json_schema_invalid', message: '模型输出不是合法的 JSON Schema 结果', type: 'invalid_response',
        retryable: true, validation: last?.errors || [],
      },
      raw: String(last?.text || '').slice(0, 800),
    }, cfg);
  }
  if (!body.stream) {
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await fetchOpenAI(cfg, '/v1/chat/completions', body);
        const text = JSON.stringify(r);
        if (idemFp) {
          idempotencyCache.set(idemFp, { at: Date.now(), status: 200, body: text });
          while (idempotencyCache.size > 200) idempotencyCache.delete(idempotencyCache.keys().next().value);
        }
        return json(res, 200, r, cfg);
      } catch (e) {
        lastErr = e;
        const retryable = /HTTP 5\d\d|超时|timeout|ECONNRESET|fetch failed/i.test(String(e.message));
        if (attempt === 0 && retryable) continue;
        break;
      }
    }
    return json(res, 502, errObj('upstream_error', redactText(lastErr?.message || '本地模型请求失败'), 'api_error', true), cfg);
  }
  return forwardJson(req, res, cfg, body);
}

async function forwardJson(req, res, cfg, body) {
  const port = gatewayPort();
  if (!port) return json(res, 503, { error: { message: '内部网关未启动，请先在插件里重启网关', type: 'gateway_down' } }, cfg);
  const stream = Boolean(body.stream);
  const idem = String(req.headers['idempotency-key'] || '').trim().slice(0, 120);
  const idemFp = idem ? crypto.createHash('sha256').update(idem + ':' + JSON.stringify(body)).digest('hex') : '';
  if (idemFp && idempotencyCache.has(idemFp)) {
    const hit = idempotencyCache.get(idemFp);
    if (Date.now() - hit.at < (Number(cfg.apiService?.idempotencyTtlSec) || 600) * 1000) {
      res.writeHead(hit.status, { 'content-type': 'application/json; charset=utf-8', ...corsHeaders(cfg, req), 'x-idempotent-replay': '1' });
      return res.end(hit.body);
    }
    idempotencyCache.delete(idemFp);
  }
  const slot = await acquireInferSlot(req.headers['x-priority']);
  const queue = slot.position || queuePosition();
  const text = JSON.stringify(body);
  const upstream = http.request({
    host: '127.0.0.1',
    port,
    path: req.url,
    method: req.method,
    headers: {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(text),
      accept: req.headers.accept || (stream ? 'text/event-stream' : 'application/json'),
      'x-queue-position': String(queue),
    },
  }, (up) => {
    if (stream && String(up.headers['content-type'] || '').includes('text/event-stream')) {
      res.writeHead(up.statusCode || 502, {
        ...up.headers,
        ...corsHeaders(cfg, req),
        'x-queue-position': String(queue),
        'cache-control': 'no-cache, no-transform',
      });
      let lastPing = Date.now();
      const ping = setInterval(() => {
        if (Date.now() - lastPing >= 15000 && !res.writableEnded) {
          try { res.write(': ping\n\n'); streamHeartbeats += 1; lastPing = Date.now(); } catch { /* ignore */ }
        }
      }, 5000);
      up.on('data', (chunk) => { lastPing = Date.now(); res.write(chunk); });
      up.on('end', () => {
        clearInterval(ping);
        if (!res.writableEnded) {
          res.write('event: done\ndata: [DONE]\n\n');
          res.end();
        }
        slot.release();
      });
      up.on('error', (e) => {
        clearInterval(ping);
        if (!res.writableEnded) {
          try { res.write(`event: error\ndata: ${JSON.stringify({ message: redactText(e.message), type: 'stream_error' })}\n\n`); } catch { /* ignore */ }
          res.end();
        }
        slot.release();
      });
      up.on('aborted', () => { clearInterval(ping); slot.release(); });
      return;
    }
    if (!stream && idemFp) {
      const chunks = [];
      let size = 0;
      up.on('data', (c) => { size += c.length; if (size <= 8 * 1024 * 1024) chunks.push(c); });
      up.on('end', () => {
        const data = Buffer.concat(chunks).toString('utf8');
        if ((up.statusCode || 502) < 500) {
          idempotencyCache.set(idemFp, { at: Date.now(), status: up.statusCode || 502, body: data });
          while (idempotencyCache.size > 200) idempotencyCache.delete(idempotencyCache.keys().next().value);
        }
        res.writeHead(up.statusCode || 502, { ...up.headers, ...corsHeaders(cfg, req), 'x-queue-position': String(queue) });
        res.end(data);
        slot.release();
      });
      return;
    }
    res.writeHead(up.statusCode || 502, { ...up.headers, ...corsHeaders(cfg, req), 'x-queue-position': String(queue) });
    up.pipe(res);
    up.on('end', slot.release);
    up.on('error', slot.release);
  });
  upstream.on('error', (e) => {
    if (!res.headersSent) json(res, 502, { error: { message: '转发失败：' + redactText(e.message), type: 'gateway_error' } }, cfg);
    else res.end();
    slot.release();
  });
  const firstByteMs = Number(cfg.apiService?.firstByteTimeoutSec) || 0;
  if (firstByteMs > 0) {
    upstream.setTimeout(firstByteMs * 1000, () => {
      try { upstream.destroy(new Error('首包超时（' + firstByteMs + 's）')); } catch { /* ignore */ }
    });
  }
  res.on('close', () => { try { upstream.destroy(); } catch { /* ignore */ } });
  upstream.end(text);
}

function makeReqId() {
  return 'req-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
}

function errObj(code, message, type = 'invalid_request_error', retryable = false) {
  return { error: { code, message, type, retryable } };
}

function clientIp(req) {
  return String(req.socket?.remoteAddress || req.headers['x-forwarded-for'] || '').replace(/^::ffff:/, '');
}

function touchKey(entry) {
  if (!entry?.id) return;
  try {
    const now = Date.now();
    if (entry.lastUsedAt && now - Date.parse(entry.lastUsedAt) < 60000) return;
    const cfg = loadConfig();
    const keys = (cfg.apiService?.keys || []).map((k) => k.id === entry.id ? { ...k, lastUsedAt: new Date(now).toISOString() } : k);
    patchConfig({ apiService: { keys } });
    entry.lastUsedAt = new Date(now).toISOString();
  } catch { /* ignore */ }
}

function modelAllowedByKey(entry, cfg, wanted) {
  if (!wanted) return { ok: true, hit: null };
  const models = modelList(cfg);
  const hit = resolveApiModel(models, wanted);
  if (!hit) return { ok: false, code: 'model_not_found', message: '模型不存在：' + wanted };
  if (!entryModelAllowed(entry, hit.id) && !entryModelAllowed(entry, hit.canonical_id)) {
    return { ok: false, code: 'model_forbidden', message: '这把 Key 无权调用该模型' };
  }
  const whitelist = Array.isArray(cfg.apiService?.modelWhitelist) ? cfg.apiService.modelWhitelist.filter(Boolean) : [];
  if (whitelist.length && !whitelist.some((m) => {
    const w = resolveApiModel(models, m);
    return w && (w.id === hit.id || w.canonical_id === hit.canonical_id);
  })) return { ok: false, code: 'model_forbidden', message: '该模型不在服务白名单内' };
  return { ok: true, hit };
}

export function keyStats(cfg) {
  const board = readUsage();
  const today = board[dayKey()] || { keys: {} };
  return keyEntries(cfg).map((k) => {
    const fp = crypto.createHash('sha1').update(String(k.id || '')).digest('hex').slice(0, 10);
    return {
      id: k.id,
      name: k.name || '未命名',
      mask: k.mask || '',
      prefix: k.prefix || '',
      scopes: scopeList(k),
      models: Array.isArray(k.models) ? k.models : [],
      quota: Number(k.quota) || 0,
      monthlyUsed: Number(k.monthlyUsed) || 0,
      requestsToday: Number(today.keys?.[fp]) || 0,
      enabled: k.enabled !== false,
      expiresAt: k.expiresAt || '',
      lastUsedAt: k.lastUsedAt || '',
      createdAt: k.createdAt || '',
    };
  });
}

function prometheusMetrics(cfg) {
  const board = usageBoard();
  const st = serverStatus();
  const gw = gatewayStatus();
  return [
    '# HELP local_llm_api_requests Total external API requests',
    '# TYPE local_llm_api_requests counter',
    'local_llm_api_requests_total ' + (Number(board.today?.total) || 0),
    'local_llm_api_rejected_total ' + (Number(board.today?.rejected) || 0),
    'local_llm_api_active_requests ' + activeRequests,
    'local_llm_api_queued_requests ' + queuedRequests,
    'local_llm_gateway_up ' + (gw.running ? 1 : 0),
    'local_llm_server_up ' + (st.status === 'running' ? 1 : 0),
    'local_llm_server_uptime_seconds ' + Math.round(process.uptime()),
    'local_llm_api_uptime_seconds ' + Math.round((Date.now() - SERVER_STARTED_AT) / 1000),
  ].join('\n') + '\n';
}

function sanitizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.map((m) => {
    if (typeof m === 'string') return { role: 'user', content: m };
    if (!m || typeof m !== 'object') return null;
    const role = ['system', 'user', 'assistant', 'tool'].includes(m.role) ? m.role : 'user';
    if (Array.isArray(m.content)) {
      const content = m.content.map((part) => {
        if (part && part.type === 'text') return { type: 'text', text: String(part.text || '') };
        if (part && part.type === 'image_url') return { type: 'image_url', image_url: part.image_url };
        if (part && part.type === 'input_text') return { type: 'text', text: String(part.text || '') };
        if (part && part.type === 'input_image') return { type: 'image_url', image_url: { url: part.image_url || part.image_url?.url || '' } };
        return null;
      }).filter(Boolean);
      return { role, content };
    }
    const out = { role, content: String(m.content ?? '') };
    if (m.tool_calls) out.tool_calls = m.tool_calls;
    if (m.tool_call_id) out.tool_call_id = m.tool_call_id;
    return out;
  }).filter(Boolean);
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

async function ollamaChat(req, res, cfg, entry = null) {
  const body = await readBody(req);
  const models = modelList(cfg);
  const hit = resolveApiModel(models, body.model) || (!body.model ? models[0] : null);
  if (!hit) return json(res, 404, errObj('model_not_found', 'model not found'), cfg);
  const allow = modelAllowedByKey(entry, cfg, hit.canonical_id);
  if (!allow.ok) return json(res, 403, errObj(allow.code, allow.message, 'permission_error'), cfg);
  const model = hit.canonical_id;
  const payload = {
    model,
    messages: sanitizeMessages(Array.isArray(body.messages) ? body.messages : [{ role: 'user', content: body.prompt || '' }]),
    stream: Boolean(body.stream),
    temperature: body.options?.temperature,
    top_p: body.options?.top_p,
    max_tokens: body.options?.num_predict,
    tools: body.tools,
  };
  if (body.keep_alive !== undefined) res.setHeader('x-ollama-keep-alive', String(body.keep_alive));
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

async function ollamaGenerate(req, res, cfg, entry = null) {
  const body = await readBody(req);
  const prompt = String(body.prompt || body.raw || '').trim();
  if (!prompt) return json(res, 400, errObj('invalid_request', 'prompt 不能为空'), cfg);
  const models = modelList(cfg);
  const hit = resolveApiModel(models, body.model) || (!body.model ? models[0] : null);
  if (!hit) return json(res, 404, errObj('model_not_found', 'model not found'), cfg);
  const allow = modelAllowedByKey(entry, cfg, hit.canonical_id);
  if (!allow.ok) return json(res, 403, errObj(allow.code, allow.message, 'permission_error'), cfg);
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

async function handleResponses(req, res, cfg) {
  let body;
  try { body = await readBody(req, Number(cfg.apiService?.maxBodyMB || 32) * 1024 * 1024); }
  catch (e) { return json(res, 400, errObj('invalid_request_body', e.message), cfg); }
  const input = body.input;
  const messages = Array.isArray(body.messages) ? body.messages
    : Array.isArray(input) ? input.map((x) => ({ role: x.role || 'user', content: x.content || x.text || '' }))
      : [{ role: 'user', content: typeof input === 'string' ? input : (body.prompt || '') }];
  const payload = {
    model: body.model,
    messages: sanitizeMessages(messages),
    stream: Boolean(body.stream),
    temperature: body.temperature,
    top_p: body.top_p,
    max_tokens: body.max_output_tokens || body.max_tokens,
    tools: body.tools,
    tool_choice: body.tool_choice,
    response_format: body.text?.format?.type === 'json_schema' ? { type: 'json_schema', json_schema: body.text.format.schema } : body.response_format,
  };
  const model = resolveApiModel(modelList(cfg), body.model);
  if (model) payload.model = model.canonical_id;
  if (!payload.stream) {
    try {
      const r = await fetchOpenAI(cfg, '/v1/chat/completions', payload);
      const text = r.choices?.[0]?.message?.content || '';
      return json(res, 200, {
        id: 'resp-' + crypto.randomBytes(8).toString('hex'),
        object: 'response',
        created_at: Math.floor(Date.now() / 1000),
        status: 'completed',
        model: payload.model || 'local',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
        output_text: text,
        usage: {
          input_tokens: r.usage?.prompt_tokens || 0,
          output_tokens: r.usage?.completion_tokens || 0,
          total_tokens: r.usage?.total_tokens || 0,
        },
      }, cfg);
    } catch (e) {
      return json(res, 502, errObj('upstream_error', redactText(e.message), 'api_error', true), cfg);
    }
  }
  const port = gatewayPort();
  if (!port) return json(res, 503, errObj('gateway_down', '内部网关未启动'), cfg);
  const slot = await acquireInferSlot(req.headers['x-priority']);
  const up = http.request({
    host: '127.0.0.1', port, path: '/v1/chat/completions', method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
  }, (r) => {
    res.writeHead(r.statusCode || 502, { 'content-type': 'text/event-stream; charset=utf-8', ...corsHeaders(cfg, req), 'cache-control': 'no-cache' });
    const id = 'resp-' + crypto.randomBytes(8).toString('hex');
    res.write(`event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { id, status: 'in_progress' } })}\n\n`);
    let buf = '';
    r.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split('\n'); buf = lines.pop() || '';
      for (const line of lines) {
        const v = line.trim();
        if (!v.startsWith('data:')) continue;
        const data = v.slice(5).trim();
        if (data === '[DONE]') continue;
        try {
          const j = JSON.parse(data);
          const delta = j.choices?.[0]?.delta?.content || '';
          if (delta) res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta })}\n\n`);
        } catch { /* ignore */ }
      }
    });
    r.on('end', () => {
      res.write(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id, status: 'completed' } })}\n\n`);
      res.end(); slot.release();
    });
    r.on('error', () => { try { res.end(); } catch { /* ignore */ } slot.release(); });
  });
  up.on('error', (e) => { if (!res.headersSent) json(res, 502, errObj('upstream_error', e.message), cfg); else res.end(); slot.release(); });
  res.on('close', () => { try { up.destroy(); } catch { /* ignore */ } });
  up.end(JSON.stringify(payload));
}

async function handleAnthropic(req, res, cfg) {
  let body;
  try { body = await readBody(req, Number(cfg.apiService?.maxBodyMB || 32) * 1024 * 1024); }
  catch (e) { return json(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: e.message } }, cfg); }
  const messages = [];
  if (body.system) messages.push({ role: 'system', content: String(body.system) });
  for (const m of body.messages || []) {
    const content = Array.isArray(m.content) ? m.content.map((p) => {
      if (p.type === 'text') return { type: 'text', text: p.text };
      if (p.type === 'image') return { type: 'image_url', image_url: { url: `data:${p.source?.media_type || 'image/png'};base64,${p.source?.data || ''}` } };
      if (p.type === 'tool_result') return { type: 'text', text: typeof p.content === 'string' ? p.content : JSON.stringify(p.content) };
      return null;
    }).filter(Boolean) : String(m.content || '');
    messages.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content });
  }
  const payload = {
    model: body.model,
    messages: sanitizeMessages(messages),
    stream: Boolean(body.stream),
    temperature: body.temperature,
    top_p: body.top_p,
    max_tokens: body.max_tokens,
  };
  if (Array.isArray(body.tools)) {
    payload.tools = body.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema || {} } }));
  }
  const hit = resolveApiModel(modelList(cfg), body.model);
  if (hit) payload.model = hit.canonical_id;
  const id = 'msg_' + crypto.randomBytes(12).toString('hex');
  if (!payload.stream) {
    try {
      const r = await fetchOpenAI(cfg, '/v1/chat/completions', payload);
      const text = r.choices?.[0]?.message?.content || '';
      return json(res, 200, {
        id, type: 'message', role: 'assistant', model: payload.model,
        content: [{ type: 'text', text }],
        stop_reason: r.choices?.[0]?.finish_reason || 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: r.usage?.prompt_tokens || 0, output_tokens: r.usage?.completion_tokens || 0 },
      }, cfg);
    } catch (e) {
      return json(res, 502, { type: 'error', error: { type: 'api_error', message: redactText(e.message) } }, cfg);
    }
  }
  const port = gatewayPort();
  if (!port) return json(res, 503, { type: 'error', error: { type: 'overloaded_error', message: '内部网关未启动' } }, cfg);
  const slot = await acquireInferSlot(req.headers['x-priority']);
  const up = http.request({ host: '127.0.0.1', port, path: '/v1/chat/completions', method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' } }, (r) => {
    res.writeHead(r.statusCode || 502, { 'content-type': 'text/event-stream; charset=utf-8', ...corsHeaders(cfg, req), 'cache-control': 'no-cache' });
    res.write(`event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id, type: 'message', role: 'assistant', content: [], model: payload.model } })}\n\n`);
    res.write(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`);
    let buf = '';
    r.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split('\n'); buf = lines.pop() || '';
      for (const line of lines) {
        const v = line.trim(); if (!v.startsWith('data:')) continue;
        const data = v.slice(5).trim(); if (data === '[DONE]') continue;
        try {
          const j = JSON.parse(data);
          const delta = j.choices?.[0]?.delta?.content || '';
          if (delta) res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: delta } })}\n\n`);
        } catch { /* ignore */ }
      }
    });
    r.on('end', () => {
      res.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`);
      res.write(`event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 0 } })}\n\n`);
      res.write(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`);
      res.end(); slot.release();
    });
    r.on('error', () => { try { res.end(); } catch { /* ignore */ } slot.release(); });
  });
  up.on('error', (e) => { if (!res.headersSent) json(res, 502, { type: 'error', error: { type: 'api_error', message: e.message } }, cfg); else res.end(); slot.release(); });
  res.on('close', () => { try { up.destroy(); } catch { /* ignore */ } });
  up.end(JSON.stringify(payload));
}

function lexicalScore(query, doc) {
  const q = String(query || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const d = String(doc || '').toLowerCase();
  if (!q.length) return 0;
  let hit = 0;
  for (const token of new Set(q)) if (d.includes(token)) hit += 1;
  return hit / q.length;
}

async function handleRerank(req, res, cfg) {
  const body = await readBody(req);
  const query = String(body.query || '');
  const docs = Array.isArray(body.documents) ? body.documents : [];
  const results = docs.map((d, i) => ({ index: i, score: lexicalScore(query, typeof d === 'string' ? d : d?.text || ''), document: d }))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, Number(body.top_n) || docs.length));
  return json(res, 200, { object: 'rerank', results }, cfg);
}

function ensureFilesDir() {
  try { fs.mkdirSync(FILES_DIR, { recursive: true }); } catch { /* ignore */ }
}

async function handleFiles(req, res, cfg, pathname) {
  ensureFilesDir();
  if (req.method === 'GET') {
    const list = [...fileRegistry.values()].map(({ path: p, ...meta }) => meta);
    return json(res, 200, { object: 'list', data: list }, cfg);
  }
  const chunks = [];
  let size = 0;
  const limit = Number(cfg.apiService?.maxBodyMB || 32) * 1024 * 1024;
  await new Promise((resolve, reject) => {
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('request body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', resolve);
    req.on('error', reject);
  });
  const buf = Buffer.concat(chunks);
  const filename = String(req.headers['x-filename'] || new URL(req.url, 'http://x').searchParams.get('filename') || 'upload.bin');
  const sniff = sniffFile(buf, filename);
  if (!sniff.ok) return json(res, 415, errObj('unsupported_file', sniff.reason, 'invalid_request_error'), cfg);
  const id = 'file-' + crypto.randomBytes(10).toString('hex');
  const name = safeUploadName(filename);
  const dest = path.join(FILES_DIR, name);
  fs.writeFileSync(dest, buf);
  const meta = { id, object: 'file', filename: name, bytes: buf.length, created_at: Math.floor(Date.now() / 1000), purpose: 'assistants' };
  fileRegistry.set(id, { ...meta, path: dest });
  return json(res, 200, meta, cfg);
}

const videoTasks = new Map();
async function handleVideo(req, res, cfg, pathname) {
  const idMatch = pathname.match(/^\/v1\/videos\/generations\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'GET' && idMatch) {
    const task = videoTasks.get(idMatch[1]);
    if (!task) return json(res, 404, errObj('not_found', '任务不存在'), cfg);
    return json(res, 200, {
      id: task.id, object: 'video.generation', status: task.status,
      created_at: task.createdAt, model: task.model,
      error: task.error || null,
      data: task.status === 'completed' ? [{ url: '/v1/videos/' + task.id + '/content', b64_json: task.b64 || '' }] : [],
    }, cfg);
  }
  if (req.method === 'GET' && pathname.endsWith('/content')) return json(res, 501, errObj('not_supported', '请从本地输出目录读取视频'), cfg);
  const body = await readBody(req);
  const id = 'video-' + crypto.randomBytes(8).toString('hex');
  const task = { id, status: 'queued', createdAt: Math.floor(Date.now() / 1000), model: 'local-video', prompt: String(body.prompt || ''), error: null, b64: '' };
  videoTasks.set(id, task);
  (async () => {
    try {
      task.status = 'running';
      const out = await generateMedia(cfg, {
        mode: 'video', prompt: task.prompt,
        width: Number(body.width) || 512, height: Number(body.height) || 512,
        steps: Number(body.steps) || 4, frames: Number(body.frames) || 16, fps: Number(body.fps) || 8,
      });
      const file = mediaOutputPath(out.name);
      if (!file) throw new Error('生成文件不存在');
      task.b64 = fs.readFileSync(file).toString('base64');
      task.status = 'completed';
    } catch (e) { task.status = 'failed'; task.error = redactText(e.message); }
  })();
  return json(res, 202, { id, object: 'video.generation', status: 'queued', created_at: task.createdAt }, cfg);
}

async function handleAudio(req, res, cfg, pathname) {
  if (pathname === '/v1/audio/speech') {
    const body = await readBody(req);
    const text = String(body.input || body.text || '').trim();
    if (!text) return json(res, 400, errObj('invalid_request', 'input 不能为空'), cfg);
    try {
      const out = await tts(text, { timeoutMs: 10 * 60 * 1000 });
      const buf = fs.readFileSync(out.file);
      res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': buf.length, ...corsHeaders(cfg, req) });
      return res.end(buf);
    } catch (e) { return json(res, 503, errObj('audio_unavailable', redactText(e.message), 'api_error', true), cfg); }
  }
  if (pathname === '/v1/audio/transcriptions') {
    const q = new URL(req.url, 'http://x').searchParams;
    let filePath = String(q.get('file') || '');
    if (!filePath) {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => { size += c.length; if (size < 64 * 1024 * 1024) chunks.push(c); });
      await new Promise((resolve) => req.on('end', resolve));
      ensureFilesDir();
      const tmp = path.join(FILES_DIR, safeUploadName(q.get('filename') || 'audio.wav'));
      fs.writeFileSync(tmp, Buffer.concat(chunks));
      filePath = tmp;
    }
    try {
      const out = await transcribe(filePath, { timeoutMs: 60 * 60 * 1000 });
      return json(res, 200, { text: out.text || '', srt: out.srt || '', txt: out.txt || '' }, cfg);
    } catch (e) { return json(res, 503, errObj('audio_unavailable', redactText(e.message), 'api_error', true), cfg); }
  }
  return json(res, 404, errObj('not_found', '音频接口不存在'), cfg);
}

async function handleBatches(req, res, cfg, pathname) {
  const m = pathname.match(/^\/v1\/batches\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'GET' && m) {
    const b = batches.get(m[1]);
    if (!b) return json(res, 404, errObj('not_found', '批处理不存在'), cfg);
    return json(res, 200, b, cfg);
  }
  if (req.method === 'GET') return json(res, 200, { object: 'list', data: [...batches.values()].map(({ results, ...x }) => ({ ...x, resultCount: results.length })) }, cfg);
  const body = await readBody(req);
  const items = Array.isArray(body.requests) ? body.requests : [];
  if (!items.length) return json(res, 400, errObj('invalid_request', 'requests 不能为空'), cfg);
  const id = 'batch-' + crypto.randomBytes(8).toString('hex');
  const batch = { id, object: 'batch', status: 'in_progress', created_at: Math.floor(Date.now() / 1000), total: items.length, completed: 0, results: [] };
  batches.set(id, batch);
  (async () => {
    for (const item of items.slice(0, 100)) {
      try {
        const payload = { model: item.model || body.model, messages: sanitizeMessages(item.messages || [{ role: 'user', content: item.prompt || '' }]), max_tokens: item.max_tokens };
        const model = resolveApiModel(modelList(cfg), payload.model);
        if (model) payload.model = model.canonical_id;
        const r = await fetchOpenAI(cfg, '/v1/chat/completions', payload);
        batch.results.push({ ok: true, text: r.choices?.[0]?.message?.content || '', usage: r.usage });
      } catch (e) { batch.results.push({ ok: false, error: redactText(e.message) }); }
      batch.completed += 1;
    }
    batch.status = 'completed';
    try { writeJsonAtomicSync(BATCH_FILE, [...batches.values()].map(({ results, ...x }) => x)); } catch { /* ignore */ }
  })();
  return json(res, 202, { ...batch, results: undefined }, cfg);
}
async function handle(req, res) {
  const cfg = loadConfig();
  res.req = req;
  const startedAt = Date.now();
  const reqId = makeReqId();
  res.setHeader('x-request-id', reqId);
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  let info = { ok: false, entry: null, fp: '' };
  let logged = false;
  const logOnce = (error = '') => {
    if (logged) return;
    logged = true;
    const status = res.statusCode || 200;
    noteRequest({
      id: reqId, at: new Date().toISOString(), path: pathname, method: req.method,
      status, ms: Date.now() - startedAt, model: res._model || '', tokens: Number(res._tokens) || 0,
      keyId: info.entry?.id || '', ip: clientIp(req), error: error ? redactText(error, { stack: false }).slice(0, 300) : '',
    });
  };

  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(cfg, req));
    return res.end();
  }
  if (req.method === 'GET' && pathname === '/manifest.webmanifest') {
    res.writeHead(200, { 'content-type': 'application/manifest+json; charset=utf-8', ...corsHeaders(cfg, req) });
    return res.end(MANIFEST);
  }
  if (req.method === 'GET' && pathname === '/sw.js') {
    res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', ...corsHeaders(cfg, req) });
    return res.end(SW);
  }
  if (req.method === 'GET' && pathname === '/icon.svg') {
    res.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8', ...corsHeaders(cfg, req) });
    return res.end(ICON);
  }
  if (req.method === 'GET' && (pathname === '/health' || pathname === '/ready')) {
    const st = serverStatus();
    const ready = st.status === 'running' && (st.readiness?.ok !== false);
    if (pathname === '/ready' && !ready) {
      return json(res, 503, { status: 'starting', model: st.modelName || '', uptime: Math.round(process.uptime()), queue: queuedRequests }, cfg, req);
    }
    return json(res, 200, {
      status: ready || pathname === '/health' ? 'ok' : 'starting',
      service: 'dsh-plugin-local-llm api', version: API_VERSION,
      model: st.modelName || '', uptime: Math.round(process.uptime()), queue: queuedRequests,
      models: modelList(cfg).length, interfaces: ['openai', 'ollama', 'anthropic', 'responses'],
      requests: requestCount,
    }, cfg, req);
  }
  if (req.method === 'GET' && pathname === '/') {
    const wantsJson = String(req.headers.accept || '').includes('application/json') || url.searchParams.get('format') === 'json';
    if (!wantsJson) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...corsHeaders(cfg, req) });
      return res.end(htmlPage());
    }
    return json(res, 200, {
      status: 'ok', service: 'dsh-plugin-local-llm api', version: API_VERSION,
      models: modelList(cfg).length, interfaces: ['openai', 'ollama', 'anthropic', 'responses'],
      requests: requestCount, page: '/',
    }, cfg, req);
  }
  if (!ipAllowed(clientIp(req), cfg)) {
    noteRejected();
    return json(res, 403, errObj('ip_not_allowed', '这个 IP 不在白名单内'), cfg, req);
  }
  info = keyInfo(req, cfg);
  if (!info.ok) {
    noteRejected();
    if (info.reason === 'missing_key') {
      const hasAnyKey = keyEntries(cfg).some((k) => k.enabled !== false) || Boolean(cfg.apiService?.apiKey);
      const type = hasAnyKey ? 'missing_api_key' : 'no_api_key';
      const message = hasAnyKey
        ? '请求没有带 API Key。请把设置页「API 服务」里的 key 填到客户端的 Authorization: Bearer 或 x-api-key。'
        : '还没有创建过 API Key。请到 设置 → 本地模型 → API 服务，点「随机生成」创建一把，再填到客户端。';
      return json(res, 401, errObj(type, message, 'authentication_error'), cfg, req);
    }
    const type = info.reason === 'key_expired' ? 'key_expired' : 'invalid_api_key';
    return json(res, 401, errObj(type, info.reason === 'key_expired' ? 'API Key 已过期，请重新生成' : 'API Key 无效或已被禁用。请到「API 服务」重新复制 key；如果还没创建过，点「随机生成」。', type), cfg, req);
  }
  const hmac = verifyHmac(req, cfg);
  if (!hmac.ok) {
    return json(res, 401, errObj(hmac.reason || 'signature_invalid', '请求签名校验失败', 'authentication_error'), cfg, req);
  }
  touchKey(info.entry);
  const rateCfg = Number(cfg.apiService?.ratePerSec) || 0;
  if (rateCfg > 0) {
    const bucket = rateCheck(info.entry?.id || info.fp || clientIp(req), rateCfg, Number(cfg.apiService?.rateBurst) || rateCfg);
    lastRateHeaders = {
      'x-ratelimit-limit': String(rateCfg),
      'x-ratelimit-remaining': String(bucket.remaining ?? 0),
      'x-ratelimit-reset': String(bucket.retryAfterSec || 0),
    };
    if (!bucket.ok) {
      noteRejected();
      const out = json(res, 429, errObj('rate_limited', '请求太频繁，请稍后再试', 'rate_limit_error', true), cfg, req, { 'retry-after': String(bucket.retryAfterSec) });
      lastRateHeaders = {};
      return out;
    }
  } else lastRateHeaders = {};
  const quota = quotaViewFor(req, cfg);
  if ((quota.limit && quota.used >= quota.limit) || (quota.monthlyLimit && quota.monthlyUsed >= quota.monthlyLimit)) {
    noteRejected();
    return json(res, 429, errObj('quota_exceeded', 'API 配额已用完', 'quota_error'), cfg, req);
  }

  const scope = pathname.startsWith('/v1/images') || pathname.startsWith('/v1/videos') ? 'images'
    : pathname.startsWith('/v1/audio') ? 'audio'
      : pathname.startsWith('/api/keys') ? 'admin' : 'chat';
  if (!hasScope(info.entry, scope)) {
    return json(res, 403, errObj('scope_forbidden', '这把 Key 没有 ' + scope + ' 权限', 'permission_error'), cfg, req);
  }

  requestCount += 1;
  activeRequests += 1;
  lastRequestAt = new Date().toISOString();
  noteUsage(info.entry?.id || info.fp || apiKeyOf(cfg), { path: pathname, tokens: 0 });
  try {
    if (pathname === '/metrics') {
      const body = prometheusMetrics(cfg);
      res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8', ...corsHeaders(cfg, req) });
      return res.end(body);
    }
    if (pathname === '/api/discovery') {
      return json(res, 200, {
        ok: true, service: 'dsh-plugin-local-llm', version: API_VERSION,
        base: 'http://' + (req.headers.host || '127.0.0.1'),
        models: modelList(cfg).map(({ id, display_name, object, details }) => ({ id, display_name, object, details })),
        quota: quotaViewFor(req, cfg),
        interfaces: { openai: '/v1', ollama: '/api', anthropic: '/v1/messages', responses: '/v1/responses' },
        key: { id: info.entry?.id || '', name: info.entry?.name || '旧版 Key', scopes: info.entry ? scopeList(info.entry) : ['*'] },
      }, cfg, req);
    }
    if (pathname === '/api/keys' && req.method === 'GET') {
      return json(res, 200, { ok: true, keys: keyStats(cfg) }, cfg, req);
    }
    if (pathname === '/api/keys' && req.method === 'POST') {
      const body = await readBody(req);
      const made = createApiServiceKey({
        name: body.name,
        scopes: body.scopes,
        models: body.models,
        quota: body.quota,
        expiresAt: body.expiresAt,
        expiresInDays: body.expiresInDays,
      });
      return json(res, 201, { ok: true, key: made.key, id: made.entry.id, name: made.entry.name, warning: '明文只显示这一次，请立即保存' }, cfg, req);
    }
    if (pathname.startsWith('/api/keys/') && req.method === 'DELETE') {
      const id = decodeURIComponent(pathname.slice('/api/keys/'.length));
      const cfg2 = loadConfig();
      const keys = (cfg2.apiService.keys || []).filter((k) => k.id !== id);
      patchConfig({ apiService: { keys } });
      audit('api_key_revoke', { keyId: id });
      return json(res, 200, { ok: true, revoked: id }, cfg, req);
    }
    if (pathname === '/api/requests') {
      return json(res, 200, { ok: true, logs: apiRequestLogs(Number(url.searchParams.get('limit') || 100)), audit: auditList(20) }, cfg, req);
    }
    if (pathname === '/api/version') {
      return json(res, 200, { version: API_VERSION, service: 'dsh-plugin-local-llm' }, cfg, req);
    }
    if (pathname === '/api/tags') {
      return json(res, 200, { models: modelList(cfg) }, cfg, req);
    }
    if (pathname === '/api/ps') {
      const st = serverStatus();
      if (st.status !== 'running') return json(res, 200, { models: [] }, cfg, req);
      return json(res, 200, {
        models: [{
          name: st.modelName || 'local', model: st.modelName || 'local', size: 0, digest: '',
          details: { format: 'gguf', family: 'local-llm' }, expires_at: null, size_vram: 0,
        }],
      }, cfg, req);
    }
    if (pathname === '/api/show') {
      const body = await readBody(req);
      const m = resolveApiModel(modelList(cfg), body.model);
      if (!m) return json(res, 404, errObj('model_not_found', 'model not found'), cfg, req);
      return json(res, 200, {
        modelfile: '# local gguf', parameters: 'format gguf', template: '', details: m.details,
        model_info: { 'local-llm.size': m.size, 'local-llm.context_length': m.details.context_length },
      }, cfg, req);
    }
    if (req.method === 'POST' && pathname === '/api/chat') {
      return await ollamaChat(req, res, cfg, info.entry);
    }
    if (req.method === 'POST' && pathname === '/api/generate') {
      return await ollamaGenerate(req, res, cfg, info.entry);
    }
    if (req.method === 'POST' && pathname === '/api/embeddings') {
      return json(res, 501, errObj('embedding_unavailable', '本地 llama.cpp 当前没有加载 embedding 模型', 'api_error'), cfg, req);
    }
    if (req.method === 'GET' && pathname === '/v1/models') {
      const models = modelList(cfg).filter((m) => entryModelAllowed(info.entry, m.id) || entryModelAllowed(info.entry, m.canonical_id));
      const whitelist = Array.isArray(cfg.apiService?.modelWhitelist) ? cfg.apiService.modelWhitelist.filter(Boolean) : [];
      const visible = whitelist.length ? models.filter((m) => whitelist.some((w) => {
        const x = resolveApiModel(models, w); return x && (x.id === m.id || x.canonical_id === m.canonical_id);
      })) : models;
      return json(res, 200, { object: 'list', data: visible.map(({ id, canonical_id, object, created, owned_by, name, short_id, display_name }) => ({ id, canonical_id, object, created, owned_by, name, short_id, display_name })) }, cfg, req);
    }
    if (req.method === 'GET' && pathname.startsWith('/v1/models/')) {
      const id = decodeURIComponent(pathname.slice('/v1/models/'.length));
      const m = resolveApiModel(modelList(cfg), id);
      if (!m) return json(res, 404, errObj('model_not_found', 'model not found'), cfg, req);
      const allow = modelAllowedByKey(info.entry, cfg, id);
      if (!allow.ok) return json(res, 403, errObj(allow.code, allow.message, 'permission_error'), cfg, req);
      return json(res, 200, m, cfg, req);
    }
    if (req.method === 'POST' && pathname === '/v1/responses') return await handleResponses(req, res, cfg);
    if (req.method === 'POST' && pathname === '/v1/messages') return await handleAnthropic(req, res, cfg);
    if (req.method === 'POST' && pathname === '/v1/rerank') return await handleRerank(req, res, cfg);
    if (pathname.startsWith('/v1/batches')) return await handleBatches(req, res, cfg, pathname);
    if (pathname.startsWith('/v1/files')) return await handleFiles(req, res, cfg, pathname);
    if (pathname.startsWith('/v1/videos')) return await handleVideo(req, res, cfg, pathname);
    if (pathname.startsWith('/v1/audio')) return await handleAudio(req, res, cfg, pathname);
    if (req.method === 'POST' && pathname === '/v1/embeddings') {
      const body = await readBody(req);
      if (body.model) {
        const m = resolveApiModel(modelList(cfg), body.model);
        if (!m) return json(res, 404, errObj('model_not_found', 'model not found'), cfg, req);
        const allow = modelAllowedByKey(info.entry, cfg, body.model);
        if (!allow.ok) return json(res, 403, errObj(allow.code, allow.message, 'permission_error'), cfg, req);
        body.model = m.canonical_id;
      }
      try {
        return await forwardJson(req, res, cfg, { ...body, model: body.model || 'local' });
      } catch (e) { return json(res, 501, errObj('embedding_unavailable', redactText(e.message), 'api_error'), cfg, req); }
    }
    if (req.method === 'POST' && pathname === '/v1/images/generations') {
      try {
        const body = await readBody(req, 2 * 1024 * 1024);
        const prompt = String(body.prompt || '').trim();
        if (!prompt) return json(res, 400, errObj('invalid_request', 'prompt is required'), cfg, req);
        const size = String(body.size || '512x512').toLowerCase().split('x');
        const out = await generateMedia(cfg, {
          mode: 'image', prompt,
          width: Number(size[0]) || 512, height: Number(size[1]) || 512,
          steps: Number(body.steps) || 4,
          seed: Number.isInteger(body.seed) ? body.seed : undefined,
          negativePrompt: String(body.negative_prompt || ''),
        });
        const file = mediaOutputPath(out.name);
        if (!file) throw new Error('生成文件不存在');
        const b64 = fs.readFileSync(file).toString('base64');
        return json(res, 200, { created: Math.floor(Date.now() / 1000), data: [{ b64_json: b64, revised_prompt: prompt }], model: 'sd-turbo-local' }, cfg, req);
      } catch (e) { return json(res, 500, errObj('local_media_error', redactText(e.message), 'api_error', true), cfg, req); }
    }
    if (req.method === 'POST' && (pathname === '/v1/chat/completions' || pathname === '/chat/completions' || pathname === '/v1/completions')) {
      return await proxyChat(req, res, cfg, info.entry);
    }
    return json(res, 404, errObj('invalid_request_url', 'not found'), cfg, req);
  } catch (e) {
    if (!res.headersSent) return json(res, 500, errObj('api_error', redactText(e.message), 'api_error', true), cfg, req);
    try { res.end(); } catch { /* ignore */ }
  } finally {
    activeRequests = Math.max(0, activeRequests - 1);
    logOnce(res._error || '');
  }
}

export function ensureApiCertificate(cfg = loadConfig()) {
  const dir = DATA_DIR;
  const pfx = path.join(dir, 'api-cert.pfx');
  const pass = 'local-llm-selfsigned';
  if (fs.existsSync(pfx)) return { ok: true, pfx, pass, created: false };
  if (process.platform !== 'win32') return { ok: false, error: 'HTTPS 自签证书目前仅支持 Windows（用 PowerShell 生成）' };
  try {
    fs.mkdirSync(dir, { recursive: true });
    const ips = lanIPs();
    const dns = ['localhost', ...ips].join(',');
    const ps = [
      "$ErrorActionPreference='Stop'",
      `$cert = New-SelfSignedCertificate -DnsName ${dns} -CertStoreLocation 'Cert:\\CurrentUser\\My' -FriendlyName 'DSH Local LLM API' -NotAfter (Get-Date).AddYears(3)`,
      `$pwd = ConvertTo-SecureString -String '${pass}' -Force -AsPlainText`,
      `Export-PfxCertificate -Cert $cert -FilePath '${pfx.replace(/'/g, "''")}' -Password $pwd | Out-Null`,
      `Remove-Item -Path ('Cert:\\CurrentUser\\My\\' + $cert.Thumbprint) -Force`,
    ].join('; ');
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 30000 });
    if (r.status !== 0 || !fs.existsSync(pfx)) {
      return { ok: false, error: redactText((r.stderr || r.stdout || '证书生成失败').toString()).slice(0, 300) };
    }
    patchConfig({ apiService: { httpsCert: pfx, httpsKey: pass } });
    return { ok: true, pfx, pass, created: true };
  } catch (e) {
    return { ok: false, error: redactText(e.message) };
  }
}

function listen(port, host, cfg = loadConfig()) {
  return new Promise((resolve, reject) => {
    let srv;
    const handler = (req, res) => {
      handle(req, res).catch((e) => {
        try {
          if (!res.headersSent) json(res, 500, { error: { message: redactText(e.message), type: 'api_error' } });
          else res.end();
        } catch { /* ignore */ }
      });
    };
    if (cfg.apiService?.https) {
      const cert = ensureApiCertificate(cfg);
      if (!cert.ok) { reject(new Error(cert.error || 'HTTPS 证书不可用')); return; }
      srv = https.createServer({ pfx: fs.readFileSync(cert.pfx), passphrase: cert.pass }, handler);
    } else {
      srv = http.createServer(handler);
    }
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
  const scheme = cfg.apiService?.https ? 'https' : 'http';
  return {
    running: Boolean(apiServer && apiServer.listening),
    enabled: Boolean(cfg.apiService?.enabled),
    port: actual || null,
    configuredPort: Number(cfg.apiService?.port) || 18082,
    host: lan ? '0.0.0.0' : '127.0.0.1',
    allowLan: lan,
    baseURL: actual ? `${scheme}://${publicHost}:${actual}` : '',
    localURL: actual ? `${scheme}://127.0.0.1:${actual}` : '',
    apiKeyMasked: cfg.apiService?.keyMask || (cfg.apiService?.apiKey
      ? maskApiServiceKey(cfg.apiService.apiKey)
      : (Array.isArray(cfg.apiService?.keys) ? (cfg.apiService.keys[0]?.mask || '') : '')),
    keyId: String(cfg.apiService?.keyId || (Array.isArray(cfg.apiService?.keys) ? (cfg.apiService.keys[0]?.id || '') : '')),
    lanIPs: ips,
    requireKey: cfg.apiService?.requireKey !== false,
    requests: requestCount,
    activeRequests,
    lastRequestAt,
    quota: quotaView(cfg),
    rate: { perSec: Number(cfg.apiService?.ratePerSec) || 0, burst: Number(cfg.apiService?.rateBurst) || 0 },
    maxConcurrent: Number(cfg.apiService?.maxConcurrent) || 2,
    queuedRequests,
    keys: keyStats(cfg),
    usage: usageBoard(),
    requestLogs: apiRequestLogs(20),
    https: Boolean(cfg.apiService?.https),
    ipWhitelist: String(cfg.apiService?.ipWhitelist || ''),
    pageURL: actual ? `${scheme}://${publicHost}:${actual}/` : '',
    manifestURL: actual ? `${scheme}://${publicHost}:${actual}/manifest.webmanifest` : '',
    error: apiError || cfg.apiService?.lastError || '',
  };
}

export function apiServiceKey() {
  // 只回显旧格式明文；新哈希 Key 生成时已经一次性展示，之后不可恢复。
  return loadConfig().apiService?.apiKey || '';
}

export function createApiServiceKey(opts = {}) {
  const key = 'api-' + crypto.randomBytes(16).toString('hex');
  const cfg = loadConfig();
  const salt = crypto.randomBytes(16).toString('hex');
  const entry = {
    id: 'key-' + crypto.randomBytes(3).toString('hex'),
    name: String(opts.name || '默认 Key').slice(0, 40),
    hash: hashApiServiceKey(key, salt),
    salt,
    prefix: key.slice(0, 8),
    mask: maskApiServiceKey(key),
    scopes: Array.isArray(opts.scopes) && opts.scopes.length ? opts.scopes : ['chat', 'images', 'audio', 'admin'],
    models: Array.isArray(opts.models) ? opts.models.map(String).slice(0, 50) : [],
    quota: Math.max(0, Number(opts.quota) || 0),
    monthlyUsed: 0,
    enabled: true,
    createdAt: new Date().toISOString(),
    lastUsedAt: '',
    expiresAt: opts.expiresAt ? String(opts.expiresAt) : (opts.expiresInDays ? new Date(Date.now() + Number(opts.expiresInDays) * 86400000).toISOString() : ''),
  };
  const keys = [...(Array.isArray(cfg.apiService?.keys) ? cfg.apiService.keys : []), entry].slice(-10);
  patchConfig({ apiService: { keys, apiKey: '', keyMask: entry.mask, keyId: entry.id } });
  audit('api_key_create', { keyId: entry.id, name: entry.name, scopes: entry.scopes });
  return { key, entry };
}

export function revokeApiServiceKey(id) {
  const cfg = loadConfig();
  const keys = (cfg.apiService?.keys || []).filter((k) => k.id !== id);
  patchConfig({ apiService: { keys } });
  audit('api_key_revoke', { keyId: id });
  return keys.length;
}

export function rotateApiServiceKey(id, graceHours = 24) {
  const cfg = loadConfig();
  const old = (cfg.apiService?.keys || []).find((k) => k.id === id);
  const created = createApiServiceKey({
    name: old?.name ? old.name + '（轮换）' : '轮换 Key',
    scopes: old?.scopes || ['chat', 'images', 'audio', 'admin'],
    models: old?.models || [],
    quota: old?.quota || 0,
  });
  const keys = loadConfig().apiService.keys.map((k) => k.id === id
    ? { ...k, enabled: true, rotateAt: new Date().toISOString(), expiresAt: new Date(Date.now() + Math.max(0, Number(graceHours) || 24) * 3600000).toISOString() }
    : k);
  patchConfig({ apiService: { keys } });
  audit('api_key_rotate', { oldKeyId: id, newKeyId: created.entry.id, graceHours });
  return { ...created, oldExpiresAt: new Date(Date.now() + Math.max(0, Number(graceHours) || 24) * 3600000).toISOString() };
}

export function newApiServiceKey() {
  return createApiServiceKey({ name: '默认 Key' }).key;
}


