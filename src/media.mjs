// 生图/生视频模型下载与 ComfyUI 目录接入。
// 文本模型走 llama.cpp；这里的权重只负责“下载 + 放到 ComfyUI/models 对应子目录”，
// 不在插件内跑推理，避免把 30GB 级模型塞进 Electron 主进程。

import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ensureDir, expandHome, DATA_DIR } from './settings.mjs';
import { listRepoFiles, fileUrls, freeGB, formatBytes } from './download.mjs';
import { MEDIA_FAMILIES, findMediaFamily } from './media-catalog.mjs';

const MEDIA_JOBS_FILE = path.join(DATA_DIR, 'media-downloads.json');
const mediaJobs = new Map();
let backendCache = { at: 0, url: '', value: null };

function fmtBytes(n) {
  return formatBytes(n);
}

function mediaRoot(cfg) {
  const custom = cfg.media?.modelsDir;
  if (custom) return path.resolve(expandHome(custom));
  if (cfg.media?.comfyDir) return path.resolve(expandHome(cfg.media.comfyDir), 'models');
  return path.join(DATA_DIR, 'media', 'comfy-models');
}

function jobKey(familyId) {
  return 'media/' + familyId;
}

function publicMediaJob(j) {
  const done = j.components.filter((c) => fs.existsSync(c.dest) && (!c.size || fs.statSync(c.dest).size >= c.size)).length;
  return {
    id: j.id,
    key: j.key,
    kind: 'media',
    familyId: j.familyId,
    name: j.name,
    target: 'media',
    status: j.status,
    totalBytes: j.totalBytes,
    doneBytes: j.doneBytes,
    percent: j.totalBytes ? Math.min(100, Math.round((j.doneBytes / j.totalBytes) * 1000) / 10) : 0,
    bytesPerSec: j.bytesPerSec || 0,
    files: j.components.length,
    filesDone: done,
    currentFile: j.active || '',
    dir: j.dir,
    source: j.source,
    error: j.error || null,
    startedAt: j.startedAt,
    finishedAt: j.finishedAt || null,
  };
}

function persistMediaJobs() {
  try {
    ensureDir(DATA_DIR);
    const list = [...mediaJobs.values()].map((j) => ({
      ...publicMediaJob(j),
      components: j.components.map((c) => ({ repo: c.repo, path: c.path, target: c.target, dest: c.dest, size: c.size, gb: c.gb })),
    }));
    const tmp = MEDIA_JOBS_FILE + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
    fs.renameSync(tmp, MEDIA_JOBS_FILE);
  } catch { /* ignore */ }
}

function restoreMediaJobs() {
  try {
    const list = JSON.parse(fs.readFileSync(MEDIA_JOBS_FILE, 'utf8'));
    for (const j of Array.isArray(list) ? list : []) {
      if (!j || !j.key) continue;
      const components = Array.isArray(j.components) ? j.components : [];
      mediaJobs.set(j.key, {
        ...j,
        components: components.map((c) => ({ ...c, urls: [], controller: null })),
        active: '',
        controller: null,
        status: j.status === 'running' || j.status === 'resolving' ? 'interrupted' : j.status,
        error: j.status === 'running' || j.status === 'resolving'
          ? '插件重载，媒体下载已中断；点重试可续传 .part'
          : j.error || null,
      });
    }
  } catch { /* no history */ }
}
restoreMediaJobs();

export function listMediaJobs() {
  return [...mediaJobs.values()].map(publicMediaJob);
}

export function findMediaJob(familyId) {
  return mediaJobs.get(jobKey(familyId)) || null;
}

function setDone(job) {
  job.doneBytes = job.components.reduce((sum, c, i) => {
    try {
      if (fs.existsSync(c.dest)) return sum + Math.min(c.size || Infinity, fs.statSync(c.dest).size);
    } catch { /* ignore */ }
    return sum + (job.doneByComponent?.[i] || 0);
  }, 0);
  const elapsed = Math.max(1, Date.now() - job.startedAt);
  job.bytesPerSec = Math.round((job.doneBytes * 1000) / elapsed);
}

async function downloadOne(job, index, component) {
  ensureDir(path.dirname(component.dest));
  const part = component.dest + '.part';
  let have = 0;
  try { have = fs.statSync(part).size; } catch { have = 0; }
  if (have > component.size && component.size > 0) {
    fs.rmSync(part, { force: true });
    have = 0;
  }
  if (component.size > 0 && have === component.size) {
    fs.renameSync(part, component.dest);
    job.doneByComponent[index] = component.size;
    setDone(job);
    return { source: 'resumed' };
  }
  let lastError = null;
  for (const candidate of component.urls) {
    if (job.cancel) throw new Error('cancelled');
    try {
      const headers = { 'user-agent': 'dsh-plugin-local-llm/1.0.0' };
      if (have > 0) headers.range = `bytes=${have}-`;
      const res = await fetch(candidate.url, { headers, signal: job.controller.signal, redirect: 'follow' });
      if (res.status === 416) {
        fs.rmSync(part, { force: true });
        have = 0;
        lastError = new Error('服务端范围错误，已清理 .part');
        continue;
      }
      if (!res.ok && res.status !== 206) {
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
      job.active = component.path.split('/').pop();
      nodeStream.on('data', (chunk) => {
        written += chunk.length;
        job.doneByComponent[index] = written;
        job.doneBytes = job.doneByComponent.reduce((s, v) => s + v, 0);
        const elapsed = Math.max(1, Date.now() - job.startedAt);
        job.bytesPerSec = Math.round((job.doneBytes * 1000) / elapsed);
        if (job.cancel) nodeStream.destroy(new Error('cancelled'));
      });
      try {
        await pipeline(nodeStream, out);
      } finally {
        job.active = '';
      }
      if (job.cancel) throw new Error('cancelled');
      const finalSize = fs.statSync(part).size;
      if (component.size > 0 && finalSize !== component.size) {
        lastError = new Error(`文件不完整（${finalSize}/${component.size}，${candidate.source}）`);
        have = finalSize;
        continue;
      }
      fs.renameSync(part, component.dest);
      job.doneByComponent[index] = component.size || finalSize;
      setDone(job);
      return { source: candidate.source };
    } catch (e) {
      if (job.cancel || e.message === 'cancelled') throw new Error('cancelled');
      lastError = e;
    }
  }
  throw new Error(`下载失败（已尝试 ${component.urls.length} 个源）：${component.path} · ${lastError ? lastError.message : 'unknown'}；.part 已保留，可重试续传`);
}

export async function startMediaDownload(cfg, familyId, opts = {}) {
  const family = findMediaFamily(familyId);
  if (!family) throw new Error('没有这个媒体模型：' + familyId);
  const key = jobKey(family.id);
  const existed = mediaJobs.get(key);
  if (existed && (existed.status === 'running' || existed.status === 'resolving')) return publicMediaJob(existed);

  const root = mediaRoot(cfg);
  const dir = root;
  const id = family.id + '-' + Date.now().toString(36);
  const job = {
    id, key, familyId: family.id, name: family.name, status: 'resolving',
    dir, source: opts.source || cfg.source || 'auto',
    components: [], doneByComponent: [], totalBytes: 0, doneBytes: 0, bytesPerSec: 0,
    active: '', startedAt: Date.now(), finishedAt: null, error: null, cancel: false,
    controller: new AbortController(),
  };
  mediaJobs.set(key, job);
  persistMediaJobs();

  (async () => {
    try {
      const allByRepo = new Map();
      for (const comp of family.components) {
        if (!allByRepo.has(comp.repo)) {
          allByRepo.set(comp.repo, await listRepoFiles(comp.repo, cfg, { extensions: /\.(safetensors|gguf|json|txt|bin|pth)$/i }).catch(() => []));
        }
        const files = allByRepo.get(comp.repo) || [];
        const hit = files.find((f) => f.path === comp.path) || files.find((f) => f.path.endsWith('/' + path.basename(comp.path)));
        const size = Number(hit?.size) || Math.round((Number(comp.gb) || 0) * 1073741824);
        const dest = path.join(root, comp.target || 'checkpoints', comp.targetName || path.basename(comp.path));
        job.components.push({
          repo: comp.repo,
          path: comp.path,
          target: comp.target || 'checkpoints',
          dest,
          size,
          gb: Number(comp.gb) || Math.round((size / 1073741824) * 100) / 100,
          label: comp.label || '',
          urls: fileUrls(cfg, comp.repo, comp.path, job.source),
        });
      }
      job.doneByComponent = job.components.map(() => 0);
      job.totalBytes = job.components.reduce((s, c) => s + (c.size || 0), 0);
      const free = freeGB(root);
      const need = job.totalBytes * 1.06;
      if (free !== null && free * 1073741824 < need && !opts.force) {
        throw new Error(`磁盘空间不够：这档约 ${fmtBytes(job.totalBytes)}，${root} 只剩 ${free}GB。可换目录或用 force=true 强下。`);
      }
      ensureDir(root);
      job.status = 'running';
      persistMediaJobs();
      for (let i = 0; i < job.components.length; i++) {
        if (job.cancel) throw new Error('cancelled');
        await downloadOne(job, i, job.components[i]);
        persistMediaJobs();
      }
      job.doneBytes = job.totalBytes;
      job.finishedAt = Date.now();
      job.bytesPerSec = Math.round((job.totalBytes * 1000) / Math.max(1, Date.now() - job.startedAt));
      const manifest = {
        familyId: family.id,
        name: family.name,
        kind: family.kind,
        source: job.source,
        root,
        components: job.components.map((c) => ({
          repo: c.repo,
          path: c.path,
          dest: c.dest,
          target: c.target,
          size: c.size,
          bytes: fs.existsSync(c.dest) ? fs.statSync(c.dest).size : 0,
        })),
        createdAt: new Date().toISOString(),
      };
      ensureDir(path.join(root, '_manifests'));
      fs.writeFileSync(path.join(root, '_manifests', family.id + '.json'), JSON.stringify(manifest, null, 2), 'utf8');
      job.status = 'done';
      persistMediaJobs();
    } catch (e) {
      job.status = job.cancel ? 'cancelled' : 'error';
      job.error = job.cancel ? null : e.message;
      job.finishedAt = Date.now();
      persistMediaJobs();
    }
  })();

  return publicMediaJob(job);
}

export function cancelMediaDownload(familyId) {
  const job = mediaJobs.get(jobKey(familyId));
  if (!job || job.status === 'done' || job.status === 'cancelled') return null;
  job.cancel = true;
  try { job.controller.abort(); } catch { /* ignore */ }
  persistMediaJobs();
  return publicMediaJob(job);
}

/** 只删除下载记录，不删除已落盘的权重。 */
export function removeMediaJob(familyId) {
  const key = jobKey(familyId);
  const job = mediaJobs.get(key);
  if (!job) return { removed: false, key };
  if (job.status === 'running' || job.status === 'resolving') throw new Error('任务仍在进行，先取消再删除记录');
  mediaJobs.delete(key);
  persistMediaJobs();
  return { removed: true, key };
}

export function clearMediaJobs() {
  let removed = 0;
  for (const [key, job] of mediaJobs) {
    if (job.status === 'done' || job.status === 'error' || job.status === 'cancelled' || job.status === 'interrupted') {
      mediaJobs.delete(key);
      removed += 1;
    }
  }
  persistMediaJobs();
  return { removed };
}

export function scanMedia(cfg) {
  const root = mediaRoot(cfg);
  return MEDIA_FAMILIES.map((f) => {
    const missing = [];
    let bytes = 0;
    let present = 0;
    for (const comp of f.components) {
      const dest = path.join(root, comp.target || 'checkpoints', comp.targetName || path.basename(comp.path));
      try {
        if (fs.existsSync(dest)) {
          const size = fs.statSync(dest).size;
          bytes += size;
          if (!comp.gb || size >= Math.round(comp.gb * 1073741824 * 0.95)) present += 1;
          else missing.push(path.basename(comp.path));
        } else missing.push(path.basename(comp.path));
      } catch {
        missing.push(path.basename(comp.path));
      }
    }
    return {
      ...f,
      installed: missing.length === 0,
      missing,
      downloadedGB: Math.round((bytes / 1073741824) * 100) / 100,
      filesPresent: present,
      filesTotal: f.components.length,
      dir: root,
    };
  });
}

export async function mediaBackendStatus(cfg) {
  const base = (cfg.media?.comfyUrl || 'http://127.0.0.1:8188').replace(/\/+$/, '');
  if (backendCache.value && backendCache.url === base && Date.now() - backendCache.at < 30000) return backendCache.value;
  let value;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1200);
    const res = await fetch(base + '/system_stats', { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json().catch(() => ({}));
    value = { running: true, url: base, device: data?.devices?.[0]?.name || '', error: '' };
  } catch (e) {
    value = { running: false, url: base, device: '', error: e.message };
  }
  backendCache = { at: Date.now(), url: base, value };
  return value;
}

export function mediaPaths(cfg) {
  return {
    modelsDir: mediaRoot(cfg),
    comfyDir: cfg.media?.comfyDir ? path.resolve(expandHome(cfg.media.comfyDir)) : '',
    comfyUrl: cfg.media?.comfyUrl || 'http://127.0.0.1:8188',
  };
}
