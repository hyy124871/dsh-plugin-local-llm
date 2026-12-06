// N10 导入 Ollama / LM Studio 已有模型：不复制大文件，优先用硬链接或直接引用原路径。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDir, loadConfig, patchConfig } from './settings.mjs';
import { inspectPath, importPath } from './importer.mjs';

const OLLAMA = path.join(os.homedir(), '.ollama', 'models');
const LMSTUDIO = path.join(os.homedir(), '.lmstudio', 'models');
const LINKS = path.join(DATA_DIR, 'external-links');
let scanCache = { at: 0, value: null };

function isGgufMagic(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(4);
    fs.readSync(fd, b, 0, 4, 0);
    fs.closeSync(fd);
    return b.toString('ascii') === 'GGUF';
  } catch {
    return false;
  }
}

function scanOllama() {
  const out = [];
  const manifests = path.join(OLLAMA, 'manifests');
  const blobs = path.join(OLLAMA, 'blobs');
  const files = [];
  const walk = (dir, depth) => {
    if (depth > 6) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile()) files.push(full);
    }
  };
  walk(manifests, 0);
  for (const full of files) {
    let j = null;
    try { j = JSON.parse(fs.readFileSync(full, 'utf8')); } catch { continue; }
    const layer = Array.isArray(j.layers) ? j.layers.find((x) => String(x.mediaType || '').includes('image.model')) : null;
    if (!layer?.digest) continue;
    const blob = path.join(blobs, String(layer.digest).replace(':', '-'));
    if (!fs.existsSync(blob) || !isGgufMagic(blob)) continue;
    const rel = path.relative(manifests, full).split(path.sep);
    const name = rel.slice(0, -1).join('/') || path.basename(full);
    out.push({ source: 'ollama', name, blob, bytes: layer.size || 0, manifest: full });
  }
  return out;
}

function scanLmStudio() {
  const out = [];
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (/\.gguf$/i.test(e.name) && !/mmproj|imatrix|mtp|dspark|projector/i.test(e.name) && isGgufMagic(full)) {
        let bytes = 0;
        try { bytes = fs.statSync(full).size; } catch { /* ignore */ }
        out.push({ source: 'lmstudio', name: path.basename(e.name, '.gguf'), path: full, bytes });
      }
    }
  };
  walk(LMSTUDIO, 0);
  return out;
}

export function scanExternal(force = false) {
  // P2：Ollama manifests 可能几千个文件，60 秒内复用扫描结果。
  if (!force && scanCache.value && Date.now() - scanCache.at < 60000) return scanCache.value;
  const value = { ollama: scanOllama(), lmstudio: scanLmStudio(), roots: { ollama: OLLAMA, lmstudio: LMSTUDIO } };
  scanCache = { at: Date.now(), value };
  return value;
}

/** 把 Ollama blob 链接成 .gguf；同盘硬链接，跨盘复制则拒绝。 */
function materialize(entry) {
  if (entry.path) return entry.path;
  ensureDir(LINKS);
  const base = String(entry.name).replace(/[^\w.\-]+/g, '_').slice(0, 72);
  // P2：中文模型名会被替换成下划线；加 4 位哈希避免不同模型硬链接到同一个文件名。
  const hash = crypto.createHash('sha1').update(String(entry.name)).digest('hex').slice(0, 4);
  const target = path.join(LINKS, `${base}-${hash}.gguf`);
  if (fs.existsSync(target)) return target;
  try {
    fs.linkSync(entry.blob, target);
    return target;
  } catch (e) {
    throw new Error('Ollama 模型在另一个磁盘，无法硬链接；请用 LM Studio 目录或手动复制：' + e.message);
  }
}

export function importExternal(entries = []) {
  const cfg = loadConfig();
  const imported = [];
  const errors = [];
  for (const entry of entries.slice(0, 40)) {
    try {
      const file = materialize(entry);
      const record = importPath(cfg, file);
      imported.push({ name: entry.name, file, record });
    } catch (e) {
      errors.push({ name: entry.name, error: e.message });
    }
  }
  return { imported, errors, count: imported.length };
}

export function externalStatus() {
  try {
    const cfg = loadConfig();
    return {
      ollamaDir: OLLAMA,
      lmstudioDir: LMSTUDIO,
      ollamaExists: fs.existsSync(OLLAMA),
      lmstudioExists: fs.existsSync(LMSTUDIO),
      imported: (cfg.importedModels || []).length,
    };
  } catch {
    return { ollamaDir: OLLAMA, lmstudioDir: LMSTUDIO, ollamaExists: false, lmstudioExists: false, imported: 0 };
  }
}
