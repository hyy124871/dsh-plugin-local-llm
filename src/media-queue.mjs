// N17 生成队列：单进程串行，最多 20 条 pending；每条保留真实状态，不做假进度。
// P2：队列落盘（只存 body，不把整份 config 留在内存/磁盘），支持取消 pending/running。
// 第三批：入队时把输入图复制到队列目录；重启恢复为 paused；running 单独记 interrupted。
import fs from 'node:fs';
import path from 'node:path';
import { generateMedia } from './media-engine.mjs';
import { DATA_DIR, ensureDir, loadConfig, writeJsonAtomicSync } from './settings.mjs';

const STATE_FILE = path.join(DATA_DIR, 'media-queue.json');
const INPUT_DIR = path.join(DATA_DIR, 'media', 'queue-inputs');
const queue = [];
let running = null;
let seq = 0;
let lastDone = null;
let interrupted = null;
let paused = false;

function save() {
  try {
    ensureDir(path.dirname(STATE_FILE));
    const rows = queue.map((x) => ({
      id: x.id, status: x.status, createdAt: x.createdAt, mode: x.mode, prompt: x.prompt,
      body: x.body, error: x.error || '',
    }));
    const payload = {
      at: new Date().toISOString(),
      paused,
      running: running ? { id: running.id, mode: running.mode, prompt: running.prompt, body: running.body } : null,
      queue: rows,
      lastDone,
      interrupted,
    };
    writeJsonAtomicSync(STATE_FILE, payload);
  } catch { /* 持久化失败不影响生成 */ }
}

function stageInputFile(src, id, index) {
  try {
    const from = String(src || '');
    if (!from || !fs.existsSync(from) || !fs.statSync(from).isFile()) return '';
    ensureDir(path.join(INPUT_DIR, id));
    const ext = path.extname(from) || '.png';
    const to = path.join(INPUT_DIR, id, 'input-' + index + ext);
    if (path.resolve(from) !== path.resolve(to)) fs.copyFileSync(from, to);
    return to;
  } catch {
    return '';
  }
}

function stageBody(body = {}, id = '') {
  const out = { ...body };
  const inputs = [];
  const raw = Array.isArray(body.initImages) ? body.initImages : (body.initImage ? [body.initImage] : []);
  for (let i = 0; i < Math.min(2, raw.length); i += 1) {
    const staged = stageInputFile(raw[i], id, i);
    if (staged) inputs.push(staged);
  }
  out.initImages = inputs;
  out.initImage = inputs[0] || '';
  return out;
}

function inputPathsOf(body = {}) {
  const raw = Array.isArray(body.initImages) ? body.initImages : (body.initImage ? [body.initImage] : []);
  return raw.map(String).filter(Boolean);
}

function inputsMissing(body = {}) {
  return inputPathsOf(body).some((p) => {
    try { return !fs.statSync(p).isFile(); } catch { return true; }
  });
}

function restore() {
  try {
    const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (data?.lastDone) lastDone = data.lastDone;
    interrupted = data?.interrupted || null;
    for (const x of Array.isArray(data?.queue) ? data.queue : []) {
      queue.push({ ...x, status: 'pending', cfg: null });
    }
    // 重启时正在跑的任务已经丢失：只记 interrupted，不覆盖三天前的 lastDone。
    if (data?.running?.id) {
      interrupted = {
        id: data.running.id,
        at: new Date().toISOString(),
        mode: data.running.mode || '',
        prompt: data.running.prompt || '',
        reason: '插件重启，任务已中断',
      };
    }
    // 恢复后不自动开工；有未完成任务时让用户点「继续」。
    if (queue.length || interrupted) paused = true;
  } catch { /* ignore */ }
}

restore();

function tick() {
  if (paused || running || !queue.length) return;
  const item = queue.shift();
  if (inputsMissing(item.body)) {
    item.status = 'skipped';
    item.error = 'input-missing';
    item.finishedAt = new Date().toISOString();
    save();
    setTimeout(tick, 50);
    return;
  }
  item.status = 'running';
  item.startedAt = new Date().toISOString();
  running = item;
  save();
  Promise.resolve()
    .then(() => generateMedia(loadConfig(), item.body))
    .then((out) => {
      if (item.cancelRequested) {
        item.status = 'cancelled';
      } else {
        item.status = 'done';
        item.result = out;
        lastDone = { id: item.id, at: new Date().toISOString(), name: out.name };
      }
    })
    .catch((e) => {
      item.status = item.cancelRequested ? 'cancelled' : 'error';
      item.error = item.cancelRequested ? '' : String(e?.message || e);
    })
    .finally(() => {
      item.finishedAt = new Date().toISOString();
      running = null;
      save();
      setTimeout(tick, 50);
    });
}

export function enqueueMedia(_cfg, body = {}) {
  if (queue.length >= 20) throw new Error('生成队列已满（20 条），请等前面的任务完成');
  const id = 'mq-' + (++seq) + '-' + Date.now().toString(36);
  const staged = stageBody(body, id);
  const item = {
    id,
    status: 'pending',
    createdAt: new Date().toISOString(),
    mode: body.mode === 'video' ? 'video' : 'image',
    prompt: String(body.prompt || '').slice(0, 80),
    body: staged,
    cfg: null,
  };
  queue.push(item);
  paused = false;
  save();
  setTimeout(tick, 0);
  return mediaQueueStatus();
}

export function mediaQueueStatus() {
  return {
    paused,
    running: running ? { id: running.id, mode: running.mode, prompt: running.prompt, startedAt: running.startedAt } : null,
    pending: queue.map((x) => ({ id: x.id, mode: x.mode, prompt: x.prompt, createdAt: x.createdAt, status: x.status, error: x.error || '' })),
    lastDone,
    interrupted,
    capacity: 20,
  };
}

export function resumeMediaQueue() {
  paused = false;
  save();
  setTimeout(tick, 0);
  return mediaQueueStatus();
}

export function cancelMedia(id) {
  const key = String(id || '');
  const idx = queue.findIndex((x) => x.id === key);
  if (idx >= 0) {
    queue.splice(idx, 1);
    save();
    return { ok: true, removed: key, ...mediaQueueStatus() };
  }
  if (running && running.id === key) {
    running.cancelRequested = true;
    save();
    return { ok: true, cancelling: key, ...mediaQueueStatus() };
  }
  if (interrupted && interrupted.id === key) {
    interrupted = null;
    save();
    return { ok: true, removed: key, ...mediaQueueStatus() };
  }
  throw new Error('没有这个生成任务：' + key);
}

export function clearMediaQueue() {
  const removed = queue.splice(0, queue.length).map((x) => x.id);
  if (running) running.cancelRequested = true;
  interrupted = null;
  paused = false;
  save();
  return { removed, ...mediaQueueStatus() };
}
