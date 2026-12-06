// N8 Repo Map：轻量正则提取符号，不引 AST 依赖。
// 只在代码类请求时注入；按引用次数与最近修改时间排序，按字符预算裁切。
// P0：按文件 mtime/size 指纹缓存到 ~/.dsh/local-llm/repomap-cache.json，
// 一次读取 + 标识符倒排计数，不再对每个符号做全文正则扫描。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDir } from './settings.mjs';

const CODE_EXT = /\.(js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|c|h|cpp|hpp|cs|rb|php|swift|kt)$/i;
const SKIP = /(^|[/\\])(node_modules|\.git|dist|build|out|target|__pycache__|\.venv|venv)([/\\]|$)/i;
const CACHE_FILE = path.join(DATA_DIR, 'repomap-cache.json');
const MAX_FILE_BYTES = 256 * 1024;
const CACHE_VERSION = 2;

function loadCache() {
  try {
    const data = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    if (data && data.version === CACHE_VERSION && data.roots && typeof data.roots === 'object') return data;
  } catch { /* ignore */ }
  return { version: CACHE_VERSION, roots: {} };
}

function saveCache(cache) {
  try {
    ensureDir(path.dirname(CACHE_FILE));
    const tmp = CACHE_FILE + '.tmp-' + Math.random().toString(36).slice(2, 6);
    fs.writeFileSync(tmp, JSON.stringify(cache), 'utf8');
    fs.renameSync(tmp, CACHE_FILE);
  } catch { /* 缓存失败不能影响请求 */ }
}

function walk(dir, out, limit) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (out.length >= limit) return;
    const full = path.join(dir, e.name);
    if (SKIP.test(full)) continue;
    if (e.isDirectory()) walk(full, out, limit);
    else if (e.isFile() && CODE_EXT.test(e.name)) {
      try {
        const st = fs.statSync(full);
        if (st.size > 0 && st.size <= MAX_FILE_BYTES) out.push({ file: full, size: st.size, mtimeMs: st.mtimeMs });
      } catch { /* ignore */ }
    }
  }
}

function symbolsOf(text) {
  const out = [];
  const patterns = [
    /^\s*export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm,
    /^\s*export\s+(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/gm,
    /^\s*export\s+const\s+([A-Za-z_$][\w$]*)\s*=/gm,
    /^\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm,
    /^\s*class\s+([A-Za-z_$][\w$]*)/gm,
    /^\s*def\s+([A-Za-z_][\w]*)/gm,
    /^\s*func\s+([A-Za-z_][\w]*)/gm,
    /^\s*(?:pub\s+)?fn\s+([A-Za-z_][\w]*)/gm,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(text))) {
      if (m[1] && !['if', 'for', 'while', 'switch', 'return', 'function'].includes(m[1])) out.push(m[1]);
    }
  }
  return [...new Set(out)].slice(0, 40);
}

function identifiersOf(text) {
  const map = new Map();
  const re = /[A-Za-z_$][\w$]{1,}/g;
  let m;
  while ((m = re.exec(text))) {
    const id = m[0];
    map.set(id, (map.get(id) || 0) + 1);
  }
  return map;
}

function fingerprint(files, dir) {
  const s = files.map((f) => `${path.relative(dir, f.file)}|${f.size}|${Math.floor(f.mtimeMs)}`).join('\n');
  return crypto.createHash('sha1').update(s).digest('hex');
}

export function buildRepoMap(root, opts = {}) {
  const raw = String(root || '').trim();
  if (!raw) throw new Error('Repo Map 需要目录');
  const dir = path.resolve(raw);
  let st;
  try { st = fs.statSync(dir); } catch { throw new Error('目录不存在：' + dir); }
  if (!st.isDirectory()) throw new Error('Repo Map 路径必须是目录');
  const limit = Math.max(20, Math.min(3000, Number(opts.maxFiles) || 800));
  const files = [];
  walk(dir, files, limit);
  const fp = fingerprint(files, dir);
  const cache = loadCache();
  const hit = cache.roots[dir];
  if (hit && hit.fingerprint === fp && Array.isArray(hit.map?.rows)) {
    return { ...hit.map, cached: true };
  }

  const rows = [];
  const fileFreqs = [];
  for (const f of files) {
    let text = '';
    try { text = fs.readFileSync(f.file, 'utf8'); } catch { continue; }
    const syms = symbolsOf(text);
    fileFreqs.push(identifiersOf(text));
    if (!syms.length) continue;
    rows.push({
      file: path.relative(dir, f.file).split(path.sep).join('/'),
      symbols: syms,
      mtimeMs: f.mtimeMs,
      size: f.size,
    });
  }

  // 一次扫描得到的标识符频次做全局计数，再减掉声明处自身的一次出现。
  const total = new Map();
  for (const freq of fileFreqs) {
    for (const [k, n] of freq) total.set(k, (total.get(k) || 0) + n);
  }
  const counts = new Map();
  for (const r of rows) {
    for (const s of r.symbols) counts.set(s, Math.max(0, (total.get(s) || 0) - 1));
  }
  rows.sort((a, b) => {
    const ar = a.symbols.reduce((s, x) => s + (counts.get(x) || 0), 0);
    const br = b.symbols.reduce((s, x) => s + (counts.get(x) || 0), 0);
    return br - ar || b.mtimeMs - a.mtimeMs;
  });
  const map = { root: dir, files: rows.length, rows: rows.slice(0, 120), counts: Object.fromEntries(counts), cached: false };
  const next = {
    version: CACHE_VERSION,
    roots: { ...cache.roots, [dir]: { fingerprint: fp, at: new Date().toISOString(), map } },
  };
  // 只保留最近 8 个根目录，避免长期切换仓库把缓存文件撑大。
  const keys = Object.keys(next.roots).sort((a, b) => String(next.roots[b].at).localeCompare(String(next.roots[a].at)));
  for (const k of keys.slice(8)) delete next.roots[k];
  saveCache(next);
  return map;
}

export function repoMapPrompt(root, maxChars = 1800) {
  const map = buildRepoMap(root, { maxFiles: 600 });
  let text = '项目符号地图（只列文件与导出/定义符号；不要凭记忆猜不存在的文件）：\n';
  for (const row of map.rows) {
    const line = `- ${row.file}: ${row.symbols.join(', ')}`;
    if (text.length + line.length > maxChars) break;
    text += line + '\n';
  }
  return { text: map.rows.length ? text : '', map };
}

/** 给设置页一个不注入 prompt 的统计入口。 */
export function repoMapStatus(root) {
  try { return buildRepoMap(root); } catch (e) { return { root: String(root || ''), error: e.message, rows: [], files: 0 }; }
}
