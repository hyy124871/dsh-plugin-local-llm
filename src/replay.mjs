// N6/N12：请求重放与 A/B 对比。成功请求的 payload 落盘，之后可原样重发。
// 只存转发给模型的字段，不存 Authorization/API Key；成功请求默认 1/20 采样，
// 单条 256KB、最多 50 条；写盘异步，避免每个请求都同步 fsync 阻塞主链路。
// 用户可在设置里打开「重放全部请求」，调试时仍能拿到完整样本。

import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ensureDir, loadConfig } from './settings.mjs';

const DIR = path.join(DATA_DIR, 'replay');
const MAX_FILES = 50;
const MAX_BYTES = 256 * 1024;
let writes = 0;
let prunedOnce = false;

function ensure() {
  ensureDir(DIR);
  try { fs.chmodSync(DIR, 0o700); } catch { /* Windows 忽略 */ }
}

function nameOf(id) {
  const s = String(id || '').replace(/[^\w.-]/g, '');
  return s && s.endsWith('.json') ? s : s + '.json';
}

function trimMessage(m, maxChars = 12000) {
  if (!m || typeof m !== 'object') return m;
  const out = { ...m };
  if (typeof out.content === 'string' && out.content.length > maxChars) out.content = out.content.slice(0, maxChars) + '\n…[重放截断]';
  if (typeof out.reasoning_content === 'string' && out.reasoning_content.length > maxChars) out.reasoning_content = out.reasoning_content.slice(0, maxChars) + '\n…[重放截断]';
  if (Array.isArray(out.tool_calls)) {
    out.tool_calls = out.tool_calls.slice(0, 8).map((tc) => {
      const args = String(tc?.function?.arguments || '');
      return { ...tc, function: { ...tc.function, arguments: args.length > maxChars ? args.slice(0, maxChars) + '…' : args } };
    });
  }
  return out;
}

function compactMessages(messages = []) {
  const rows = Array.isArray(messages) ? messages : [];
  const system = rows.find((m) => m && m.role === 'system');
  const tail = rows.filter((m) => m !== system).slice(-10);
  return [...(system ? [system] : []), ...tail].map((m) => trimMessage(m));
}

function compactPayload(payload, noContent = false) {
  const clean = {
    model: payload.model || '',
    messages: noContent ? [] : compactMessages(payload.messages),
    tools: noContent ? [] : (Array.isArray(payload.tools) ? payload.tools.slice(0, 24) : []),
    tool_choice: payload.tool_choice,
    max_tokens: payload.max_tokens,
    temperature: payload.temperature,
    top_p: payload.top_p,
    stream: false,
    redacted: Boolean(noContent),
  };
  if (JSON.stringify(clean).length <= MAX_BYTES) return clean;
  // 仍超限：丢掉工具目录（重放时模型仍能按 messages 复现文本对话），再压短消息。
  clean.tools = [];
  clean.messages = clean.messages.map((m) => trimMessage(m, 3000));
  return clean;
}

async function pruneAsync() {
  try {
    const names = await fs.promises.readdir(DIR);
    const files = names.filter((n) => n.endsWith('.json'));
    const stats = await Promise.all(files.map(async (n) => {
      try { const st = await fs.promises.stat(path.join(DIR, n)); return { n, t: st.mtimeMs }; } catch { return null; }
    }));
    const ordered = stats.filter(Boolean).sort((a, b) => b.t - a.t);
    await Promise.all(ordered.slice(MAX_FILES).map((f) => fs.promises.rm(path.join(DIR, f.n), { force: true }).catch(() => {})));
  } catch { /* ignore */ }
}

function schedulePrune() {
  // 启动后跑一次；之后每 20 次写入跑一次，不再每个请求都 stat 全目录。
  if (!prunedOnce) {
    prunedOnce = true;
    setTimeout(() => { void pruneAsync(); }, 1000).unref?.();
  }
  if (++writes % 20 === 0) void pruneAsync();
}

export function saveReplay(payload, stats = {}, opts = {}) {
  try {
    const cfg = loadConfig();
    const rate = Math.max(0, Math.min(1, Number(cfg.lab?.replaySampleRate ?? 0.05)));
    const force = Boolean(opts.force || stats.force);
    if (!force && rate < 1 && Math.random() > rate) return null;
    ensure();
    const id = 'rp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const clean = compactPayload(payload || {}, cfg.lab?.replayNoContent === true);
    const text = JSON.stringify({ id, at: new Date().toISOString(), stats, payload: clean });
    if (text.length > MAX_BYTES) return null;
    const file = path.join(DIR, id + '.json');
    const tmp = file + '.tmp-' + Math.random().toString(36).slice(2, 6);
    fs.promises.writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 })
      .then(() => fs.promises.rename(tmp, file))
      .then(() => fs.promises.chmod(file, 0o600).catch(() => {}))
      .then(() => schedulePrune())
      .catch(() => { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } });
    return id;
  } catch {
    return null;
  }
}

export function listReplay(limit = 20) {
  ensure();
  try {
    const max = Math.max(1, Math.min(50, Number(limit) || 20));
    const files = fs.readdirSync(DIR)
      .filter((n) => n.endsWith('.json'))
      .map((n) => {
        const file = path.join(DIR, n);
        try { return { n, file, at: fs.statSync(file).mtimeMs }; } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.at - a.at)
      .slice(0, max);
    const out = [];
    for (const f of files) {
      let j = null;
      try { j = JSON.parse(fs.readFileSync(f.file, 'utf8')); } catch { /* ignore */ }
      if (!j) continue;
      out.push({
        id: j.id, at: j.at, bytes: fs.statSync(f.file).size,
        model: j.payload?.model || '',
        messages: j.payload?.messages?.length || 0,
        tools: j.payload?.tools?.length || 0,
        stats: j.stats || {},
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function getReplay(id) {
  ensure();
  try {
    return JSON.parse(fs.readFileSync(path.join(DIR, nameOf(id)), 'utf8'));
  } catch {
    throw new Error('重放记录不存在：' + id);
  }
}

async function post(baseUrl, payload, timeoutMs = 600000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const started = Date.now();
  try {
    const cfg = loadConfig();
    const r = await fetch(String(baseUrl).replace(/\/+$/, '') + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (cfg.apiKey || '') },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* SSE/非 JSON */ }
    return {
      status: r.status,
      ok: r.ok,
      elapsedMs: Date.now() - started,
      text: text.slice(0, 8000),
      usage: json?.usage || null,
      content: json?.choices?.[0]?.message?.content || '',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function replay(id, baseUrl) {
  const rec = getReplay(id);
  return { id, payload: rec.payload, result: await post(baseUrl, rec.payload) };
}

export async function compareReplay(idA, idB, baseUrl) {
  const a = getReplay(idA);
  const b = getReplay(idB);
  const ra = await post(baseUrl, a.payload);
  const rb = await post(baseUrl, b.payload);
  return {
    a: { id: idA, model: a.payload.model, ...ra },
    b: { id: idB, model: b.payload.model, ...rb },
    delta: {
      elapsedMs: rb.elapsedMs - ra.elapsedMs,
      completionTokens: (rb.usage?.completion_tokens || 0) - (ra.usage?.completion_tokens || 0),
    },
  };
}
