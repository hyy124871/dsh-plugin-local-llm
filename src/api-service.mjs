// 局域网 API 服务：把本机 llama.cpp 暴露成 OpenAI / Ollama 兼容接口。
// 与内部网关分离：内部网关只监听 127.0.0.1 给 Harness 用；这里可监听 0.0.0.0，
// 并强制外部 API Key，避免把本机模型裸奔到局域网。

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { loadConfig, patchConfig, readCatalogCache } from './settings.mjs';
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
  if (req.method === 'GET' && (pathname === '/' || pathname === '/health')) {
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

  requestCount += 1;
  activeRequests += 1;
  lastRequestAt = new Date().toISOString();
  try {
    if (pathname === '/api/version') {
      return json(res, 200, { version: '1.0.0', service: 'dsh-plugin-local-llm' }, cfg);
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
