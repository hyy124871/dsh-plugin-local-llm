// GGUF 下载：自动/魔搭/hf-mirror/HF 官方多源回退，断点续传，分片并发。
// 文件清单不写死：先查 HuggingFace tree API，再按量化目录/文件名匹配，
// 仓库里换分片数量也不会下错。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ensureDir, expandHome, patchConfig, DATA_DIR, writeJsonAtomicSync, loadConfig } from './settings.mjs';
import { scanImported, removeImported } from './importer.mjs';
import { modelContextLength, readModelMeta } from './runtime.mjs';
import { capabilitiesFor } from './capabilities.mjs';

const HF_APIS = ['https://hf-mirror.com/api/models', 'https://aifasthub.com/api/models', 'https://huggingface.co/api/models'];
const TREE_TTL = 15 * 60 * 1000;
const treeCache = new Map();
const jobs = new Map();
const JOBS_FILE = path.join(DATA_DIR, 'downloads.json');

function downloadLimitBytes(cfg) {
  const d = cfg.download || {};
  const mbps = Number(d.maxMBps) || 0;
  if (mbps <= 0) return 0;
  if (d.nightUnlimited) {
    const h = new Date().getHours();
    if (h >= 22 || h < 8) return 0;
  }
  return Math.max(64 * 1024, mbps * 1048576);
}

export const SOURCES = [
  { id: 'auto', label: '自动（推荐）', hint: '按 hf-mirror → AIFastHub → 魔搭 → HF 官方顺序自动回退' },
  { id: 'hf-mirror', label: 'hf-mirror（国内镜像）', base: 'https://hf-mirror.com', hint: '国内最稳，推荐' },
  { id: 'aifasthub', label: 'AIFastHub（国内镜像）', base: 'https://aifasthub.com', hint: 'hf-mirror 不可用时的备用镜像' },
  { id: 'modelscope', label: 'ModelScope（魔搭）', base: 'https://modelscope.cn/models', hint: '阿里魔搭，国内直连' },
  { id: 'hf', label: 'HuggingFace（官方）', base: 'https://huggingface.co', hint: '官方源，国内可能需要代理' },
];

function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1073741824) return (v / 1073741824).toFixed(2) + ' GB';
  if (v >= 1048576) return (v / 1048576).toFixed(1) + ' MB';
  if (v >= 1024) return (v / 1024).toFixed(1) + ' KB';
  return v + ' B';
}

function authHeaders(cfg) {
  const h = { 'user-agent': 'dsh-plugin-local-llm/1.0.0' };
  if (cfg?.hfToken) h.authorization = 'Bearer ' + cfg.hfToken;
  return h;
}

function withTimeout(ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return { signal: ctrl.signal, clear: () => clearTimeout(timer) };
}

export async function listRepoFiles(repo, cfg = {}, opts = {}) {
  const extRe = opts.extensions || /\.gguf$/i;
  const cacheKey = repo + '|' + String(extRe);
  const hit = treeCache.get(cacheKey);
  if (hit && Date.now() - hit.at < TREE_TTL) return hit.files;
  let lastErr = null;
  // huggingface.co 在国内网络常被 ECONNRESET；hf-mirror 的 API 与文件树一致，先走镜像再回落官方。
  for (const api of HF_APIS) {
    const t = withTimeout(30000);
    try {
      const res = await fetch(`${api}/${repo}/tree/main?recursive=true`, { headers: authHeaders(cfg), signal: t.signal, redirect: 'follow' });
      if (res.status === 404) throw new Error(`仓库不存在或没有公开文件：${repo}`);
      if (!res.ok) throw new Error(`读取仓库清单失败 HTTP ${res.status}`);
      const list = await res.json();
      const files = (Array.isArray(list) ? list : [])
        .filter((x) => x.type === 'file' && extRe.test(x.path))
        .map((x) => {
          const oid = String(x?.lfs?.oid || '').toLowerCase();
          return { path: x.path, size: Number(x.size) || 0, sha256: /^[0-9a-f]{64}$/.test(oid) ? oid : '' };
        });
      treeCache.set(cacheKey, { at: Date.now(), files });
      return files;
    } catch (e) {
      lastErr = e;
    } finally {
      t.clear();
    }
  }
  throw new Error(`读取 ${repo} 的文件清单失败：${lastErr ? lastErr.message : '网络不可用'}`);
}

const EXCLUDE = /(mmproj|imatrix|mtp[-_]|dspark|bf16|f16|fp16|fp32)/i;

/** 同一仓库的视觉投影：下载模型时一并保留，运行时可 --mmproj 接入。 */
export function pickMmprojFile(all, quant) {
  const files = Array.isArray(all) ? all : [];
  const candidates = files.filter((f) => /mmproj[^/]*\.gguf$/i.test(String(f.path || '')));
  if (!candidates.length) return null;
  const q = String(quant?.match || quant?.id || '').toLowerCase();
  const preferred = candidates.find((f) => q && f.path.toLowerCase().includes(q)) || candidates[0];
  return preferred;
}

export function pickQuantFiles(all, quant, family) {
  const match = String(quant?.match || quant?.id || '').trim();
  if (!match) throw new Error('这个量化档没有配置匹配关键字');
  const lower = match.toLowerCase();
  let hits = all.filter((f) => {
    const p = f.path;
    if (EXCLUDE.test(p)) return false;
    if (quant?.exclude && new RegExp(String(quant.exclude), 'i').test(p)) return false;
    const lowerPath = p.toLowerCase();
    const base = p.split('/').pop().toLowerCase();
    return lowerPath.startsWith(lower + '/') || base.includes(lower) || lowerPath.includes('/' + lower + '/');
  });
  // Q8_0 这类短名字容易误撞 IQ8 或别的档，优先"目录名完全相等"的。
  const exactDir = hits.filter((f) => f.path.split('/')[0].toLowerCase() === lower);
  if (exactDir.length) hits = exactDir;
  // 去掉视觉投影/草稿头，即使它们恰好在同一目录里。
  hits = hits.filter((f) => !EXCLUDE.test(f.path.split('/').pop()));
  if (!hits.length) {
    const dirs = [...new Set(all.map((f) => f.path.split('/')[0]))].slice(0, 12);
    throw new Error(`${family.name} 里没找到 ${quant.label || match} 的 GGUF 文件；仓库现有目录：${dirs.join(' / ')}`);
  }
  return hits.sort((a, b) => a.path.localeCompare(b.path));
}

function sourceBase(source, repo) {
  switch (source) {
    case 'hf':
      return `https://huggingface.co/${repo}/resolve/main`;
    case 'hf-mirror':
      return `https://hf-mirror.com/${repo}/resolve/main`;
    case 'aifasthub':
      return `https://aifasthub.com/${repo}/resolve/main`;
    case 'modelscope':
      return `https://modelscope.cn/models/${repo}/resolve/master`;
    default:
      return `https://hf-mirror.com/${repo}/resolve/main`;
  }
}

function encodePath(p) {
  return String(p)
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');
}

export function fileUrl(cfg, repo, filePath, source, repoOverride = '') {
  return `${sourceBase(source || cfg.source || 'hf-mirror', repoOverride || repo)}/${encodePath(filePath)}`;
}

/** 多源候选：选定源优先，失败后按国内优先顺序回退。mirrors 可给某个源单独指定仓库名。 */
export function fileUrls(cfg, repo, filePath, preferred, mirrors = {}) {
  const source = String(preferred || cfg.source || 'auto');
  const order = source === 'auto'
    ? ['hf-mirror', 'aifasthub', 'modelscope', 'hf']
    : source === 'hf'
      ? ['hf', 'hf-mirror', 'aifasthub', 'modelscope']
      : source === 'modelscope'
        ? ['modelscope', 'hf-mirror', 'aifasthub', 'hf']
        : source === 'aifasthub'
          ? ['aifasthub', 'hf-mirror', 'modelscope', 'hf']
          : ['hf-mirror', 'aifasthub', 'modelscope', 'hf'];
  return [...new Set(order)].map((s) => ({
    source: s,
    url: fileUrl(cfg, repo, filePath, s, s === 'modelscope' ? mirrors.modelscope : (s === 'hf' ? mirrors.hf : '')),
  }));
}

export function freeGB(dir) {
  try {
    let cur = dir;
    while (cur && !fs.existsSync(cur)) {
      const up = path.dirname(cur);
      if (up === cur) break;
      cur = up;
    }
    const st = fs.statfsSync(cur);
    return Math.round((Number(st.bavail) * Number(st.bsize)) / 1073741824 * 10) / 10;
  } catch {
    return null;
  }
}

export function modelIdFor(familyId, quantId) {
  const s = ('local-' + familyId + '-' + quantId).replace(/[^\w.\-]+/g, '-').replace(/-+/g, '-').toLowerCase();
  return s.slice(0, 96);
}

function modelKey(familyId, quantId) {
  return familyId + '/' + quantId;
}

function publicJob(j) {
  const totalFiles = j.files.length || Number(j.fileCount) || 0;
  const doneFiles = j.files.length
    ? (j.doneByFile || []).filter((v, i) => j.files[i] && v >= j.files[i].size).length
    : Number(j.filesDoneCount) || 0;
  const speed = Number(j.bytesPerSec) || 0;
  const etaSec = speed > 0 && j.totalBytes > j.doneBytes
    ? Math.max(1, Math.round((j.totalBytes - j.doneBytes) / speed))
    : null;
  return {
    id: j.id,
    key: j.key,
    familyId: j.familyId,
    quantId: j.quantId,
    name: j.name,
    label: j.label,
    status: j.status,
    paused: Boolean(j.paused),
    priority: Number(j.priority) || 0,
    totalBytes: j.totalBytes,
    doneBytes: j.doneBytes,
    percent: j.totalBytes ? Math.min(100, Math.round((j.doneBytes / j.totalBytes) * 1000) / 10) : 0,
    bytesPerSec: speed,
    etaSec,
    speedText: speed ? fmtBytes(speed) + '/s' : '—',
    etaText: etaSec ? (etaSec >= 60 ? Math.floor(etaSec / 60) + ' 分 ' + (etaSec % 60) + ' 秒' : etaSec + ' 秒') : '—',
    files: totalFiles,
    filesDone: doneFiles,
    currentFile: j.activeFiles && j.activeFiles.length
      ? j.activeFiles[0].split('/').pop()
      : j.currentIndex < j.files.length ? j.files[j.currentIndex].path.split('/').pop() : '',
    source: j.source,
    dir: j.dir,
    error: j.error || null,
    errorCode: j.errorCode || '',
    startedAt: j.startedAt,
    finishedAt: j.finishedAt || null,
  };
}

function persistJobs() {
  try {
    ensureDir(DATA_DIR);
    const list = [...jobs.values()].map((j) => ({
      ...publicJob(j),
      status: j.status,
      fileCount: (j.files && j.files.length) || Number(j.fileCount) || 0,
      filesDoneCount: publicJob(j).filesDone,
      doneByFile: [],
      error: j.error || null,
    }));
    writeJsonAtomicSync(JOBS_FILE, list);
  } catch {
    /* ignore */
  }
}

function restoreJobs() {
  try {
    const list = JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8'));
    for (const j of Array.isArray(list) ? list : []) {
      if (!j || !j.key) continue;
      jobs.set(j.key, {
        ...j,
        files: [],
        doneByFile: [],
        activeFiles: [],
        paused: j.status === 'paused' || j.paused === true || j.status === 'running' || j.status === 'resolving',
        status: (j.status === 'running' || j.status === 'resolving') ? 'paused' : j.status,
        error: (j.status === 'running' || j.status === 'resolving')
          ? '插件重载，下载已暂停；点继续可续传 .part'
          : j.error || null,
      });
    }
  } catch {
    /* no history */
  }
}
restoreJobs();

export function listJobs() {
  return [...jobs.values()].map(publicJob);
}

export function findJob(familyId, quantId) {
  return jobs.get(modelKey(familyId, quantId)) || null;
}

function resolveDir(cfg, family, quant, explicit) {
  const key = modelKey(family.id, quant.id);
  if (explicit) return path.resolve(expandHome(String(explicit)));
  const placed = cfg.placements && cfg.placements[key];
  if (placed) return path.resolve(expandHome(placed));
  return path.join(cfg.modelsDir, family.id, quant.id);
}

export async function startDownload(cfg, family, quant, opts = {}) {
  const key = modelKey(family.id, quant.id);
  const existed = jobs.get(key);
  if (existed && (existed.status === 'running' || existed.status === 'resolving')) return publicJob(existed);

  const dir = resolveDir(cfg, family, quant, opts.dir);
  const id = key.replace(/[^a-zA-Z0-9]+/g, '-') + '-' + Date.now().toString(36);
  const job = {
    id,
    key,
    familyId: family.id,
    quantId: quant.id,
    name: family.name,
    label: quant.label,
    family,
    quant,
    status: 'resolving',
    priority: Number(opts.priority) || 0,
    files: [],
    doneByFile: [],
    activeFiles: [],
    totalBytes: 0,
    doneBytes: 0,
    bytesPerSec: 0,
    speedSamples: [],
    maxBytesPerSec: downloadLimitBytes(cfg),
    limitBucket: { at: Date.now(), tokens: 0 },
    currentIndex: 0,
    dir,
    familyRepo: family.repo,
    source: opts.source || cfg.source || 'auto',
    startedAt: Date.now(),
    finishedAt: null,
    error: null,
    cancel: false,
    pause: false,
    controller: new AbortController(),
  };
  jobs.set(key, job);

  (async () => {
    try {
      const repo = family.repo;
      if (!repo) throw new Error('这个模型没有配置仓库');
      const all = await listRepoFiles(repo, cfg);
      const picked = pickQuantFiles(all, quant, family);
      const mmproj = pickMmprojFile(all, quant);
      job.files = picked.map((f) => ({
        path: f.path,
        size: f.size,
        dest: path.join(dir, f.path.split('/').pop()),
        urls: fileUrls(cfg, repo, f.path, job.source),
      }));
      // 视觉投影是同一家族各量化档共享的，放在 <family>/mmproj.gguf；
      // 不再每个量化目录各存一份，避免 8 个量化档重复下载 1GB 投影。
      if (mmproj) {
        const mmprojDest = path.join(path.dirname(dir), 'mmproj.gguf');
        let have = 0;
        try { have = fs.statSync(mmprojDest).size; } catch { have = 0; }
        if (have !== Number(mmproj.size)) {
          job.files.push({
            path: mmproj.path,
            size: mmproj.size,
            dest: mmprojDest,
            urls: fileUrls(cfg, repo, mmproj.path, job.source),
            mmproj: true,
            shared: true,
          });
        }
      }
      job.doneByFile = job.files.map(() => 0);
      job.totalBytes = job.files.reduce((s, f) => s + f.size, 0);
      const free = freeGB(dir);
      const need = job.totalBytes * 1.3;
      if (free !== null && free * 1073741824 < need && !opts.force) {
        throw new Error(`磁盘空间不够：这档约 ${fmtBytes(job.totalBytes)}，按峰值临时占用需预留 1.3 倍（${fmtBytes(need)}），${dir} 只剩 ${free}GB。可换目录、清理旧模型，或用 force=true 强下。`);
      }
      ensureDir(dir);
      if (opts.dir) {
        const placements = { ...(cfg.placements || {}), [key]: dir };
        patchConfig({ placements });
      }
      job.status = 'running';
      persistJobs();
      await runJob(job, cfg);
    } catch (e) {
      if (job.cancel) {
        job.status = 'cancelled';
      } else if (job.pause || e.message === 'paused') {
        job.status = 'paused';
        job.paused = true;
        job.error = '已暂停；点继续会从 .part 续传';
      } else {
        job.status = 'error';
        job.error = e.message;
        job.errorCode = /磁盘|空间/.test(e.message) ? 'DISK_FULL'
          : /HTTP 401|403/.test(e.message) ? 'AUTH'
            : /HTTP 429/.test(e.message) ? 'RATE_LIMIT'
              : /HTTP 404/.test(e.message) ? 'NOT_FOUND'
                : /sha256|校验/.test(e.message) ? 'CHECKSUM'
                  : /超时|timeout|fetch failed/i.test(e.message) ? 'NETWORK' : 'DOWNLOAD_FAILED';
      }
      job.finishedAt = Date.now();
      persistJobs();
    }
  })();

  return publicJob(job);
}

function setDone(job) {
  job.doneBytes = job.doneByFile.reduce((s, v) => s + v, 0);
  const now = Date.now();
  job.speedSamples = job.speedSamples || [];
  job.speedSamples.push({ at: now, bytes: job.doneBytes });
  const cutoff = now - 10000;
  while (job.speedSamples.length > 2 && job.speedSamples[0].at < cutoff) job.speedSamples.shift();
  if (job.speedSamples.length > 1) {
    const first = job.speedSamples[0];
    const dt = (now - first.at) / 1000;
    const db = job.doneBytes - first.bytes;
    job.bytesPerSec = dt > 0 && db > 0 ? Math.round(db / dt) : 0;
  } else {
    const elapsed = Math.max(1, now - job.startedAt);
    job.bytesPerSec = Math.round((job.doneBytes * 1000) / elapsed);
  }
}

function expectedSha(file) {
  const s = String(file?.sha256 || '').trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(s) ? s : '';
}

function fileSha256(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const rs = fs.createReadStream(file);
    rs.on('data', (chunk) => h.update(chunk));
    rs.on('error', reject);
    rs.on('end', () => resolve(h.digest('hex').toLowerCase()));
  });
}

async function downloadOne(job, cfg, index, f) {
  ensureDir(path.dirname(f.dest));
  const part = f.dest + '.part';
  const wantSha = expectedSha(f);
  let have = 0;
  try {
    have = fs.statSync(part).size;
  } catch {
    have = 0;
  }
  if (have > f.size) {
    fs.rmSync(part, { force: true });
    have = 0;
  }
  if (have === f.size && f.size > 0) {
    if (wantSha) {
      const actual = await fileSha256(part);
      if (actual !== wantSha) {
        fs.rmSync(part, { force: true });
        have = 0;
        job.lastError = `断点文件 sha256 不匹配（${actual.slice(0, 12)}…），已重新下载`;
      }
    }
    if (have === f.size) {
      fs.renameSync(part, f.dest);
      job.doneByFile[index] = f.size;
      setDone(job);
      return { source: 'resumed' };
    }
  }

  let lastError = null;
  for (const candidate of f.urls) {
    if (job.cancel) throw new Error('cancelled');
    try {
      const headers = authHeaders(cfg);
      if (have > 0) headers.range = `bytes=${have}-`;
      const res = await fetch(candidate.url, { headers, signal: job.controller.signal, redirect: 'follow' });
      if (res.status === 416) {
        fs.rmSync(part, { force: true });
        have = 0;
        lastError = new Error('服务端范围错误，已清理 .part');
        continue;
      }
      if (!res.ok && res.status !== 206) {
        if (res.status === 429) job.rateLimited = (job.rateLimited || 0) + 1;
        lastError = new Error(`HTTP ${res.status}（${candidate.source}）`);
        continue;
      }
      if (!res.body) {
        lastError = new Error('响应没有 body（' + candidate.source + '）');
        continue;
      }
      const append = res.status === 206 && have > 0;
      if (!append) {
        have = 0;
        fs.rmSync(part, { force: true });
      }
      const out = fs.createWriteStream(part, { flags: append ? 'a' : 'w' });
      let written = have;
      const nodeStream = Readable.fromWeb(res.body, { highWaterMark: 1024 * 1024 });
      job.activeFiles.push(f.path);
      nodeStream.on('data', (chunk) => {
        written += chunk.length;
        job.doneByFile[index] = written;
        setDone(job);
        if (job.cancel) nodeStream.destroy(new Error('cancelled'));
        else if (job.pause) nodeStream.destroy(new Error('paused'));
        else if (job.maxBytesPerSec > 0) {
          const b = job.limitBucket || (job.limitBucket = { at: Date.now(), tokens: 0 });
          const now = Date.now();
          b.tokens = Math.min(job.maxBytesPerSec * 1.5, b.tokens + ((now - b.at) / 1000) * job.maxBytesPerSec);
          b.at = now;
          b.tokens -= chunk.length;
          if (b.tokens < 0) {
            const wait = Math.min(1500, Math.ceil((-b.tokens / job.maxBytesPerSec) * 1000));
            try { nodeStream.pause(); setTimeout(() => { try { nodeStream.resume(); } catch { /* closed */ } }, wait); } catch { /* ignore */ }
          }
        }
      });
      try {
        await pipeline(nodeStream, out);
      } finally {
        job.activeFiles = job.activeFiles.filter((x) => x !== f.path);
      }
      if (job.cancel) throw new Error('cancelled');
      if (job.pause) throw new Error('paused');
      const finalSize = fs.statSync(part).size;
      if (f.size > 0 && finalSize !== f.size) {
        lastError = new Error(`文件不完整（${finalSize}/${f.size}，${candidate.source}）`);
        have = finalSize;
        continue;
      }
      if (wantSha) {
        const actual = await fileSha256(part);
        if (actual !== wantSha) {
          fs.rmSync(part, { force: true });
          have = 0;
          lastError = new Error(`sha256 校验失败（期望 ${wantSha.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…，${candidate.source}）`);
          continue;
        }
      }
      fs.renameSync(part, f.dest);
      job.doneByFile[index] = f.size;
      setDone(job);
      return { source: candidate.source };
    } catch (e) {
      if (job.cancel || e.message === 'cancelled') throw new Error('cancelled');
      if (job.pause || e.message === 'paused') throw new Error('paused');
      lastError = e;
    }
  }
  throw new Error(`下载失败（已尝试 ${f.urls.length} 个源）：${f.path} · ${lastError ? lastError.message : 'unknown'}；.part 已保留，可重试续传`);
}

async function runJob(job, cfg) {
  const initial = Math.max(1, Math.min(Number(cfg.download?.concurrency) || 3, job.files.length, 8));
  let concurrency = initial;
  let next = 0;
  let error = null;
  job.events = job.events || [];
  const worker = async (workerId) => {
    while (true) {
      if (error || job.cancel) return;
      if (workerId >= concurrency) {
        await new Promise((r) => setTimeout(r, 1000));
        if (next >= job.files.length) return;
        continue;
      }
      const i = next++;
      if (i >= job.files.length) return;
      job.currentIndex = i;
      try {
        await downloadOne(job, cfg, i, job.files[i]);
      } catch (e) {
        if (!error) error = e;
        return;
      }
    }
  };
  const workers = Array.from({ length: Math.min(8, job.files.length) }, (_, i) => worker(i));
  const adjust = setInterval(() => {
    if (job.cancel || job.pause || job.status !== 'running') return;
    const speed = Number(job.bytesPerSec) || 0;
    let nextValue = concurrency;
    if ((job.rateLimited || 0) > 0) {
      nextValue = Math.max(1, Math.floor(concurrency / 2));
      job.rateLimited = 0;
    } else if (speed > 8 * 1024 * 1024 && concurrency < 8) {
      nextValue = concurrency + 1;
    }
    if (nextValue !== concurrency) {
      job.events.push({ at: Date.now(), from: concurrency, to: nextValue, speed });
      concurrency = nextValue;
    }
  }, 15000);
  try {
    await Promise.all(workers);
  } finally {
    clearInterval(adjust);
  }
  if (job.cancel) throw new Error('cancelled');
  if (job.pause) throw new Error('paused');
  if (error) throw error;

  job.doneBytes = job.totalBytes;
  job.bytesPerSec = Math.round((job.totalBytes * 1000) / Math.max(1, Date.now() - job.startedAt));
  const manifest = {
    familyId: job.familyId,
    name: job.name,
    quantId: job.quantId,
    label: job.label,
    repo: job.familyRepo,
    source: job.source,
    totalBytes: job.totalBytes,
    files: job.files.map((f) => ({ path: f.path, size: f.size, bytes: fs.existsSync(f.dest) ? fs.statSync(f.dest).size : 0 })),
    createdAt: new Date().toISOString(),
  };
  writeJsonAtomicSync(path.join(job.dir, 'manifest.json'), manifest);
  job.status = 'done';
  job.finishedAt = Date.now();
  persistJobs();
}

export function pauseDownload(familyId, quantId) {
  const job = jobs.get(modelKey(familyId, quantId));
  if (!job || ['done', 'cancelled', 'error'].includes(job.status)) return null;
  job.pause = true;
  job.paused = true;
  job.status = 'paused';
  job.error = '已暂停；点继续会从 .part 续传';
  try { job.controller.abort(); } catch { /* ignore */ }
  persistJobs();
  return publicJob(job);
}

export function resumeDownload(cfg, familyId, quantId, opts = {}) {
  const key = modelKey(familyId, quantId);
  const job = jobs.get(key);
  if (!job) return null;
  if (!['paused', 'interrupted', 'error'].includes(job.status)) return publicJob(job);
  if (!job.files || !job.files.length) {
    // 插件重载后只恢复元数据，需要重新解析仓库文件；仍沿用原目录/源。
    if (!job.family || !job.quant) return null;
    job.pause = false;
    return startDownload(cfg, job.family, job.quant, { dir: job.dir, source: job.source, priority: job.priority, force: true });
  }
  job.pause = false;
  job.paused = false;
  job.cancel = false;
  job.status = 'running';
  job.error = null;
  job.finishedAt = null;
  job.controller = new AbortController();
  persistJobs();
  (async () => {
    try {
      await runJob(job, cfg);
    } catch (e) {
      if (job.cancel) job.status = 'cancelled';
      else if (job.pause || e.message === 'paused') { job.status = 'paused'; job.paused = true; }
      else { job.status = 'error'; job.error = e.message; }
      job.finishedAt = Date.now();
      persistJobs();
    }
  })();
  return publicJob(job);
}

export function setDownloadPriority(familyId, quantId, priority = 0) {
  const job = jobs.get(modelKey(familyId, quantId));
  if (!job) return null;
  job.priority = Math.max(0, Math.min(9, Number(priority) || 0));
  persistJobs();
  return publicJob(job);
}

export function cancelDownload(familyId, quantId) {
  const job = jobs.get(modelKey(familyId, quantId));
  if (!job || job.status === 'done' || job.status === 'cancelled') return null;
  job.cancel = true;
  job.pause = false;
  try {
    job.controller.abort();
  } catch {
    /* ignore */
  }
  persistJobs();
  return publicJob(job);
}

/** 只删除下载历史记录，不动已下载的文件，也不影响正在跑的任务。 */
export function removeDownloadJob(familyId, quantId) {
  const key = modelKey(familyId, quantId);
  const job = jobs.get(key);
  if (!job) return { removed: false, key };
  if (job.status === 'running' || job.status === 'resolving') throw new Error('任务仍在进行，先取消再删除记录');
  jobs.delete(key);
  persistJobs();
  return { removed: true, key };
}

export function clearFinishedJobs() {
  let removed = 0;
  for (const [key, job] of jobs) {
    if (job.status === 'done' || job.status === 'error' || job.status === 'cancelled' || job.status === 'interrupted') {
      jobs.delete(key);
      removed += 1;
    }
  }
  persistJobs();
  return { removed };
}

export function insideAny(roots, p) {
  const t = path.resolve(p);
  return roots.some((root) => {
    const b = path.resolve(root);
    return t === b || t.startsWith(b + path.sep);
  });
}

export function allowedRoots(cfg) {
  return [cfg.modelsDir, ...(cfg.extraModelDirs || []), ...Object.values(cfg.placements || {})]
    .filter(Boolean)
    .map((x) => path.resolve(expandHome(x)));
}

export function removeModel(cfg, familyId, quantId, families = []) {
  if (familyId === 'imported') return removeImported(cfg, quantId);
  // 允许删除按 placement 放在任意受管目录里的模型；目录必须属于用户选过的根。
  const rec = scanModels(cfg, families).find((d) => d.familyId === familyId && d.quantId === quantId);
  const dir = rec?.dir || path.join(cfg.modelsDir, familyId, quantId);
  if (!insideAny(allowedRoots(cfg), dir)) throw new Error('拒绝删除模型目录之外的路径');
  if (!fs.existsSync(dir)) return { removed: false, dir };
  fs.rmSync(dir, { recursive: true, force: true });
  try {
    const famDir = path.join(cfg.modelsDir, familyId);
    if (fs.existsSync(famDir) && fs.readdirSync(famDir).length === 0) fs.rmdirSync(famDir);
  } catch {
    /* ignore */
  }
  const key = modelKey(familyId, quantId);
  const job = jobs.get(key);
  if (job) jobs.delete(key);
  if (cfg.placements && cfg.placements[key]) {
    const next = { ...cfg.placements };
    delete next[key];
    patchConfig({ placements: next });
  }
  persistJobs();
  return { removed: true, dir };
}

function dirSize(dir) {
  let total = 0;
  const walk = (p) => {
    for (const ent of fs.readdirSync(p, { withFileTypes: true })) {
      const full = path.join(p, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) total += fs.statSync(full).size;
    }
  };
  try {
    walk(dir);
  } catch {
    /* ignore */
  }
  return total;
}

function ggufsIn(dir) {
  const out = [];
  const walk = (p) => {
    for (const ent of fs.readdirSync(p, { withFileTypes: true })) {
      const full = path.join(p, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && isGgufName(ent.name)) out.push(full);
    }
  };
  try {
    walk(dir);
  } catch {
    /* ignore */
  }
  return out.sort((a, b) => a.localeCompare(b));
}

function isGgufName(name) {
  return /\.gguf$/i.test(name) && !/mmproj|imatrix|mtp|dspark|projector/i.test(name);
}

function findMmprojIn(dir) {
  for (const root of [dir, path.dirname(dir)]) {
    try {
      const hit = fs.readdirSync(root).find((n) => /mmproj.*\.gguf$/i.test(n));
      if (hit) return path.join(root, hit);
    } catch {
      /* ignore */
    }
  }
  return '';
}

// Qwen4 的第二个 GGUF 是 20B n-gram（engram / PLE）表，不能当成主模型。
// 它和主文件同目录，按文件名排序时甚至可能排在主文件前面，所以必须按“非辅助 + 体积最大”挑。
export function isAuxShardName(name) {
  return /(engram|per[-_]layer|perlayer|\bple\b|n[-_]?gram|-0000[2-9]-of-)/i.test(String(name || ''));
}

export function pickMainGguf(ggufs) {
  // Qwen4 / 普通 split 模型：优先第一个分片 `-00001-of-00002.gguf`。
  // 文件名里的第二分片可能是 PLE/engram，不能当主模型读元数据。
  const firstSplit = ggufs.filter((f) => /-00001-of-\d+\.gguf$/i.test(path.basename(f)));
  if (firstSplit.length) {
    return firstSplit.slice().sort((a, b) => {
      try { return fs.statSync(b).size - fs.statSync(a).size; } catch { return 0; }
    })[0];
  }
  const main = ggufs.filter((f) => !isAuxShardName(path.basename(f)));
  const pool = main.length ? main : ggufs;
  return pool.slice().sort((a, b) => {
    try { return fs.statSync(b).size - fs.statSync(a).size; } catch { return 0; }
  })[0];
}

export function scanModels(cfg, families) {
  const out = [];
  ensureDir(cfg.modelsDir);
  const roots = [cfg.modelsDir, ...(cfg.extraModelDirs || [])].filter(Boolean).map((x) => path.resolve(expandHome(x)));
  for (const f of families) {
    for (const q of f.quants) {
      const key = modelKey(f.id, q.id);
      const candidates = [];
      if (cfg.placements && cfg.placements[key]) candidates.push(path.resolve(expandHome(cfg.placements[key])));
      for (const root of roots) candidates.push(path.join(root, f.id, q.id));
      const dir = candidates.find((p) => fs.existsSync(p));
      if (!dir) continue;
      const ggufs = ggufsIn(dir);
      if (!ggufs.length) continue;
      const mainGguf = pickMainGguf(ggufs) || ggufs[0];
      const shards = ggufs.filter((file) => file !== mainGguf && isAuxShardName(path.basename(file)));
      const bytes = ggufs.reduce((sum, file) => {
        try {
          return sum + fs.statSync(file).size;
        } catch {
          return sum;
        }
      }, 0);
      let manifest = null;
      try {
        manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
      } catch {
        /* no manifest yet */
      }
      const ggufMeta = readModelMeta(mainGguf) || {};
      const mmprojPath = findMmprojIn(dir);
      const rec = {
        familyId: f.id,
        familyName: f.name,
        quantId: q.id,
        label: q.label,
        dir,
        gb: Math.round((bytes / 1073741824) * 100) / 100,
        bytes,
        files: ggufs.length,
        firstGguf: mainGguf,
        shards,
        pleShards: shards,
        mmproj: mmprojPath,
        mmprojPath,
        vision: Boolean(mmprojPath),
        contextLength: Number(ggufMeta.contextLength) || modelContextLength(mainGguf),
        chatTemplate: String(ggufMeta.chatTemplate || ''),
        nativeName: String(ggufMeta.name || ''),
        complete: Boolean(manifest),
        source: manifest?.source || 'local',
        modelId: modelIdFor(f.id, q.id),
        diskStream: Boolean(f.diskStream),
        engineHint: String(f.engineHint || ''),
        paramsB: Number(f.paramsB) || 0,
      };
      rec.capabilities = capabilitiesFor(f, q, rec);
      const mid = rec.modelId;
      rec.alias = String((cfg.modelAliases || {})[mid] || '');
      rec.favorite = Array.isArray(cfg.favorites) && cfg.favorites.includes(mid);
      const note = (cfg.modelNotes || {})[mid];
      rec.note = note && typeof note === 'object' ? String(note.text || '') : '';
      rec.stars = note && typeof note === 'object' ? Math.max(0, Math.min(5, Number(note.stars) || 0)) : 0;
      rec.lastUsedAt = Number((cfg.modelLastUsed || {})[mid]) || 0;
      out.push(rec);
    }
  }
  // 本地导入的模型作为独立条目追加；它们不依赖目录结构。
  const imported = scanImported(cfg);
  for (const rec of imported) {
    const mid = rec.modelId || rec.id;
    rec.alias = String((cfg.modelAliases || {})[mid] || '');
    rec.favorite = Array.isArray(cfg.favorites) && cfg.favorites.includes(mid);
    const note = (cfg.modelNotes || {})[mid];
    rec.note = note && typeof note === 'object' ? String(note.text || '') : '';
    rec.stars = note && typeof note === 'object' ? Math.max(0, Math.min(5, Number(note.stars) || 0)) : 0;
    rec.lastUsedAt = Number((cfg.modelLastUsed || {})[mid]) || 0;
    out.push(rec);
  }
  return out;
}

/** 给面板/工具用的一行文件大小描述 */
export function formatBytes(n) {
  return fmtBytes(n);
}

// A1-024：空闲时段下载计划。跨天（如 22:00–06:00）按“分钟数落在窗口内”判断。
let scheduleTimer = null;
function inScheduleWindow(start, end, now = new Date()) {
  const minutes = now.getHours() * 60 + now.getMinutes();
  const parse = (s) => {
    const m = String(s || '').match(/^(\d{1,2}):(\d{2})$/);
    return m ? Math.min(1439, Number(m[1]) * 60 + Number(m[2])) : null;
  };
  const a = parse(start);
  const b = parse(end);
  if (a === null || b === null) return false;
  if (a === b) return true;
  return a < b ? minutes >= a && minutes < b : minutes >= a || minutes < b;
}

export function startDownloadSchedule(getCfg = loadConfig) {
  if (scheduleTimer) return scheduleTimer;
  scheduleTimer = setInterval(() => {
    let cfg;
    try { cfg = getCfg(); } catch { return; }
    const sc = cfg.download?.schedule;
    if (!sc?.enabled) return;
    const inWindow = inScheduleWindow(sc.start, sc.end);
    for (const job of jobs.values()) {
      if (inWindow && job.status === 'paused') {
        try { resumeDownload(cfg, job.familyId, job.quantId); } catch { /* ignore */ }
      } else if (!inWindow && job.status === 'running') {
        try { pauseDownload(job.familyId, job.quantId); } catch { /* ignore */ }
      }
    }
  }, 60000);
  scheduleTimer.unref?.();
  return scheduleTimer;
}
