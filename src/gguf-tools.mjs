// 5.3 GGUF 分片 / 合并：调用运行时自带的 llama-gguf-split。
// 只操作用户已托管模型目录，输入/输出都做白名单校验；进度来自真实 stdout/stderr。

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { loadConfig, expandHome } from './settings.mjs';
import { detectRuntime } from './runtime.mjs';
import { allowedRoots, insideAny, freeGB } from './download.mjs';

let job = null;
let proc = null;
let seq = 0;

function bin(cfg) {
  try {
    const rt = detectRuntime(cfg, false);
    if (!rt?.exe) return '';
    const p = path.join(path.dirname(rt.exe), 'llama-gguf-split.exe');
    return fs.existsSync(p) ? p : '';
  } catch {
    return '';
  }
}

function validate(cfg, file, suffix = '.gguf') {
  const p = path.resolve(expandHome(String(file || '').trim()));
  if (!p) throw new Error('请选择 GGUF 文件');
  if (!new RegExp(suffix.replace('.', '\\.') + '$', 'i').test(p)) throw new Error('文件必须是 ' + suffix);
  if (!insideAny(allowedRoots(cfg), p)) throw new Error('拒绝操作模型目录之外的文件：' + p);
  let st;
  try { st = fs.statSync(p); } catch { throw new Error('文件不存在：' + p); }
  if (!st.isFile() || st.size <= 0) throw new Error('文件为空');
  return { path: p, size: st.size };
}

function productFiles(output, mode) {
  try {
    if (mode === 'merge') {
      const st = fs.statSync(output);
      return [{ path: output, bytes: st.size }];
    }
    const dir = path.dirname(output);
    const prefix = path.basename(output) + '-';
    return fs.readdirSync(dir)
      .filter((n) => n.startsWith(prefix) && /\.gguf$/i.test(n))
      .map((n) => {
        const p = path.join(dir, n);
        return { path: p, bytes: fs.statSync(p).size };
      });
  } catch {
    return [];
  }
}

function cleanupProducts(job) {
  if (!job?.cleanupMode) return { removed: 0, bytes: 0 };
  let removed = 0;
  let bytes = 0;
  const targets = productFiles(job.output, job.cleanupMode);
  for (const f of targets) {
    try { fs.rmSync(f.path, { force: true }); removed += 1; bytes += f.bytes; } catch { /* ignore */ }
  }
  return { removed, bytes };
}

export function ggufStatus() {
  const cfg = loadConfig();
  const exe = bin(cfg);
  return { available: Boolean(exe), exe, job: job ? { ...job } : null };
}

function run(exe, args, meta) {
  if (job && job.status === 'running') throw new Error('已有 GGUF 任务在运行');
  job = {
    id: 'gguf-' + (++seq) + '-' + Date.now().toString(36),
    status: 'running',
    mode: meta.mode,
    input: meta.input,
    output: meta.output,
    cleanupMode: meta.mode,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    elapsedMs: 0,
    lastLine: '',
    log: [],
    error: '',
    products: [],
    removedBytes: 0,
    removedFiles: 0,
  };
  const child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  proc = child;
  const onLine = (line) => {
    const s = String(line || '').trim();
    if (!s || !job) return;
    job.lastLine = s.slice(0, 240);
    job.log.push(s.slice(0, 240));
    if (job.log.length > 80) job.log.shift();
    job.elapsedMs = Date.now() - new Date(job.startedAt).getTime();
  };
  child.stdout.on('data', (b) => b.toString().split(/\r?\n/).filter(Boolean).forEach(onLine));
  child.stderr.on('data', (b) => b.toString().split(/\r?\n/).filter(Boolean).forEach(onLine));
  child.on('error', (e) => {
    if (!job) return;
    proc = null;
    const cleaned = cleanupProducts(job);
    job.removedFiles = cleaned.removed;
    job.removedBytes = cleaned.bytes;
    job.status = 'error';
    job.error = e.message;
    job.finishedAt = new Date().toISOString();
  });
  child.on('close', (code) => {
    if (!job) return;
    proc = null;
    job.elapsedMs = Date.now() - new Date(job.startedAt).getTime();
    job.finishedAt = new Date().toISOString();
    if (job.cancelRequested) {
      const cleaned = cleanupProducts(job);
      job.removedFiles = cleaned.removed;
      job.removedBytes = cleaned.bytes;
      job.status = 'cancelled';
      return;
    }
    if (code !== 0) {
      const cleaned = cleanupProducts(job);
      job.removedFiles = cleaned.removed;
      job.removedBytes = cleaned.bytes;
      job.status = 'error';
      job.error = 'llama-gguf-split 退出码 ' + code;
      return;
    }
    job.products = productFiles(job.output, job.mode);
    job.status = 'done';
  });
  return { ...job };
}

export function splitGguf(opts = {}) {
  const cfg = loadConfig();
  const exe = bin(cfg);
  if (!exe) throw new Error('当前运行时不带 llama-gguf-split.exe');
  const input = validate(cfg, opts.input);
  const output = path.resolve(expandHome(String(opts.output || input.path.replace(/\.gguf$/i, '-split'))));
  if (!insideAny(allowedRoots(cfg), output)) throw new Error('拒绝把分片输出写到模型目录之外');
  if (!opts.force) {
    const dir = path.dirname(output);
    const prefix = path.basename(output) + '-';
    let exists = fs.existsSync(output);
    try { exists = exists || fs.readdirSync(dir).some((n) => n.startsWith(prefix) && /\.gguf$/i.test(n)); } catch { /* ignore */ }
    if (exists) throw new Error('输出前缀已存在分片：' + output + '；先删除或传 force=true');
  }
  const maxSize = String(opts.maxSize || '4G').toUpperCase();
  if (!/^\d+(?:\.\d+)?(?:M|G)$/.test(maxSize)) throw new Error('每片大小必须形如 4G / 2048M');
  const free = freeGB(path.dirname(output));
  const need = input.size / 1073741824 * 1.2;
  if (free !== null && free < need) throw new Error(`磁盘空间不足：只剩 ${free}GB，至少需要 ${Math.ceil(need)}GB`);
  return run(exe, ['--split', '--split-max-size', maxSize, input.path, output], { mode: 'split', input: input.path, output });
}

export function mergeGguf(opts = {}) {
  const cfg = loadConfig();
  const exe = bin(cfg);
  if (!exe) throw new Error('当前运行时不带 llama-gguf-split.exe');
  const input = validate(cfg, opts.input);
  const shard = path.basename(input.path).match(/^(.*)-(\d{5})-of-(\d{5})\.gguf$/i);
  if (!shard) throw new Error('合并输入必须是 -00001-of-0000N.gguf 分片，不能是单文件');
  const base = shard[1];
  const total = Number(shard[3]);
  if (!Number.isFinite(total) || total < 2 || total > 99999) throw new Error('分片数量不合法：' + shard[3]);
  const dir = path.dirname(input.path);
  const shardPaths = [];
  let totalBytes = 0;
  for (let i = 1; i <= total; i += 1) {
    const p = path.join(dir, `${base}-${String(i).padStart(5, '0')}-of-${String(total).padStart(5, '0')}.gguf`);
    let st;
    try { st = fs.statSync(p); } catch { throw new Error('分片不连续，缺少：' + p); }
    if (!st.isFile() || st.size <= 0) throw new Error('分片为空：' + p);
    shardPaths.push(p);
    totalBytes += st.size;
  }
  const output = path.resolve(expandHome(String(opts.output || '').trim() || path.join(dir, base + '-merged.gguf')));
  if (!insideAny(allowedRoots(cfg), output)) throw new Error('拒绝把合并输出写到模型目录之外');
  if (shardPaths.includes(output)) throw new Error('输出不能覆盖输入分片');
  if (fs.existsSync(output) && !opts.force) throw new Error('输出已存在：' + output);
  const free = freeGB(path.dirname(output));
  const needGB = totalBytes / 1073741824 * 1.05;
  if (free !== null && free < needGB) throw new Error(`磁盘空间不足：只剩 ${free}GB，合并至少需要 ${Math.ceil(needGB)}GB`);
  return run(exe, ['--merge', shardPaths[0], output], {
    mode: 'merge',
    input: shardPaths[0],
    output,
    shardCount: total,
    inputBytes: totalBytes,
  });
}

export function cancelGguf() {
  if (!job || job.status !== 'running') return { ...(job || { status: 'idle' }) };
  job.cancelRequested = true;
  try {
    if (proc?.pid && process.platform === 'win32') {
      const k = spawn('taskkill.exe', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      k.on('error', () => { try { proc?.kill(); } catch { /* ignore */ } });
    } else {
      try { proc?.kill(); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return { ...job };
}
