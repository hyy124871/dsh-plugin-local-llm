// N7 本地 RAG：目录索引 + 关键词/轻量 TF-IDF 检索。
// 不依赖 embedding 模型也能用；有 /v1/embeddings 时后续可替换成向量检索。
// 索引落在 ~/.dsh/local-llm/rag/index.json，单条 800 字、重叠 100 字。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDir, loadConfig, expandHome, writeJsonAtomicSync } from './settings.mjs';

const RAG_DIR = path.join(DATA_DIR, 'rag');
const INDEX_FILE = path.join(RAG_DIR, 'index.json');
const MAX_CHUNKS = 10000;
const TOPK_VECTOR = 32;
const TEXT_EXT = /\.(md|markdown|txt|json|js|mjs|cjs|ts|tsx|jsx|py|java|go|rs|c|h|cpp|hpp|css|html|yml|yaml|toml|ini|log|csv)$/i;
const SKIP_DIR = /(^|[/\\])(node_modules|\.git|dist|build|out|target|__pycache__|\.venv|venv)([/\\]|$)/i;

let cache = null;
let cacheAt = 0;

function readIndex() {
  try {
    const st = fs.statSync(INDEX_FILE);
    if (cache && cacheAt === st.mtimeMs) return cache;
    const data = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
    if (!data || !Array.isArray(data.chunks)) return { updatedAt: '', root: '', chunks: [], inverted: {} };
    cache = data;
    cacheAt = st.mtimeMs;
    return data;
  } catch {
    return { updatedAt: '', root: '', chunks: [], inverted: {} };
  }
}

function walk(dir, out, limit) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (out.length >= limit) return;
    const full = path.join(dir, e.name);
    if (SKIP_DIR.test(full)) continue;
    if (e.isDirectory()) walk(full, out, limit);
    else if (e.isFile() && TEXT_EXT.test(e.name)) {
      try {
        const st = fs.statSync(full);
        if (st.size > 0 && st.size <= 2 * 1024 * 1024) out.push({ file: full, size: st.size, mtimeMs: st.mtimeMs });
      } catch { /* ignore */ }
    }
  }
}

function chunkText(text, size = 800, overlap = 100) {
  const out = [];
  const clean = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!clean.trim()) return out;
  const step = Math.max(1, size - overlap);
  let i = 0;
  while (i < clean.length && out.length < 4096) {
    out.push({ text: clean.slice(i, i + size), offset: i });
    i += step;
  }
  return out;
}

function tokensOf(text) {
  const s = String(text || '').toLowerCase();
  const words = s.match(/[a-z0-9_]{2,}/g) || [];
  const cjk = s.match(/[\u4e00-\u9fff]/g) || [];
  const grams = [];
  for (let i = 0; i < cjk.length; i += 1) {
    grams.push(cjk[i]);
    if (i + 1 < cjk.length) grams.push(cjk[i] + cjk[i + 1]);
  }
  return [...words, ...grams];
}

function termFreq(tokens) {
  const map = new Map();
  for (const t of tokens) map.set(t, (map.get(t) || 0) + 1);
  return map;
}

export function ragStatus() {
  const idx = readIndex();
  const names = [];
  const seen = new Set();
  for (const c of idx.chunks) {
    if (!seen.has(c.file)) { seen.add(c.file); names.push(c.file); }
    if (names.length >= 80) break;
  }
  let indexBytes = 0;
  try { indexBytes = fs.statSync(INDEX_FILE).size; } catch { /* ignore */ }
  return {
    available: true,
    root: idx.root || '',
    updatedAt: idx.updatedAt || '',
    chunks: idx.chunks.length,
    files: idx.files || new Set(idx.chunks.map((c) => c.file)).size,
    filesTotal: idx.filesTotal || idx.files || 0,
    filesList: names,
    // 构建时算好，轻量快照不再对 1 万 chunk 做 reduce。
    sizeBytes: Number(idx.sizeBytes) || 0,
    indexBytes,
    embedding: false,
    truncated: Boolean(idx.truncated),
    maxChunks: MAX_CHUNKS,
    elapsedMs: Number(idx.elapsedMs) || 0,
  };
}

export function buildRagIndex(opts = {}) {
  const startedAt = Date.now();
  const cfg = loadConfig();
  const root = expandHome(String(opts.dir || cfg.rag?.dir || '').trim());
  if (!root) throw new Error('RAG 需要指定一个目录');
  let st;
  try { st = fs.statSync(root); } catch { throw new Error('目录不存在：' + root); }
  if (!st.isDirectory()) throw new Error('RAG 路径必须是目录');
  const maxFiles = Math.max(10, Math.min(2000, Number(opts.maxFiles) || 400));
  const files = [];
  walk(root, files, maxFiles);
  const allChunks = [];
  const idf = new Map();
  for (const f of files) {
    let text = '';
    try { text = fs.readFileSync(f.file, 'utf8'); } catch { continue; }
    if (!text.trim()) continue;
    const clean = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    const rel = path.relative(root, f.file).split(path.sep).join('/');
    chunkText(clean, Number(opts.chunkChars) || 800, Number(opts.overlapChars) || 100).forEach((part, i) => {
      const tf = termFreq(tokensOf(part.text));
      // P1：行号直接由 chunk 的字符 offset 算，不再用 text.indexOf(part) 的 O(n²) 扫描。
      const line = clean.slice(0, part.offset).split('\n').length;
      const id = crypto.createHash('sha1').update(rel + '#' + i).digest('hex').slice(0, 12);
      allChunks.push({ id, file: rel, line, text: part.text, tf: Object.fromEntries(tf) });
      for (const k of tf.keys()) idf.set(k, (idf.get(k) || 0) + 1);
    });
  }
  const truncated = allChunks.length > MAX_CHUNKS;
  const chunks = allChunks.slice(0, MAX_CHUNKS);
  const total = Math.max(1, chunks.length);
  const inverted = {};
  let sizeBytes = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    const c = chunks[i];
    const entries = [];
    let norm = 0;
    for (const [k, n] of Object.entries(c.tf || {})) {
      const w = Math.round((1 + Math.log(n)) * Math.log(1 + total / (1 + (idf.get(k) || 1))) * 1000) / 1000;
      norm += w * w;
      entries.push([k, w]);
      (inverted[k] || (inverted[k] = [])).push(i);
    }
    // 只保留权重最高的 32 个词，norm 仍按全量算；检索是近似点积，索引体积明显下降。
    c.vector = Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, TOPK_VECTOR));
    c.norm = Math.sqrt(norm);
    c.sizeBytes = String(c.text || '').length;
    sizeBytes += c.sizeBytes;
    delete c.tf;
  }
  const data = {
    updatedAt: new Date().toISOString(),
    root,
    files: new Set(chunks.map((c) => c.file)).size,
    filesTotal: files.length,
    chunks,
    sizeBytes,
    // P1：倒排表让检索只碰命中词对应的片段，不再遍历全部 vector。
    inverted,
    truncated,
    maxChunks: MAX_CHUNKS,
    elapsedMs: Date.now() - startedAt,
    note: 'TF-IDF（本地关键词）索引；没有使用 embedding，离线可用。' + (truncated ? ` 片段超过 ${MAX_CHUNKS}，仅保留前 ${MAX_CHUNKS}。` : ''),
  };
  ensureDir(RAG_DIR);
  writeJsonAtomicSync(INDEX_FILE, data);
  cache = null;
  cacheAt = 0;
  return ragStatus();
}

export function retrieve(query, k = 4) {
  const idx = readIndex();
  if (!idx.chunks.length) return [];
  const qTokens = termFreq(tokensOf(query));
  const qNorm = Math.sqrt([...qTokens.values()].reduce((s, n) => s + n * n, 0)) || 1;
  // 先用倒排取候选；旧索引没有 inverted 时退回全量，保持兼容。
  let candidateIds = null;
  if (idx.inverted && typeof idx.inverted === 'object') {
    const set = new Set();
    for (const t of qTokens.keys()) {
      const ids = idx.inverted[t];
      if (Array.isArray(ids)) for (const id of ids) set.add(id);
    }
    candidateIds = [...set];
    if (!candidateIds.length) return [];
  }
  const candidates = candidateIds ? candidateIds.map((i) => idx.chunks[i]).filter(Boolean) : idx.chunks;
  const scored = [];
  for (const c of candidates) {
    let dot = 0;
    let norm = Number(c.norm) || 0;
    if (!norm) {
      for (const n of Object.values(c.vector || {})) norm += n * n;
      norm = Math.sqrt(norm);
    }
    for (const [t, n] of qTokens) {
      const w = c.vector?.[t];
      if (w) dot += w * n;
    }
    if (!dot) continue;
    scored.push({ ...c, score: dot / ((norm || 1) * qNorm) });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, Math.max(1, Math.min(12, Number(k) || 4)));
}

export function ragPrompt(query, k = 4, maxChars = 2400) {
  const hits = retrieve(query, k);
  if (!hits.length) return { text: '', hits: [] };
  let body = '';
  for (let i = 0; i < hits.length; i += 1) {
    const h = hits[i];
    const part = `[片段 ${i + 1} | ${h.file}:${h.line}]\n${h.text}`;
    if (body.length + part.length > maxChars) break;
    body += (body ? '\n\n' : '') + part;
  }
  return {
    hits: hits.map(({ text, ...rest }) => ({ ...rest, preview: text.slice(0, 120) })),
    text: body ? '只能依据下面这些本机资料片段回答；片段里没有的信息就说“资料里没有”，不要编造。\n\n' + body : '',
  };
}

export function clearRagIndex() {
  ensureDir(RAG_DIR);
  fs.rmSync(INDEX_FILE, { force: true });
  cache = null;
  cacheAt = 0;
  return ragStatus();
}
