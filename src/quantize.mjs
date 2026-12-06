// N9 一键量化：调用内置 llama-quantize.exe，把 f16/bf16 GGUF 压成 Q4_K_M/Q5_K_M/Q8_0。
// 进度不伪造：量化过程中只显示真实输出行；完成后再按输出文件大小给结果。

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { loadConfig, expandHome } from './settings.mjs';
import { detectRuntime, readGgufMeta } from './runtime.mjs';
import { importPath } from './importer.mjs';
import { allowedRoots, insideAny, freeGB } from './download.mjs';

let job = null;
let quantProc = null;

function quantizeExe(cfg) {
  try {
    const rt = detectRuntime(cfg, false);
    const dir = rt?.exe ? path.dirname(rt.exe) : '';
    const exe = path.join(dir, 'llama-quantize.exe');
    if (fs.existsSync(exe)) return exe;
  } catch { /* ignore */ }
  return '';
}

export function quantizeStatus() {
  const cfg = loadConfig();
  const exe = quantizeExe(cfg);
  return {
    available: Boolean(exe),
    exe,
    quantTypes: ['Q4_K_M', 'Q5_K_M', 'Q8_0', 'Q4_K_S', 'Q5_K_S', 'Q6_K'],
    job: job ? { ...job } : null,
  };
}

function quantTagOf(file) {
  const m = path.basename(String(file || '').toUpperCase()).match(/(?:^|[._-])(IQ?[2-8][A-Z0-9_]*|Q[2-8][A-Z0-9_]*|F16|BF16|FP16|FP32)(?:[._-]|$)/);
  return m ? m[1] : '';
}

function validInput(cfg, file) {
  const p = path.resolve(expandHome(String(file || '').trim()));
  if (!p) throw new Error('请选择输入 GGUF');
  if (!/\.gguf$/i.test(p)) throw new Error('输入必须是 .gguf 文件');
  // P1：不允许 Agent 拿任意绝对路径做量化输入/输出，只能操作已托管模型目录。
  if (!insideAny(allowedRoots(cfg), p)) throw new Error('拒绝访问模型目录之外的输入路径：' + p);
  let st;
  try { st = fs.statSync(p); } catch { throw new Error('输入文件不存在：' + p); }
  if (!st.isFile() || st.size <= 0) throw new Error('输入文件为空或不是文件');
  const meta = readGgufMeta(p);
  return {
    path: p,
    size: st.size,
    tag: quantTagOf(p),
    fileType: Number(meta.fileType) || 0,
    fileTypeName: String(meta.fileTypeName || ''),
  };
}

function dropQuantOutput() {
  if (!job?.output) return;
  try {
    const st = fs.statSync(job.output);
    if (st.isFile()) {
      job.removedBytes = st.size;
      job.removedFiles = 1;
      fs.rmSync(job.output, { force: true });
    }
  } catch {
    job.removedBytes = 0;
    job.removedFiles = 0;
  }
}

export function startQuantize(opts = {}) {
  const cfg = loadConfig();
  const exe = quantizeExe(cfg);
  if (!exe) throw new Error('当前运行时没有 llama-quantize.exe；请先切换到内置 CPU/Vulkan 运行时');
  if (job && job.status === 'running') throw new Error('已有量化任务在运行');
  const input = validInput(cfg, opts.input);
  const type = String(opts.type || 'Q4_K_M').toUpperCase();
  if (!quantizeStatus().quantTypes.includes(type)) throw new Error('不支持的量化类型：' + type);
  // BUG-10：先看 GGUF 的 general.file_type；只允许 F32/F16/BF16 作为输入。
  if (input.fileType && ![0, 1, 27].includes(input.fileType)) {
    throw new Error(`该模型已是 ${input.fileTypeName || ('file_type=' + input.fileType)}，无需再量化`);
  }
  if (input.tag && input.tag.replace(/^IQ/, 'Q').startsWith(type.replace(/^IQ/, 'Q'))) {
    throw new Error(`输入看起来已经是 ${input.tag}，不再重复量化成 ${type}`);
  }
  const output = path.resolve(expandHome(String(opts.output || '').trim()) || input.path.replace(/\.gguf$/i, `-${type}.gguf`));
  if (output === input.path) throw new Error('输出路径不能覆盖输入文件');
  if (!insideAny(allowedRoots(cfg), output)) throw new Error('拒绝把量化输出写到模型目录之外：' + output);
  if (fs.existsSync(output) && !opts.force) throw new Error('输出文件已存在：' + output);
  // 量化期间的临时文件可能接近输入体积；Q8/大模型至少要留出 2 倍空间。
  const free = freeGB(path.dirname(output));
  const needGB = Math.max(2, input.size / 1073741824 * 2);
  if (free !== null && free < needGB) throw new Error(`磁盘空间不足：输出目录只剩 ${free}GB，预计至少需要 ${Math.round(needGB)}GB`);
  const args = [input.path, output, type, String(Math.max(1, Math.min(8, Number(opts.threads) || 4)))];
  job = {
    status: 'running', input: input.path, output, type, exe,
    startedAt: new Date().toISOString(), elapsedMs: 0, percent: null, lastLine: '',
    error: '', log: [], outputBytes: 0, inputBytes: input.size, inputQuant: input.tag, diskFreeGB: free,
  };
  const child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  quantProc = child;
  const onLine = (line) => {
    const s = String(line || '').trim();
    if (!s || !job) return;
    job.lastLine = s.slice(0, 240);
    job.log.push(s.slice(0, 240));
    if (job.log.length > 80) job.log.shift();
    job.elapsedMs = Date.now() - new Date(job.startedAt).getTime();
    try { if (fs.existsSync(output)) job.outputBytes = fs.statSync(output).size; } catch { /* ignore */ }
  };
  child.stdout.on('data', (b) => b.toString().split(/\r?\n/).filter(Boolean).forEach(onLine));
  child.stderr.on('data', (b) => b.toString().split(/\r?\n/).filter(Boolean).forEach(onLine));
  child.on('error', (e) => {
    if (!job) return;
    quantProc = null;
    dropQuantOutput();
    job.status = 'error'; job.error = e.message; job.elapsedMs = Date.now() - new Date(job.startedAt).getTime();
  });
  child.on('close', (code) => {
    if (!job) return;
    quantProc = null;
    job.elapsedMs = Date.now() - new Date(job.startedAt).getTime();
    if (job.cancelRequested) {
      dropQuantOutput();
      job.status = 'cancelled'; job.percent = null; job.error = '';
      return;
    }
    if (code !== 0) {
      dropQuantOutput();
      job.status = 'error'; job.error = 'llama-quantize 退出码 ' + code; return;
    }
    try {
      const st = fs.statSync(output);
      job.outputBytes = st.size;
      job.status = 'done';
      job.percent = 100;
      try {
        const added = importPath(loadConfig(), output);
        job.imported = added;
      } catch (e) { job.importError = e.message; }
    } catch (e) {
      job.status = 'error'; job.error = '输出文件不存在：' + e.message;
    }
  });
  return { ...job };
}

export function cancelQuantize() {
  if (!job || job.status !== 'running') return { ...(job || {}), status: job?.status || 'idle' };
  job.cancelRequested = true;
  const pid = quantProc?.pid;
  try {
    if (pid) {
      const killer = spawn('taskkill.exe', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.on('error', () => { try { quantProc?.kill(); } catch { /* ignore */ } });
    } else {
      try { quantProc?.kill(); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return { ...job };
}
