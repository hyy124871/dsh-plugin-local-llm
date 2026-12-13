// 插件内置的本地媒体推理：stable-diffusion.cpp 引擎随包发布，
// 用插件媒体目录里的 SD-Turbo 在本机出图；视频用本地图像 + ffmpeg 运镜合成。
// 不依赖 ComfyUI、Python、云 API；首次生成会自动准备运行时，模型仍需在媒体页下载。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DATA_DIR, ensureDir, expandHome, writeJsonAtomicSync, loadConfig } from './settings.mjs';
import { safeChildPath } from './paths.mjs';
import { stopServer } from './runtime.mjs';
import { scanMedia } from './media.mjs';
import { findMediaFamily, mediaDefaultFrames, mediaDefaultFps, mediaDefaultSteps, mediaInputMode } from './media-catalog.mjs';
import { apiPublic, generateApiImage, generateApiVideo, resolveApiConfig, testApiProvider } from './media-api.mjs';
import { aiMetadata, insertPngText } from './privacy.mjs';
import { recipeById, recipeList, renderRecipe } from './media-recipes.mjs';
import { telaStatus, generateTelaMedia, detectTela, telaRuntimeState } from './tela.mjs';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLED_SD_DIR = path.join(PLUGIN_ROOT, 'assets', 'runtime', 'media', 'sd');
const BUNDLED_LEGACY_SD_DIR = path.join(PLUGIN_ROOT, 'assets', 'runtime', 'media', 'sd-legacy');
const RUNTIME_DIR = path.join(DATA_DIR, 'media', 'runtime', 'sd');
const FFMPEG_DIR = path.join(DATA_DIR, 'media', 'runtime', 'ffmpeg');
const RUNTIME_ZIP = path.join(RUNTIME_DIR, 'sd-win-vulkan.zip');
const OUTPUT_DIR = path.join(DATA_DIR, 'media', 'outputs');
const LOG_DIR = path.join(DATA_DIR, 'media', 'logs');
const RUNTIME_URLS = [
  'https://gh-proxy.com/https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1232-f02e588/sd-master-f02e588-bin-win-vulkan-x64.zip',
  'https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1232-f02e588/sd-master-f02e588-bin-win-vulkan-x64.zip',
];
const RUNTIME_VERSION = 'master-1232-f02e588';
const BUNDLED_RUNTIME_VERSION = 'master-1232-f02e588';
const LEGACY_RUNTIME_VERSION = 'master-1106-532d2c1';
const FFMPEG_URLS = [
  'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
  'https://gh-proxy.com/https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
];

export const API_IMAGE_ID = 'api-media-image';
export const API_VIDEO_ID = 'api-media-video';

let runtimeJob = null;
let ffmpegJob = null;
let current = null;

function mediaRoot(cfg) {
  const custom = cfg.media?.modelsDir;
  if (custom) return path.resolve(expandHome(custom));
  return path.join(DATA_DIR, 'media', 'models');
}

function exists(p) {
  try { return fs.existsSync(p); } catch { return false; }
}

/** 在 PATH 里找 ffmpeg；不在 PATH 时返回空串，避免把“命令不存在”误报成可用。 */
function findOnPath(name) {
  const exts = process.platform === 'win32'
    ? String(process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : [''];
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const p = path.join(dir, name + ext);
      if (exists(p)) return p;
    }
  }
  return '';
}

/**
 * ffmpeg 依次从：配置 media.ffmpegPath → 插件媒体目录自带的 ffmpeg →
 * 系统 PATH 查找。绝不再把开发者 D:\Loomy 之类的路径写进发布包。
 */
export function ffmpegPath(cfg = {}) {
  const configured = String(cfg.media?.ffmpegPath || process.env.DSH_FFMPEG_PATH || '').trim();
  const candidates = [];
  if (configured) candidates.push(expandHome(configured));
  const exeName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const bundled = walkFind(FFMPEG_DIR, [exeName]);
  if (bundled) candidates.push(bundled);
  candidates.push(
    path.join(FFMPEG_DIR, exeName),
    path.join(RUNTIME_DIR, 'ffmpeg.exe'),
    path.join(RUNTIME_DIR, 'ffmpeg', exeName),
  );
  for (const p of candidates) if (exists(p)) return p;
  return findOnPath(exeName);
}

function walkFind(dir, names, depth = 0) {
  if (!dir || depth > 5) return '';
  let list = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return ''; }
  for (const ent of list) {
    const p = path.join(dir, ent.name);
    if (ent.isFile() && names.includes(ent.name.toLowerCase())) return p;
  }
  for (const ent of list) {
    if (!ent.isDirectory()) continue;
    const p = walkFind(path.join(dir, ent.name), names, depth + 1);
    if (p) return p;
  }
  return '';
}

function pickBundledSdExe() {
  const latest = walkFind(BUNDLED_SD_DIR, ['sd-cli.exe', 'sd.exe']);
  const legacy = walkFind(BUNDLED_LEGACY_SD_DIR, ['sd-cli.exe', 'sd.exe']);
  // 新版 sd.cpp 才认识 HunyuanVideo / Ming / SenseNova；低显存机器也先给新版，
  // 旧版只作为新版缺失时的兜底，避免「驱动设置显示已升级、实际仍跑旧引擎」。
  return latest || legacy;
}

export function sdExePath() {
  // 发布包内置媒体引擎；数据目录的旧版只作为兜底。
  return pickBundledSdExe() || walkFind(RUNTIME_DIR, ['sd-cli.exe', 'sd.exe']);
}

function runtimePublic() {
  const exe = sdExePath();
  const job = runtimeJob;
  const legacy = Boolean(exe && exe.startsWith(BUNDLED_LEGACY_SD_DIR));
  const bundled = Boolean(exe && (exe.startsWith(BUNDLED_SD_DIR) || legacy));
  return {
    installed: Boolean(exe),
    bundled,
    version: legacy ? LEGACY_RUNTIME_VERSION : bundled ? BUNDLED_RUNTIME_VERSION : RUNTIME_VERSION,
    path: exe || BUNDLED_SD_DIR,
    downloading: Boolean(job && job.status === 'running'),
    percent: job ? Math.round(job.percent * 10) / 10 : (exe ? 100 : 0),
    error: job?.error || '',
  };
}

function pruneOutputs(maxFiles = 60, maxBytes = 2 * 1024 * 1024 * 1024) {
  try {
    ensureDir(OUTPUT_DIR);
    const rows = fs.readdirSync(OUTPUT_DIR).map((n) => {
      const file = path.join(OUTPUT_DIR, n);
      try {
        const st = fs.statSync(file);
        return { file, n, at: st.mtimeMs, size: st.size, dir: st.isDirectory() };
      } catch { return null; }
    }).filter(Boolean).sort((a, b) => b.at - a.at);
    // 清理超过 1 天的 LoRA 临时目录。
    for (const r of rows) {
      if (r.dir && /^\.lora/.test(r.n) && Date.now() - r.at > 24 * 60 * 60 * 1000) {
        try { fs.rmSync(r.file, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
    let total = 0;
    let count = 0;
    for (const r of rows) {
      if (r.dir) continue;
      count += 1;
      total += r.size;
      if (count > maxFiles || total > maxBytes) {
        try { fs.rmSync(r.file, { force: true }); } catch { /* ignore */ }
        total -= r.size;
        count -= 1;
      }
    }
  } catch { /* ignore */ }
}

let outputsCacheAt = 0;
let outputsCache = [];

function outputPublic(cfg) {
  if (Date.now() - outputsCacheAt < 60000 && outputsCache.length) return outputsCache;
  ensureDir(OUTPUT_DIR);
  pruneOutputs();
  let names = [];
  try { names = fs.readdirSync(OUTPUT_DIR); } catch { /* ignore */ }
  outputsCache = names
    .filter((n) => /\.(png|jpg|jpeg|webp|mp4|avi|webm)$/i.test(n))
    .map((n) => {
      const p = path.join(OUTPUT_DIR, n);
      let st = null;
      let meta = null;
      try { st = fs.statSync(p); } catch { /* ignore */ }
      try { meta = JSON.parse(fs.readFileSync(path.join(OUTPUT_DIR, n + '.json'), 'utf8')); } catch { /* ignore */ }
      const kind = /\.(mp4|avi|webm)$/i.test(n) ? 'video' : 'image';
      return {
        name: n,
        kind,
        bytes: st?.size || 0,
        at: st?.mtime?.toISOString?.() || '',
        url: '/api/local-llm/media-output?name=' + encodeURIComponent(n),
        prompt: meta?.prompt || '',
        modelName: meta?.modelName || '',
        familyId: meta?.familyId || '',
        backend: meta?.backend || 'local',
        remote: Boolean(meta?.remote),
        negative: meta?.negative || '',
        seed: meta?.seed ?? null,
        width: meta?.width || 0,
        height: meta?.height || 0,
        frames: meta?.frames || 0,
        fps: meta?.fps || 0,
        seconds: meta?.seconds || 0,
        steps: meta?.steps || 0,
        referenceCount: meta?.referenceCount || 0,
        recipeId: meta?.recipeId || '',
        recipeTitle: meta?.recipeTitle || '',
        elapsedMs: meta?.elapsedMs || 0,
        favorite: Boolean(meta?.favorite),
        hasMeta: Boolean(meta),
      };
    })
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, 80);
  outputsCacheAt = Date.now();
  return outputsCache;
}

function installedCheckpoints(cfg, familyId) {
  const root = mediaRoot(cfg);
  const dir = path.join(root, familyId);
  if (!exists(dir)) return [];
  try {
    return fs.readdirSync(dir)
      .filter((n) => /\.(safetensors|ckpt)$/i.test(n))
      .map((n) => path.join(dir, n))
      // safetensors 是 sd.cpp 的原生格式，优先；ckpt 作为兼容备份。
      .sort((a, b) => {
        const sa = /\.safetensors$/i.test(a) ? 1 : 0;
        const sb = /\.safetensors$/i.test(b) ? 1 : 0;
        return sb - sa;
      });
  } catch { return []; }
}

function installedFamily(cfg, familyId) {
  const f = scanMedia(cfg).find((x) => x.id === familyId);
  return f && f.installed ? f : null;
}

function componentFiles(fam) {
  return (fam.components || []).map((c) => ({
    ...c,
    file: path.join(fam.dir, path.basename(c.path)),
  }));
}

function pickTextEncoder(files) {
  const enc = files.filter((f) => f.target === 'text_encoders' && exists(f.file));
  return enc.find((f) => /qwen3vl|qwen2vl|qwen2\.5|qwen|ling|llm/i.test(path.basename(f.file))) || enc[0] || null;
}

function imageModelForFamily(fam) {
  const files = componentFiles(fam);
  const ckpt = files.find((f) => f.target === 'checkpoints' && exists(f.file));
  if (ckpt) {
    const isSenseNova = /^sensenova-/i.test(fam.id);
    return {
      familyId: fam.id,
      modelName: isSenseNova ? fam.name : (fam.id === 'sd-turbo-5.2g' ? 'SD-Turbo' : (fam.id === 'animatediff-sd15-v2' ? 'SD1.5' : fam.name)),
      model: ckpt.file,
      preset: isSenseNova ? 'sensenova' : (fam.id === 'sd-turbo-5.2g' ? 'turbo' : 'sd15'),
      loras: files.filter((f) => f.target === 'loras' && exists(f.file)),
    };
  }
  const diffusion = files.find((f) => (f.target === 'diffusion_models' || f.target === 'unet') && exists(f.file));
  const enc = pickTextEncoder(files);
  const vae = files.find((f) => f.target === 'vae' && !/audio/i.test(path.basename(f.file)) && exists(f.file));
  const vision = files.find((f) => (f.target === 'clip_vision' || /mmproj|vision|llm_vision/i.test(path.basename(f.file))) && exists(f.file));
  const tokenizer = files.find((f) => f.target === 'tokenizers' && exists(f.file));
  if (diffusion && enc && vae) {
    const isMing = /^ming-image/i.test(fam.id);
    return {
      familyId: fam.id,
      modelName: fam.name,
      preset: isMing ? 'ming' : 'qwen',
      diffusion: diffusion.file,
      llm: enc.file,
      vae: vae.file,
      vision: vision ? vision.file : '',
      tokenizer: tokenizer ? tokenizer.file : '',
      loras: files.filter((f) => f.target === 'loras' && exists(f.file)),
    };
  }
  return null;
}

function pickImageModel(cfg, familyId = '') {
  if (familyId) {
    const fam = installedFamily(cfg, familyId);
    return fam ? imageModelForFamily(fam) : null;
  }
  const turbo = installedFamily(cfg, 'sd-turbo-5.2g');
  if (turbo) {
    const model = imageModelForFamily(turbo);
    if (model) return model;
  }
  const sd15Family = installedFamily(cfg, 'animatediff-sd15-v2');
  if (sd15Family) {
    const model = imageModelForFamily(sd15Family);
    if (model) return model;
  }
  return null;
}

function pickVideoModel(cfg) {
  if (!installedFamily(cfg, 'animatediff-sd15-v2')) return null;
  const files = installedCheckpoints(cfg, 'animatediff-sd15-v2');
  const ckpt = files.find((p) => /v1-5-pruned|sd15|sd_1\.5/i.test(path.basename(p)));
  const motion = files.find((p) => /mm_sd|motion/i.test(path.basename(p)));
  if (!ckpt || !motion) return null;
  return { familyId: 'animatediff-sd15-v2', model: ckpt, motion, preset: 'sd15' };
}

function modelsPublic(cfg) {
  const families = scanMedia(cfg);
  const image = families.find((f) => f.id === 'sd-turbo-5.2g');
  const video = families.find((f) => f.id === 'animatediff-sd15-v2');
  const api = apiPublic(cfg);
  return {
    image: image ? {
      id: image.id, name: image.name, installed: image.installed,
      downloadedGB: image.downloadedGB, totalGB: image.totalGB,
    } : null,
    video: video ? {
      id: video.id, name: video.name, installed: video.installed,
      downloadedGB: video.downloadedGB, totalGB: video.totalGB,
    } : null,
    api,
  };
}

function apiModelEntries(cfg) {
  const api = resolveApiConfig(cfg);
  if (!api.enabled) return [];
  const out = [];
  if (api.imageModel) {
    out.push({
      id: API_IMAGE_ID,
      name: '云端图片 · ' + api.imageModel,
      mode: 'image',
      familyId: 'api-image',
      inputMode: 'image',
      defaultSteps: 0,
      defaultSize: api.imageSize,
      installed: true,
      backend: 'api',
    });
  }
  if (api.videoModel) {
    out.push({
      id: API_VIDEO_ID,
      name: '云端视频 · ' + api.videoModel,
      mode: 'video',
      familyId: 'api-video',
      inputMode: 'image',
      defaultSteps: 0,
      defaultFrames: Math.max(8, Math.min(240, api.videoSeconds * 24)),
      defaultFps: 24,
      defaultSeconds: api.videoSeconds,
      defaultSize: api.videoSize,
      installed: true,
      backend: 'api',
    });
  }
  return out;
}

export function mediaModelList(cfg) {
  const out = [];
  try {
    out.push(...apiModelEntries(cfg));
    const families = scanMedia(cfg);
    // 图片：所有已安装的图片家族都进 Harness 下拉；SD-Turbo 保留原来的 local-media-image id。
    // SD1.5 虽然归类是 video 家族，但其 checkpoint 本身可以当图片模型用（AnimateDiff 只是额外运动模块）。
    for (const f of families) {
      if (!f.installed || f.runnable === false || f.kind !== 'image' && f.id !== 'animatediff-sd15-v2') continue;
      const isTurbo = f.id === 'sd-turbo-5.2g';
      out.push({
        id: isTurbo ? 'local-media-image' : 'local-image-' + f.id,
        name: isTurbo ? 'SD-Turbo' : (f.id === 'animatediff-sd15-v2' ? 'SD1.5' : f.name),
        mode: 'image',
        familyId: f.id,
        inputMode: 'image',
        defaultSteps: mediaDefaultSteps(f),
        installed: true,
      });
    }
    // 视频：所有已安装且真正有视频权重的家族都进下拉；纯 T2V 标记 inputMode=none，
    // Harness 只给 text 能力，避免用户附图片后被静默忽略。AnimateDiff 仍是实验归档，不暴露。
    const preferred = [
      'wan2.2-ti2v-5b',
      'wan2.2-i2v-14b-q4km',
      'minimax-h3-turbo-8step',
      'minimax-h3-fl2va-pruned-int8',
      'minimax-h3-ref2va-turbo',
      'wan2.2-animate-14b',
      'wan2.1-t2v-1.3b',
      'wan2.2-t2v-14b-4step',
    ];
    const videos = families.filter((f) => f.kind === 'video' && f.installed && f.runnable !== false && f.id !== 'animatediff-sd15-v2');
    videos.sort((a, b) => {
      const ai = preferred.indexOf(a.id);
      const bi = preferred.indexOf(b.id);
      return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
    });
    for (const f of videos) {
      out.push({
        id: 'local-video-' + f.id,
        name: f.name,
        mode: 'video',
        familyId: f.id,
        inputMode: mediaInputMode(f),
        defaultSteps: mediaDefaultSteps(f),
        defaultFrames: mediaDefaultFrames(f),
        defaultFps: mediaDefaultFps(f),
        installed: true,
      });
    }
  } catch { /* ignore */ }
  return out;
}

export function mediaEngineStatus(cfg) {
  const telaInfo = detectTela(cfg);
  const telaState = telaRuntimeState();
  return {
    runtime: runtimePublic(),
    models: modelsPublic(cfg),
    api: apiPublic(cfg),
    tela: { ...telaInfo, ...telaState, port: telaState.port || telaInfo.port },
    recipes: recipeList(),
    outputs: outputPublic(cfg),
    current: current ? { ...current } : null,
    ffmpeg: Boolean(ffmpegPath(cfg)),
    ffmpegPath: ffmpegPath(cfg) || '',
    ffmpegJob: ffmpegJob ? { ...ffmpegJob } : null,
    outputDir: OUTPUT_DIR,
  };
}

function downloadProgress(res, total) {
  let done = 0;
  return {
    get done() { return done; },
    on(chunk) {
      done += chunk.length;
      if (runtimeJob) runtimeJob.percent = total ? Math.min(99, (done / total) * 100) : 0;
    },
  };
}

async function downloadRuntime() {
  if (sdExePath()) return sdExePath();
  if (runtimeJob && runtimeJob.status === 'running') {
    throw new Error('本地媒体引擎正在准备中，请稍候');
  }
  ensureDir(RUNTIME_DIR);
  runtimeJob = { status: 'running', percent: 0, error: '' };
  let lastErr = null;
  for (const url of RUNTIME_URLS) {
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
      const total = Number(res.headers.get('content-length')) || 30312081;
      const meter = downloadProgress(res, total);
      const tmp = RUNTIME_ZIP + '.part';
      const chunks = [];
      for await (const chunk of Readable.fromWeb(res.body)) {
        meter.on(chunk);
        chunks.push(Buffer.from(chunk));
      }
      fs.writeFileSync(tmp, Buffer.concat(chunks));
      fs.renameSync(tmp, RUNTIME_ZIP);
      runtimeJob.percent = 99;
      await extractZip(RUNTIME_ZIP, RUNTIME_DIR);
      const exe = sdExePath();
      if (!exe) throw new Error('解压后没有找到 sd-cli.exe');
      runtimeJob = { status: 'done', percent: 100, error: '' };
      return exe;
    } catch (e) {
      lastErr = e;
      try { fs.rmSync(RUNTIME_ZIP + '.part', { force: true }); } catch { /* ignore */ }
    }
  }
  runtimeJob = { status: 'error', percent: 0, error: lastErr?.message || '下载失败' };
  throw new Error('本地媒体引擎下载失败：' + (lastErr?.message || '未知错误'));
}

function extractZip(zip, dest) {
  return new Promise((resolve, reject) => {
    const quote = (s) => "'" + String(s).replace(/'/g, "''") + "'";
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Expand-Archive -LiteralPath ' + quote(zip) + ' -DestinationPath ' + quote(dest) + ' -Force'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let err = '';
    ps.stdout.on('data', () => {});
    ps.stderr.on('data', (b) => { err += b.toString(); });
    ps.on('error', reject);
    ps.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(err.trim() || ('Expand-Archive exit ' + code)));
    });
  });
}

/** 一键下载 ffmpeg 到 media/runtime/ffmpeg；有配置 sha256 时强制校验。 */
export async function ensureFfmpeg(cfg = {}) {
  const found = ffmpegPath(cfg);
  if (found) return found;
  if (process.platform !== 'win32') {
    throw new Error('当前系统没有 ffmpeg：请用包管理器安装（apt/brew），或设置 media.ffmpegPath');
  }
  if (ffmpegJob && ffmpegJob.status === 'running') throw new Error('ffmpeg 正在下载，请稍候');
  ensureDir(FFMPEG_DIR);
  ffmpegJob = { status: 'running', percent: 0, error: '' };
  const zip = path.join(FFMPEG_DIR, 'ffmpeg.zip');
  let lastErr = null;
  for (const url of FFMPEG_URLS) {
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
      const total = Number(res.headers.get('content-length')) || 100 * 1024 * 1024;
      const meter = downloadProgress(res, total);
      const chunks = [];
      for await (const chunk of Readable.fromWeb(res.body)) {
        meter.on(chunk);
        chunks.push(Buffer.from(chunk));
      }
      const buf = Buffer.concat(chunks);
      const expected = String(cfg.media?.ffmpegSha256 || '').trim().toLowerCase();
      if (expected) {
        const actual = crypto.createHash('sha256').update(buf).digest('hex');
        if (actual !== expected) throw new Error('ffmpeg 下载校验失败：sha256=' + actual);
      }
      fs.writeFileSync(zip, buf);
      ffmpegJob.percent = 99;
      await extractZip(zip, FFMPEG_DIR);
      const exe = walkFind(FFMPEG_DIR, ['ffmpeg.exe']);
      if (!exe) throw new Error('解压后没有找到 ffmpeg.exe');
      ffmpegJob = { status: 'done', percent: 100, error: '' };
      return exe;
    } catch (e) {
      lastErr = e;
      try { fs.rmSync(zip, { force: true }); } catch { /* ignore */ }
    }
  }
  ffmpegJob = { status: 'error', percent: 0, error: lastErr?.message || '下载失败' };
  throw new Error('ffmpeg 下载失败：' + (lastErr?.message || '未知错误'));
}

function sanitizePrompt(s) {  return String(s || '').replace(/\r/g, ' ').replace(/\n+/g, ' ').trim().slice(0, 900);
}

let activeMediaProc = null;

export function cancelMediaGeneration() {
  if (!activeMediaProc) return { ok: false, reason: '没有正在运行的媒体进程' };
  try {
    if (process.platform === 'win32' && activeMediaProc.pid) {
      const k = spawn('taskkill.exe', ['/pid', String(activeMediaProc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      k.on('error', () => { try { activeMediaProc?.kill(); } catch { /* ignore */ } });
    } else {
      try { activeMediaProc.kill('SIGKILL'); } catch { /* ignore */ }
    }
    return { ok: true, pid: activeMediaProc.pid };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

function runProcess(exe, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      cwd: opts.cwd || RUNTIME_DIR,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeMediaProc = child;
    const maxOutput = Math.max(32 * 1024, Number(opts.maxOutputChars) || 32 * 1024);
    let stdout = '';
    let stderr = '';
    let timer = null;
    let settled = false;
    let timedOut = false;
    const append = (current, b) => {
      const next = current + b.toString();
      return next.length > maxOutput ? next.slice(-maxOutput) : next;
    };
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(value);
    };
    const timeout = opts.timeoutMs || 20 * 60 * 1000;
    timer = setTimeout(() => {
      timedOut = true;
      // Windows 上 sd-cli 会拉起子进程；只 kill 父进程会让显存一直被占。
      if (process.platform === 'win32') {
        try {
          const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          killer.on('error', () => { try { child.kill(); } catch { /* ignore */ } });
        } catch { try { child.kill(); } catch { /* ignore */ } }
      } else {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
      // 给进程树 3 秒退出；仍不退出就直接拒绝，避免 Promise 永远挂住。
      setTimeout(() => finish(reject, new Error('生成超时（' + Math.round(timeout / 60000) + ' 分钟）')), 3000);
    }, timeout);
    child.stdout.on('data', (b) => {
      stdout = append(stdout, b);
      if (opts.onLine) b.toString().split(/\r?\n/).filter(Boolean).forEach((line) => {
        try { opts.onLine(line); } catch { /* ignore */ }
      });
    });
    child.stderr.on('data', (b) => {
      stderr = append(stderr, b);
      if (opts.onLine) b.toString().split(/\r?\n/).filter(Boolean).forEach((line) => {
        try { opts.onLine(line); } catch { /* ignore */ }
      });
    });
    child.on('error', (e) => { if (activeMediaProc === child) activeMediaProc = null; finish(reject, e); });
    child.on('close', (code) => {
      if (activeMediaProc === child) activeMediaProc = null;
      if (timedOut) return finish(reject, new Error('生成超时（' + Math.round(timeout / 60000) + ' 分钟）'));
      if (code === 0) return finish(resolve, { code, stdout, stderr });
      finish(reject, new Error('sd-cli 退出码 ' + code + '：' + (stderr || stdout).slice(-600)));
    });
  });
}

function writeLog(name, text) {
  try {
    ensureDir(LOG_DIR);
    fs.writeFileSync(path.join(LOG_DIR, name), text, 'utf8');
  } catch { /* ignore */ }
}

async function convertVideoToMp4(src, mp4, cfg = {}) {
  const ff = ffmpegPath(cfg);
  if (!ff) return '';
  try {
    await runProcess(ff, ['-y', '-i', src, '-map', '0:v:0', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', mp4], { timeoutMs: 10 * 60 * 1000 });
  } catch { return ''; }
  return exists(mp4) ? mp4 : '';
}

async function generateImage(cfg, body) {
  const model = pickImageModel(cfg, body.familyId);
  if (!model) {
    throw new Error(body.familyId
      ? '本地图片模型「' + body.familyId + '」权重不完整，请先在「下载模型」页补齐主模型、文本编码器和 VAE。'
      : '还没有可用的本地生图模型。请先在「下载模型」下载 SD-Turbo（约 4.9GB，本机 2GB 显存可 CPU 出图）。');
  }
  const isQwen = model.preset === 'qwen';
  const isMing = model.preset === 'ming';
  const isSenseNova = model.preset === 'sensenova';
  if (isMing && !model.tokenizer) {
    throw new Error('Ming-Image 缺少 Ling tokenizer.json，请重新下载完整模型（组件 tokenizers）');
  }
  const maxSide = isSenseNova ? 2048 : isMing ? 2048 : isQwen ? 1536 : 768;
  const align = isSenseNova ? 32 : isMing ? 16 : 8;
  const fit = (n, fallback) => {
    const v = Math.max(256, Math.min(maxSide, Math.round(Number(n) || fallback)));
    return Math.max(align, Math.round(v / align) * align);
  };
  const width = isSenseNova ? fit(body.width, 2048) : fit(body.width, 512);
  const height = isSenseNova ? fit(body.height, 2048) : fit(body.height, 512);
  const defaultSteps = mediaDefaultSteps(model.familyId) || (isQwen ? 20 : isSenseNova ? 50 : isMing ? 12 : 4);
  const steps = Math.max(1, Math.min(isSenseNova ? 60 : isQwen || isMing ? 60 : 30, Number(body.steps) || defaultSteps));
  const cfgScale = isSenseNova
    ? (Number(body.cfgScale) || 4)
    : isMing
      ? (Number(body.cfgScale) || 1)
      : isQwen
        ? (/turbo|lightning/i.test(model.familyId) ? 1 : (Number(body.cfgScale) || 6))
        : (model.preset === 'turbo' ? 1 : (Number(body.cfgScale) || 5));
  const seed = Number(body.seed) >= 0 ? Math.floor(Number(body.seed)) : Math.floor(Math.random() * 2147483647);
  const out = path.join(OUTPUT_DIR, 'img-' + Date.now().toString(36) + '-' + seed + '.png');
  ensureDir(OUTPUT_DIR);
  const promptForLog = sanitizePrompt(body.prompt);
  const negativeForLog = sanitizePrompt(body.negative || 'low quality, blurry, deformed, text, watermark');
  const common = [
    '-p', promptForLog,
    '-n', negativeForLog,
    '-W', String(width), '-H', String(height),
    '--steps', String(steps), '--cfg-scale', String(cfgScale), '-s', String(seed),
  ];
  let baseArgs;
  if (isSenseNova) {
    baseArgs = ['-M', 'img_gen', '--model', model.model, ...common,
      '--flow-shift', '3', '--sampling-method', 'euler', '--rng', 'cuda', '--offload-to-cpu'];
  } else if (isQwen) {
    baseArgs = ['-M', 'img_gen', '--diffusion-model', model.diffusion, '--vae', model.vae, '--llm', model.llm, ...common,
      '--vae-tiling', '--offload-to-cpu', '--backend', 'vulkan0'];
  } else if (isMing) {
    baseArgs = ['-M', 'img_gen', '--diffusion-model', model.diffusion, '--vae', model.vae, '--llm', model.llm,
      ...(model.tokenizer ? ['--tokenizer', model.tokenizer] : []), ...common,
      '--vae-tiling', '--offload-to-cpu', '--backend', 'vulkan0'];
  } else {
    baseArgs = ['-M', 'img_gen', '--model', model.model, ...common,
      ...(model.preset === 'sd15'
        ? ['--sampling-method', 'dpm++2m', '--backend', 'cpu', '--params-backend', 'cpu', '--auto-fit', 'off', '--threads', '4']
        : ['--vae-tiling', '--offload-to-cpu', '--backend', 'vulkan0'])];
  }
  baseArgs.push('-o', out);
  let loraDir = '';
  const loras = model.loras || [];
  if (loras.length) {
    try {
      loraDir = path.join(OUTPUT_DIR, '.lora-img-' + Date.now().toString(36));
      fs.mkdirSync(loraDir, { recursive: true });
      for (const l of loras) {
        const dst = path.join(loraDir, path.basename(l.file));
        try { fs.linkSync(l.file, dst) } catch { fs.copyFileSync(l.file, dst) }
      }
      baseArgs.push('--lora-model-dir', loraDir, '--lora-apply-mode', 'at_runtime');
    } catch { loraDir = '' }
  }
  // 以图生图：SD 家族走 init image（-i + --strength）；Qwen-Image 2.1 是
  // reference-editing 架构，必须走 -r 参考图，--strength 不控制保真度。
  if (body.initImage) {
    if (isQwen) {
      baseArgs.push('-r', body.initImage);
      if (model.vision) baseArgs.push('--llm_vision', model.vision);
    } else {
      baseArgs.push('-i', body.initImage, '--strength', String(Math.max(0.1, Math.min(1, Number(body.strength) || 0.55))));
    }
  }
  const runLog = [];
  const note = (line) => {
    runLog.push(line);
    if (runLog.length > 600) runLog.shift();
    if (current) {
      current.lastLine = line.slice(0, 160);
      const m = line.match(/(\d+)\s*\/\s*(\d+)\s*-\s*\d+(?:\.\d+)?\s*s\/it/);
      if (m && Number(m[2]) > 0) current.percent = Math.round(Math.max(current.percent || 2, Math.min(94, 2 + (Number(m[1]) / Number(m[2])) * 88)));
    }
  };
  const tryArgs = (args) => runProcess(sdExePath(), args, {
    timeoutMs: 30 * 60 * 1000,
    onLine: note,
  });
  const log = [];
  try {
    log.push('vulkan attempt');
    await tryArgs(baseArgs);
  } catch (e) {
    log.push('vulkan failed: ' + e.message);
    log.push('cpu retry');
    const cpuArgs = baseArgs.filter((a, i) => !(a === '--backend' || (i > 0 && baseArgs[i - 1] === '--backend')));
    cpuArgs.push('--threads', '4', '--backend', 'cpu');
    await tryArgs(cpuArgs);
  } finally {
    if (loraDir) { try { fs.rmSync(loraDir, { recursive: true, force: true }) } catch { /* ignore */ } }
  }
  writeLog('img-' + path.basename(out, '.png') + '.log',
    'family=' + model.familyId + '\nmodel=' + (model.model || model.diffusion) + '\nseed=' + seed + '\nsize=' + width + 'x' + height + '\nsteps=' + steps
    + '\nprompt=' + promptForLog + '\nnegative=' + negativeForLog
    + '\ninit=' + (body.initImage || '') + '\nstrength=' + (body.initImage ? String(Math.max(0.1, Math.min(1, Number(body.strength) || 0.55))) : '')
    + '\nattempts=' + log.join(' | ')
    + '\n--- sd-cli ---\n' + runLog.join('\n'));
  if (!exists(out)) throw new Error('sd-cli 没有生成图片文件');
  // A10-014：默认写入 AI 生成标识；关掉开关时保持原图不改。
  try {
    if (loadConfig().privacy?.aiMark !== false) {
      const marked = insertPngText(fs.readFileSync(out), aiMetadata({ model: model.modelName || model.familyId }));
      if (marked.length) fs.writeFileSync(out, marked);
    }
  } catch { /* 元数据失败不影响出图 */ }
  return { kind: 'image', file: out, name: path.basename(out), seed, width, height, steps, familyId: model.familyId, modelName: model.modelName, inputImage: Boolean(body.initImage), log: log.join('\n') };
}

function videoFamilyFiles(cfg, familyId) {
  const fam = scanMedia(cfg).find((f) => f.id === familyId);
  if (!fam) throw new Error('没有找到视频模型：' + familyId);
  if (!fam.installed) throw new Error('视频模型「' + fam.name + '」还没下载完整，请先在「下载模型」页下载');
  const files = (fam.components || []).map((c) => ({
    target: c.target,
    label: c.label || '',
    file: path.join(fam.dir, path.basename(c.path)),
  }));
  for (const f of files) if (!exists(f.file)) throw new Error('缺少权重文件：' + path.basename(f.file));
  const diff = files.find((f) => f.target === 'diffusion_models' || f.target === 'unet');
  const encs = files.filter((f) => f.target === 'text_encoders');
  const enc = encs.find((f) => /qwen|umt5/i.test(path.basename(f.file)))
    || encs.find((f) => !/byt5/i.test(path.basename(f.file)))
    || encs[0];
  const t5 = encs.find((f) => /byt5|t5xxl/i.test(path.basename(f.file)));
  const vaes = files.filter((f) => f.target === 'vae');
  const vae = vaes.find((f) => !/audio/i.test(path.basename(f.file))) || vaes[0];
  const audioVae = vaes.find((f) => /audio/i.test(path.basename(f.file)));
  const loras = files.filter((f) => f.target === 'loras');
  if (!diff || !enc || !vae) throw new Error('视频模型文件不完整：需要主模型、文本编码器和 VAE');
  return { fam, diff, enc, t5, vae, audioVae, loras, files };
}

/** MiniMax H3 架构要求 (N-5) % 17 == 0，吸附到 5/22/39/56/73/90。 */
export function fitH3Frames(n) {
  const v = Math.max(5, Math.min(90, Number(n) || 22));
  return 5 + Math.round((v - 5) / 17) * 17;
}

async function generateModelVideo(cfg, body) {
  const familyId = String(body.familyId || '').trim();
  if (!familyId) throw new Error('请先选择视频模型');
  const set = videoFamilyFiles(cfg, familyId);
  const fam = set.fam;
  if (fam.runnable === false) throw new Error('「' + fam.name + '」目前只做下载归档：自带 sd.cpp 还没实现这个视频架构，不能生成。已接入的是 MiniMax H3、Wan 2.2、HunyuanVideo 1.5。');
  const isH3 = fam.vendor === 'MiniMax' || /minimax|h3/i.test(fam.id);
  const isWan = /wan/i.test(fam.id);
  const isHunyuan = /hunyuan/i.test(fam.id);
  if (isHunyuan && !set.t5) throw new Error('HunyuanVideo 1.5 缺少 ByT5 字形编码器（byt5_small_glyphxl_fp16.safetensors），请重新下载完整模型');
  if (!isH3 && !isWan && !isHunyuan) throw new Error('「' + fam.name + '」还没有接入真实视频推理，请选择 MiniMax H3、Wan 或 HunyuanVideo 1.5');
  const inputMode = mediaInputMode(fam);
  const initImages = (Array.isArray(body.initImages) ? body.initImages : []).filter(Boolean);
  if (!initImages.length && body.initImage) initImages.push(body.initImage);
  const maxSide = isHunyuan ? 1280 : 1024;
  const width = Math.max(256, Math.min(maxSide, Number(body.width) || (isHunyuan ? 1280 : 512)));
  const height = Math.max(256, Math.min(maxSide, Number(body.height) || (isHunyuan ? 720 : 512)));
  const frames = isH3
    ? fitH3Frames(Number(body.frames) || mediaDefaultFrames(fam))
    : Math.max(isHunyuan ? 33 : 8, Math.min(isHunyuan ? 121 : 96, Number(body.frames) || mediaDefaultFrames(fam)));
  const fps = Math.max(4, Math.min(isHunyuan ? 30 : 24, Number(body.fps) || mediaDefaultFps(fam)));
  const steps = Math.max(2, Math.min(isHunyuan ? 60 : 40, Number(body.steps) || mediaDefaultSteps(fam)));
  const seed = Number(body.seed) >= 0 ? Math.floor(Number(body.seed)) : Math.floor(Math.random() * 2147483647);
  const stamp = Date.now().toString(36) + '-' + seed;
  ensureDir(OUTPUT_DIR);
  const src = path.join(OUTPUT_DIR, 'vid-' + stamp + '.webm');
  const mp4 = path.join(OUTPUT_DIR, 'vid-' + stamp + '.mp4');
  const args = ['-M', 'vid_gen', '--diffusion-model', set.diff.file, '--vae', set.vae.file,
    '-p', sanitizePrompt(body.prompt), '-n', sanitizePrompt(body.negative || 'low quality, blurry, deformed, watermark'),
    '-W', String(width), '-H', String(height), '--video-frames', String(frames), '--fps', String(fps),
    '--steps', String(steps), '-s', String(seed), '--offload-to-cpu', '--rng', 'cpu', '-o', src];
  // 以图生视频：按架构语义传参，不再只认 Wan TI2V。
  // Wan 2.2 TI2V/I2V 用单图首帧；H3 FL2VA 用首帧 + 尾帧；H3 Ref2VA 用可重复的 -r 参考图。
  if (initImages.length) {
    if (inputMode === 'first') {
      args.push('-i', initImages[0]);
    } else if (inputMode === 'first-last') {
      // H3 FL2VA 支持只给首帧；给两张时第一张首帧、第二张尾帧。
      args.push('-i', initImages[0]);
      if (initImages.length > 1) args.push('--end-img', initImages[1]);
    } else if (inputMode === 'reference') {
      for (const img of initImages.slice(0, 2)) args.push('-r', img);
    } else if (inputMode === 'reference-video') {
      throw new Error('「' + fam.name + '」需要参考视频 + 角色图，不能只用一张图片；请改用 Wan 2.2 TI2V 5B 或 H3 参考图档。');
    } else {
      throw new Error('「' + fam.name + '」是纯文生视频模型，不支持以图生视频；请选择 Wan 2.2 TI2V 5B、Wan 2.2 I2V 14B 或 H3 的图生视频档。');
    }
  }
  if (isH3) {
    if (set.audioVae) args.push('--audio-vae', set.audioVae.file);
    args.push('--llm', set.enc.file, '--cfg-scale', '1.0');
    args.push('--backend', 'cpu', '--params-backend', 'disk');
  } else if (isHunyuan) {
    // HunyuanVideo 1.5：Qwen2.5-VL 走 --llm，ByT5 字形编码器走 --t5xxl。
    args.push('--llm', set.enc.file);
    if (set.t5) args.push('--t5xxl', set.t5.file);
    args.push('--cfg-scale', String(Number(body.cfgScale) || 6), '--sampling-method', 'euler', '--flow-shift', '9');
    // 不强制 CPU；让 sd.cpp 用 Vulkan，失败时用户可在日志里看到并切 CPU。
  } else {
    args.push('--t5xxl', set.enc.file, '--cfg-scale', '5');
    args.push('--backend', 'cpu');
  }
  let loraDir = '';
  if (set.loras.length) {
    loraDir = path.join(OUTPUT_DIR, '.lora-' + stamp);
    try {
      fs.mkdirSync(loraDir, { recursive: true });
      for (const l of set.loras) {
        const dst = path.join(loraDir, path.basename(l.file));
        try { fs.linkSync(l.file, dst) } catch { fs.copyFileSync(l.file, dst) }
      }
      args.push('--lora-model-dir', loraDir, '--lora-apply-mode', 'at_runtime');
    } catch { loraDir = '' }
  }
  const runLog = [];
  const note = (line) => {
    runLog.push(line);
    if (runLog.length > 800) runLog.shift();
    if (current) {
      current.lastLine = line.slice(0, 180);
      const m = line.match(/(\d+)\s*\/\s*(\d+)(?:\s*-\s*\d+(?:\.\d+)?\s*s\/it)?/);
      if (m && Number(m[2]) > 0) current.percent = Math.round(Math.max(current.percent || 2, Math.min(94, 2 + (Number(m[1]) / Number(m[2])) * 88)));
    }
  };
  const started = Date.now();
  try {
    await runProcess(sdExePath(), args, { timeoutMs: 6 * 60 * 60 * 1000, onLine: note });
  } finally {
    if (loraDir) { try { fs.rmSync(loraDir, { recursive: true, force: true }) } catch { /* ignore */ } }
  }
  if (!exists(src)) throw new Error('视频引擎没有生成视频文件');
  if (current) { current.percent = 96; current.lastLine = '正在封装 mp4…' }
  const out = (await convertVideoToMp4(src, mp4, cfg)) || src;
  if (out !== src) { try { fs.rmSync(src, { force: true }) } catch { /* ignore */ } }
  writeLog('vid-' + stamp + '.log', 'family=' + fam.id + '\nargs=' + args.join(' ') + '\n--- sd-cli ---\n' + runLog.join('\n'));
  return {
    kind: 'video', file: out, name: path.basename(out), seed, width, height, frames, steps, fps,
    familyId: fam.id, modelName: fam.name, elapsedMs: Date.now() - started, inputImage: Boolean(initImages.length),
  };
}

async function generateVideo(cfg, body = {}) {
  const ff = ffmpegPath(cfg);
  if (!ff) throw new Error('没有找到 ffmpeg，无法合成视频。请安装 ffmpeg 到 PATH，或在设置页 media.ffmpegPath 指定可执行文件路径。');
  const width = Math.max(256, Math.min(768, Number(body.width) || 512));
  const height = Math.max(256, Math.min(768, Number(body.height) || 512));
  const frames = Math.max(8, Math.min(48, Number(body.frames) || 24));
  const fps = Math.max(4, Math.min(16, Number(body.fps) || 8));
  const steps = Math.max(1, Math.min(12, Number(body.steps) || 4));
  const seed = Number(body.seed) >= 0 ? Math.floor(Number(body.seed)) : Math.floor(Math.random() * 2147483647);
  const started = Date.now();
  if (current) {
    current.percent = 4;
    current.lastLine = '正在生成 ' + width + '×' + height + ' 静帧（SD-Turbo ' + steps + ' 步）…';
  }
  const still = await generateImage(cfg, {
    prompt: body.prompt,
    negative: body.negative,
    width, height, steps, seed,
  });
  if (current) {
    current.percent = 62;
    current.lastLine = '静帧完成，正在用 ffmpeg 做 ' + frames + ' 帧运镜…';
  }
  const stamp = Date.now().toString(36) + '-' + seed;
  const out = path.join(OUTPUT_DIR, 'vid-' + stamp + '.mp4');
  const zoompan = "zoompan=z='min(zoom+0.0045,1.14)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=" + frames + ':s=' + width + 'x' + height + ':fps=' + fps;
  const log = [];
  const note = (line) => {
    log.push(line);
    if (log.length > 300) log.shift();
    if (current) current.lastLine = line.slice(0, 160);
  };
  const aiArgs = cfg.privacy && cfg.privacy.aiMark === false
    ? []
    : ['-metadata', 'title=AI generated', '-metadata', 'comment=AI-Generated=true'];
  await runProcess(ff, ['-y', '-i', still.file, '-vf', zoompan, '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', ...aiArgs, out], {
    timeoutMs: 20 * 60 * 1000,
    onLine: note,
  });
  try { fs.rmSync(still.file, { force: true }) } catch { /* ignore */ }
  if (!exists(out)) throw new Error('ffmpeg 没有生成视频文件');
  if (current) { current.percent = 96; current.lastLine = '正在收尾…' }
  writeLog('vid-' + stamp + '.log', 'still=' + still.name + '\nzoompan=' + zoompan + '\n--- ffmpeg ---\n' + log.join('\n'));
  return {
    kind: 'video', file: out, name: path.basename(out), seed, width, height, frames, steps, fps,
    modelName: 'SD-Turbo 静帧 + 运镜', elapsedMs: Date.now() - started,
  };
}

async function generateApiMedia(cfg, body, started = Date.now()) {
  const a = resolveApiConfig(cfg);
  const mode = body.mode === 'video' ? 'video' : 'image';
  const stamp = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  ensureDir(OUTPUT_DIR);
  if (mode === 'image') {
    if (current) { current.percent = 8; current.lastLine = '正在请求云端图片模型…' }
    const out = await generateApiImage(cfg, {
      ...body,
      size: body.size || a.imageSize,
      prompt: body.prompt,
    });
    const file = path.join(OUTPUT_DIR, 'img-api-' + stamp + '.' + out.ext);
    fs.writeFileSync(file, out.bytes);
    writeLog('img-api-' + stamp + '.log', 'backend=api\nmodel=' + out.model + '\nsize=' + (body.size || a.imageSize)
      + '\nreferences=' + out.referenceCount + '\ntransport=' + out.transport + '\nprompt=' + sanitizePrompt(body.prompt));
    return {
      kind: 'image', file, name: path.basename(file), seed: null,
      width: out.width || Number(String(body.size || a.imageSize).split('x')[0]) || 0,
      height: out.height || Number(String(body.size || a.imageSize).split('x')[1]) || 0,
      steps: 0, familyId: 'api-image', modelName: out.model, inputImage: Boolean(out.referenceCount),
      backend: 'api', remote: true, referenceCount: out.referenceCount,
      revisedPrompt: out.revisedPrompt || '', elapsedMs: Date.now() - started,
    };
  }
  if (current) { current.percent = 4; current.lastLine = '正在提交云端视频任务…' }
  const out = await generateApiVideo(cfg, {
    ...body,
    size: body.size || a.videoSize,
    seconds: Number(body.seconds) || a.videoSeconds,
    onProgress: (percent, label) => {
      if (current) { current.percent = percent; current.lastLine = String(label || '').slice(0, 180) }
    },
  });
  const file = path.join(OUTPUT_DIR, 'vid-api-' + stamp + '.' + out.ext);
  fs.writeFileSync(file, out.bytes);
  writeLog('vid-api-' + stamp + '.log', 'backend=api\nmodel=' + out.model + '\ntask=' + (out.taskId || '')
    + '\nsize=' + (body.size || a.videoSize) + '\nseconds=' + out.seconds + '\nreferences=' + out.referenceCount + '\nprompt=' + sanitizePrompt(body.prompt));
  const fps = Math.max(8, Math.min(30, Number(body.fps) || 24));
  return {
    kind: 'video', file, name: path.basename(file), seed: null,
    width: out.width || Number(String(body.size || a.videoSize).split('x')[0]) || 0,
    height: out.height || Number(String(body.size || a.videoSize).split('x')[1]) || 0,
    frames: Math.max(1, Math.round((Number(out.seconds) || a.videoSeconds) * fps)), fps,
    seconds: Number(out.seconds) || a.videoSeconds, steps: 0,
    familyId: 'api-video', modelName: out.model, inputImage: Boolean(out.referenceCount),
    backend: 'api', remote: true, referenceCount: out.referenceCount, taskId: out.taskId || '',
    elapsedMs: Date.now() - started,
  };
}

/** 测试云端 API 的连通性和模型列表；不会实际生成一张图。 */
export async function mediaApiTest(cfg) {
  return testApiProvider(cfg);
}

export async function ensureMediaRuntime() {
  return downloadRuntime();
}

export async function generateMedia(cfg, body = {}) {
  if (current && current.status === 'running') throw new Error('已有生成任务在进行，请等它完成');
  if (body.recipeId) {
    const recipe = recipeById(body.recipeId);
    if (!recipe) throw new Error('没有找到玩法：' + body.recipeId);
    const rendered = renderRecipe(recipe, body.recipeSlots || {});
    body = {
      ...body,
      mode: body.mode || recipe.kind,
      prompt: rendered.prompt + (String(body.extraPrompt || '').trim() ? '。' + String(body.extraPrompt).trim() : ''),
      recipeTitle: recipe.title,
      size: body.size || recipe.size,
      seconds: body.seconds || recipe.seconds,
    };
  }
  const apiMode = body.backend === 'api' || body.familyId === API_IMAGE_ID || body.familyId === API_VIDEO_ID;
  if (apiMode && cfg.supply?.offlineOnly === true) throw new Error('纯本地模式已开启：已禁止云端媒体生成，请先在「性能与资源」关闭纯本地模式。');
  const telaMode = !apiMode && (body.backend === 'tela' || body.familyId === 'tela-video' || body.familyId === 'tela-image');
  const mode = body.familyId === API_VIDEO_ID ? 'video' : body.familyId === API_IMAGE_ID ? 'image' : (body.mode === 'video' ? 'video' : 'image');
  // 云端 API 不占本机显存，不需要停掉文本模型；只有本地图片/视频推理才让位。
  if (!apiMode && cfg.lab?.mediaKeepText !== true) {
    try { await stopServer() } catch { /* 没有运行中的文本服务时忽略 */ }
  }
  const t0 = Date.now();
  current = {
    status: 'running', mode, startedAt: new Date().toISOString(),
    prompt: sanitizePrompt(body.prompt).slice(0, 120), lastLine: '', percent: 2,
    backend: apiMode ? 'api' : telaMode ? 'tela' : 'local',
    familyId: body.familyId || '', modelName: body.familyName || '',
    inputImage: Boolean(body.initImage || (Array.isArray(body.initImages) && body.initImages.length)),
    width: Number(body.width) || 512, height: Number(body.height) || 512,
    frames: Number(body.frames) || (mode === 'video' ? 24 : 0),
    steps: Number(body.steps) || (mode === 'video' ? 4 : 4),
    fps: Number(body.fps) || (mode === 'video' ? 8 : 0),
  };
  try {
    let out;
    if (apiMode) {
      if (current) {
        current.modelName = resolveApiConfig(cfg).imageModel && mode === 'image'
          ? resolveApiConfig(cfg).imageModel : resolveApiConfig(cfg).videoModel;
      }
      out = await generateApiMedia(cfg, { ...body, mode }, t0);
    } else if (telaMode) {
      if (current) current.modelName = 'Tela / MiniMax-H3';
      out = await generateTelaMedia(cfg, { ...body, mode }, OUTPUT_DIR, {
        onProgress: (p) => {
          if (!current) return;
          current.percent = Math.max(0, Math.min(99, Number(p.percent) || 0));
          current.lastLine = String(p.stage || p.status || '');
        },
      });
    } else {
      await downloadRuntime();
      if (mode === 'video') {
        const fam = findMediaFamily(body.familyId);
        if (fam) { current.familyId = fam.id; current.modelName = fam.name }
      }
      out = mode === 'video'
        ? (body.familyId ? await generateModelVideo(cfg, body) : await generateVideo(cfg, body))
        : await generateImage(cfg, body);
    }
    current = {
      status: 'done', mode, startedAt: current.startedAt,
      finishedAt: new Date().toISOString(), elapsedMs: Date.now() - t0,
      name: out.name, percent: 100,
      backend: out.backend || (apiMode ? 'api' : telaMode ? 'tela' : 'local'),
      familyId: out.familyId || current.familyId || '',
      modelName: out.modelName || current.modelName || '',
      inputImage: Boolean(out.inputImage),
      width: out.width, height: out.height, frames: out.frames || 0, fps: out.fps || 0,
    };
    writeJsonAtomicSync(path.join(OUTPUT_DIR, out.name + '.json'), {
      name: out.name,
      kind: out.kind || mode,
      prompt: sanitizePrompt(body.prompt).slice(0, 400),
      modelName: out.modelName || current.modelName || '',
      familyId: out.familyId || current.familyId || '',
      backend: out.backend || (apiMode ? 'api' : telaMode ? 'tela' : 'local'),
      remote: Boolean(out.remote),
      negative: sanitizePrompt(body.negative || '').slice(0, 240),
      seed: out.seed,
      width: out.width,
      height: out.height,
      steps: out.steps,
      frames: out.frames || 0,
      fps: out.fps || 0,
      seconds: out.seconds || 0,
      referenceCount: out.referenceCount || 0,
      revisedPrompt: out.revisedPrompt || '',
      taskId: out.taskId || '',
      recipeId: body.recipeId || '',
      recipeTitle: body.recipeTitle || '',
      elapsedMs: Date.now() - t0,
      createdAt: new Date().toISOString(),
    });
    outputsCacheAt = 0;
    return {
      ok: true,
      mode,
      name: out.name,
      url: '/api/local-llm/media-output?name=' + encodeURIComponent(out.name),
      elapsedMs: Date.now() - t0,
      seed: out.seed,
      width: out.width,
      height: out.height,
      frames: out.frames || 0,
      fps: out.fps || 0,
      seconds: out.seconds || 0,
      steps: out.steps,
      familyId: out.familyId || '',
      modelName: out.modelName || '',
      inputImage: Boolean(out.inputImage),
      backend: out.backend || (apiMode ? 'api' : telaMode ? 'tela' : 'local'),
      remote: Boolean(out.remote),
      referenceCount: out.referenceCount || 0,
      recipeId: body.recipeId || '',
      recipeTitle: body.recipeTitle || '',
      engine: apiMode ? 'media-api' : telaMode ? 'tela' : 'stable-diffusion.cpp',
    };
  } catch (e) {
    current = { status: 'error', mode, backend: apiMode ? 'api' : telaMode ? 'tela' : 'local', error: e.message, startedAt: current.startedAt, elapsedMs: Date.now() - t0 };
    throw e;
  }
}

export function mediaOutputPath(name) {
  const p = safeChildPath(OUTPUT_DIR, String(name || ''));
  if (!p) return '';
  return exists(p) ? p : '';
}

export function mediaOutputMime(name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.html' || ext === '.htm') return 'text/html; charset=utf-8';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.avi') return 'video/x-msvideo';
  return 'application/octet-stream';
}

/** N17：画廊查询与收藏/删除；元数据只来自生成时落盘的 sidecar。 */
export function mediaGallery(opts = {}) {
  const all = outputPublic(loadConfig());
  const kind = String(opts.kind || '').trim();
  const q = String(opts.query || '').trim().toLowerCase();
  const onlyFav = Boolean(opts.favorite);
  return all.filter((x) => {
    if (kind && x.kind !== kind) return false;
    if (onlyFav && !x.favorite) return false;
    if (q && !(`${x.name} ${x.prompt} ${x.modelName}`.toLowerCase().includes(q))) return false;
    return true;
  });
}

export function setMediaFavorite(name, favorite) {
  const base = path.basename(String(name || ''));
  const file = path.join(OUTPUT_DIR, base + '.json');
  if (!exists(file)) throw new Error('这条生成记录没有元数据，无法收藏');
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error('元数据损坏'); }
  meta.favorite = Boolean(favorite);
  writeJsonAtomicSync(file, meta);
  outputsCacheAt = 0;
  return { name: base, favorite: meta.favorite };
}

export function deleteMediaOutput(name) {
  const p = mediaOutputPath(name);
  if (!p) throw new Error('文件不存在');
  fs.rmSync(p, { force: true });
  try { fs.rmSync(path.join(OUTPUT_DIR, path.basename(String(name)) + '.json'), { force: true }); } catch { /* ignore */ }
  outputsCacheAt = 0;
  return { name: String(name), deleted: true };
}

