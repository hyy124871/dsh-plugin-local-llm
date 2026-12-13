// 驱动设置：把「内置 / 可选运行时」的状态、按需下载和本地安装包统一到一处。
//
// 约束：
// - 只写插件自己的 DATA_DIR/runtime，不碰用户源码目录；
// - 下载先落 .part，校验通过后再替换；安装包必须能在里面找到目标可执行文件；
// - Stratum /Magnitude /Tela 的官方二进制并不都随包发布，没给下载源时明确报错，不伪造成功。

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DATA_DIR, ensureDir } from './settings.mjs';
import { detectRuntime, runtimeJobInfo, downloadRuntime } from './runtime.mjs';
import { detectStratum, resetStratumCache } from './stratum.mjs';
import { detectTela } from './tela.mjs';
import { sdExePath, mediaEngineStatus, ensureMediaRuntime, ffmpegPath, ensureFfmpeg } from './media-engine.mjs';

const DRIVER_ROOT = path.join(DATA_DIR, 'runtime');
const MAX_PACKAGE_BYTES = 1536 * 1024 * 1024;
const packageJobs = new Map();

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function findFile(dir, names, depth = 5) {
  const wanted = new Set(names.map((n) => String(n).toLowerCase()));
  function walk(cur, left) {
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return ''; }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isFile() && wanted.has(ent.name.toLowerCase())) return full;
    }
    if (left <= 0) return '';
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const hit = walk(path.join(cur, ent.name), left - 1);
      if (hit) return hit;
    }
    return '';
  }
  return walk(dir, depth);
}

function magnitudeCandidates(cfg = {}) {
  return [
    String(cfg.runtime?.magnitudePath || '').trim(),
    String(process.env.DSH_MAGNITUDE_PATH || '').trim(),
    path.join(DRIVER_ROOT, 'magnitude'),
  ].filter(Boolean);
}

export function detectMagnitude(cfg = {}) {
  for (const cand of magnitudeCandidates(cfg)) {
    if (!cand) continue;
    let exe = '';
    try {
      if (fs.statSync(cand).isFile()) {
        const base = path.basename(cand).toLowerCase();
        if (base === 'magnitude-server.exe' || base === 'magnitude.exe' || base === 'magnitude-server') exe = path.resolve(cand);
      } else {
        exe = findFile(cand, ['magnitude-server.exe', 'magnitude.exe', 'magnitude-server']);
      }
    } catch { /* ignore */ }
    if (exe) {
      const dir = path.dirname(exe);
      let version = '';
      try { version = fs.readFileSync(path.join(dir, 'VERSION'), 'utf8').trim().slice(0, 80); } catch { /* ignore */ }
      return {
        installed: true, engine: 'magnitude', exe, dir,
        version: version || 'magnitude', sizeGB: 0,
        source: /\.dsh[\\/]local-llm[\\/]runtime/i.test(dir) ? 'data' : 'external',
      };
    }
  }
  return { installed: false, engine: 'magnitude', exe: null, dir: path.join(DRIVER_ROOT, 'magnitude'), version: '', sizeGB: 0, source: '' };
}

function jobFor(id) {
  const job = packageJobs.get(id);
  return job ? { ...job } : null;
}

function setJob(id, patch) {
  packageJobs.set(id, { ...(packageJobs.get(id) || {}), ...patch, at: Date.now() });
}

async function downloadTo(url, target) {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw new Error('只支持 http / https 下载链接');
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error('下载失败：HTTP ' + res.status);
  const total = Number(res.headers.get('content-length')) || 0;
  if (total > MAX_PACKAGE_BYTES) throw new Error('安装包超过 ' + Math.round(MAX_PACKAGE_BYTES / 1024 / 1024) + 'MB 上限');
  const part = target + '.part';
  const handle = fs.openSync(part, 'w');
  let got = 0;
  try {
    for await (const chunk of res.body) {
      got += chunk.length;
      if (got > MAX_PACKAGE_BYTES) throw new Error('安装包超过 ' + Math.round(MAX_PACKAGE_BYTES / 1024 / 1024) + 'MB 上限');
      fs.writeSync(handle, chunk);
    }
  } finally {
    fs.closeSync(handle);
  }
  if (got < 1024) throw new Error('下载内容过小，可能不是安装包');
  fs.renameSync(part, target);
  return { bytes: got, total: total || got };
}

function extractZip(zip, dest) {
  return new Promise((resolve, reject) => {
    const quote = (s) => "'" + String(s).replace(/'/g, "''") + "'";
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Expand-Archive -LiteralPath ' + quote(zip) + ' -DestinationPath ' + quote(dest) + ' -Force'], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let err = '';
    ps.stdout.on('data', () => {});
    ps.stderr.on('data', (b) => { err += b.toString(); });
    ps.on('error', reject);
    ps.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || ('解压失败，退出码 ' + code)))));
  });
}

function findInstallRoot(staging, id) {
  if (id === 'tela') {
    const serverPy = findFile(staging, ['server.py']);
    if (!serverPy) return '';
    const appDir = path.dirname(serverPy);
    if (path.basename(appDir).toLowerCase() !== 'app') return '';
    const root = path.dirname(appDir);
    const engine = findFile(path.join(root, 'engine'), ['tela.exe', 'tela']);
    return engine ? root : '';
  }
  if (id === 'stratum') {
    const exe = findFile(staging, ['stratum-server.exe', 'stratum-server']);
    return exe ? path.dirname(exe) : '';
  }
  if (id === 'magnitude') {
    const exe = findFile(staging, ['magnitude-server.exe', 'magnitude.exe', 'magnitude-server']);
    return exe ? path.dirname(exe) : '';
  }
  return '';
}

/**
 * 把已解压的 root 原子替换到 dest：先复制到 incoming，校验可执行文件，
 * 再把旧目录改名备份、incoming 换成 dest；任一步失败都恢复旧目录。
 * 导出仅用于回归测试（test-drivers.mjs 注入复制失败）。
 */
function copyTree(src, dest) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    ensureDir(dest);
    for (const name of fs.readdirSync(src)) copyTree(path.join(src, name), path.join(dest, name));
  } else if (st.isFile()) {
    ensureDir(path.dirname(dest));
    fs.copyFileSync(src, dest);
  }
}

/**
 * 把已解压的 root 原子替换到 dest：先复制到 incoming，校验可执行文件，
 * 再把旧目录改名备份、incoming 换成 dest；任一步失败都恢复旧目录。
 * 导出仅用于回归测试（test-drivers.mjs 注入复制失败）。
 */
export function swapInstall(id, root, dest, stamp = Date.now(), opts = {}) {
  const incoming = dest + '.incoming-' + stamp;
  const old = dest + '.old-' + stamp;
  let hadOld = false;
  try {
    if (fs.existsSync(incoming)) fs.rmSync(incoming, { recursive: true, force: true });
    if (path.resolve(root) === path.resolve(dest)) throw new Error('安装源与目标相同');
    ensureDir(path.dirname(dest));
    if (opts.move) {
      fs.renameSync(root, incoming);
    } else {
      // 不用 fs.cpSync：Node 22 在含非 ASCII 的 Windows 用户目录下会报
      // EIO Access is denied（\\?\ 前缀 + 中文路径），逐文件复制稳定。
      copyTree(root, incoming);
    }
    if (!findInstallRoot(incoming, id)) throw new Error('新版本不完整（缺少可执行文件），已放弃覆盖');
    if (fs.existsSync(dest)) { fs.renameSync(dest, old); hadOld = true; }
    fs.renameSync(incoming, dest);
    if (hadOld) fs.rmSync(old, { recursive: true, force: true });
    return dest;
  } catch (e) {
    try { fs.rmSync(incoming, { recursive: true, force: true }); } catch { /* ignore */ }
    if (hadOld && fs.existsSync(old)) {
      try { fs.rmSync(dest, { recursive: true, force: true }); } catch { /* ignore */ }
      try { fs.renameSync(old, dest); } catch { /* ignore */ }
    }
    throw e;
  }
}

async function installPackage(id, opts = {}) {
  if (packageJobs.get(id)?.status === 'running') throw new Error('这个驱动正在安装，请稍候');
  const label = id === 'tela' ? 'Tela' : id === 'stratum' ? 'Stratum' : 'Magnitude';
  setJob(id, { status: 'running', percent: 0, error: '', message: '准备安装包' });
  const stamp = Date.now();
  const staging = path.join(DRIVER_ROOT, '.staging-' + id + '-' + stamp);
  const dest = path.join(DRIVER_ROOT, id);
  let zip = '';
  let downloaded = false;
  try {
    ensureDir(DRIVER_ROOT);
    ensureDir(staging);
    const source = String(opts.source || '').trim();
    const url = String(opts.url || '').trim();
    if (source && isFile(source)) {
      zip = path.resolve(source);
    } else if (url) {
      zip = path.join(DRIVER_ROOT, id + '-' + stamp + '.zip');
      setJob(id, { status: 'running', percent: 2, message: '正在下载安装包' });
      const got = await downloadTo(url, zip);
      downloaded = true;
      setJob(id, { status: 'running', percent: 45, message: '下载完成 ' + Math.round(got.bytes / 1024 / 1024) + 'MB' });
    } else {
      throw new Error('还没有安装包：请填写 zip 下载链接，或先选择本地 zip');
    }
    if (path.extname(zip).toLowerCase() !== '.zip') throw new Error('目前只支持 .zip 安装包');
    const size = fs.statSync(zip).size;
    if (size > MAX_PACKAGE_BYTES) throw new Error('安装包超过 ' + Math.round(MAX_PACKAGE_BYTES / 1024 / 1024) + 'MB 上限');
    setJob(id, { status: 'running', percent: 55, message: '正在解压' });
    await extractZip(zip, staging);
    const root = findInstallRoot(staging, id);
    if (!root) throw new Error('安装包里没有找到 ' + label + ' 的可执行文件，已停止覆盖');
    setJob(id, { status: 'running', percent: 85, message: '正在启用' });
    // 先把新版本装到 incoming，校验可执行文件后才原子换名。
    // 旧实现直接 cpSync 到 dest：复制中途失败时 dest 已经存在（半成品），
    // catch 里 `!existsSync(dest)` 永远为假，回滚整段失效。
    swapInstall(id, root, dest, stamp, { move: path.resolve(root) === path.resolve(staging) });
    setJob(id, { status: 'done', percent: 100, error: '', message: label + ' 已安装' });
    return { ok: true, id, dest, root };
  } catch (e) {
    setJob(id, { status: 'error', percent: 0, error: e?.message || String(e), message: '' });
    throw e;
  } finally {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
    if (downloaded && zip) { try { fs.rmSync(zip, { force: true }); } catch { /* ignore */ } }
  }
}

export function driverStatus(cfg = {}) {
  const rt = detectRuntime(cfg);
  const stratum = detectStratum(cfg);
  const magnitude = detectMagnitude(cfg);
  const media = mediaEngineStatus(cfg);
  const tela = media.tela || detectTela(cfg);
  const sd = media.runtime || {};
  const ff = ffmpegPath(cfg);
  const rtJob = runtimeJobInfo();
  const list = [
    {
      id: 'stratum', name: 'Strata / Stratum', group: '文本推理',
      desc: '把常用专家放显卡，其余放内存和硬盘；显存小也能跑大 MoE。',
      installed: Boolean(stratum.installed), version: stratum.version || '',
      path: stratum.exe || path.join(DRIVER_ROOT, 'stratum'), source: stratum.source || '',
      dir: stratum.dir || path.dirname(stratum.exe || path.join(DRIVER_ROOT, 'stratum')),
      bundled: stratum.source === 'bundled', downloadable: false,
      note: stratum.installed ? '已找到，可直接在「速度与内存 → 运行引擎」选中。' : '默认包应内置 Stratum；缺失时请重装默认包，或选择 zip 安装。',
      job: jobFor('stratum'),
    },
    {
      id: 'magnitude', name: 'Magnitude', group: '文本推理',
      desc: '模型远大于显存时先调优，再把放不下的专家提前读进来；适合 24GB 显卡跑 100GB MoE。',
      installed: Boolean(magnitude.installed), version: magnitude.version || '',
      path: magnitude.exe || path.join(DRIVER_ROOT, 'magnitude'), source: magnitude.source || '',
      dir: magnitude.dir || path.join(DRIVER_ROOT, 'magnitude'),
      bundled: false, downloadable: true,
      note: magnitude.installed ? '已安装；需要手动在运行参数里指向它的服务程序。' : '未安装。支持粘贴 zip 链接或选择本地安装包；只接受 magnitude-server.exe / magnitude.exe。',
      job: jobFor('magnitude'),
    },
    {
      id: 'llamacpp', name: 'llama.cpp', group: '文本推理',
      desc: '常规文本引擎；完整包内置，默认包可按需下载 CPU 构建。',
      installed: Boolean(rt.installed), version: rt.version || rt.build || '',
      path: rt.exe || '', source: rt.path ? 'configured' : 'bundled', bundled: Boolean(rt.installed && !rt.path),
      dir: rt.dir || (rt.exe ? path.dirname(rt.exe) : ''),
      downloadable: true,
      note: rt.installed ? '已就绪。' : '缺失时点「下载 / 修复」，会从 llama.cpp 官方 release 拉取 CPU 构建。',
      job: rtJob,
    },
    {
      id: 'media', name: 'sd.cpp 媒体引擎', group: '媒体',
      desc: '生图 / 生视频内置引擎；支持 SD、Wan、HunyuanVideo、Ming、SenseNova。',
      installed: Boolean(sd.installed), version: sd.version || '',
      path: sd.path || '', source: sd.bundled ? 'bundled' : 'data', bundled: Boolean(sd.bundled),
      dir: sd.path ? path.dirname(sd.path) : '',
      downloadable: true,
      note: sd.installed ? '已就绪。' : '缺失时点「下载 / 修复」，会拉取 sd.cpp Vulkan x64 构建。',
      job: { status: sd.downloading ? 'running' : (sd.error ? 'error' : (sd.installed ? 'done' : 'idle')), percent: sd.percent || 0, error: sd.error || '' },
    },
    {
      id: 'ffmpeg', name: 'FFmpeg', group: '媒体',
      desc: '把生成帧合成为 mp4、抽音轨和加字幕；没有它只能导出无声片段。',
      installed: Boolean(ff), version: ff ? 'bundled' : '', path: ff || '',
      source: ff && /assets[\\/]runtime[\\/]ffmpeg/i.test(ff) ? 'bundled' : 'data', bundled: Boolean(ff),
      dir: ff ? path.dirname(ff) : '',
      downloadable: true,
      note: ff ? '已就绪。' : '缺失时点「下载 / 修复」，会从 gyan.dev 拉取 essentials 构建。',
      job: media.ffmpegJob ? { ...media.ffmpegJob } : null,
    },
    {
      id: 'tela', name: 'Tela 视频引擎', group: '媒体',
      desc: 'MiniMax-H3 真实视频运行时；需要 NVIDIA sm_80+，不满足时只能启动和看状态。',
      installed: Boolean(tela.installed), version: tela.version || '',
      path: tela.dir || path.join(DRIVER_ROOT, 'tela'), source: tela.dir ? (tela.dir.includes('tela-runtime') ? 'external' : 'data') : '',
      dir: tela.dir || path.join(DRIVER_ROOT, 'tela'),
      bundled: false, downloadable: true,
      note: tela.installed ? '已找到；可在「媒体创作 → Tela」里启动。' : '未安装。可粘贴 zip 链接或选择本地安装包；目录结构必须是 app/server.py + engine/tela.exe。',
      job: jobFor('tela'),
    },
  ];
  return {
    root: DRIVER_ROOT,
    list,
    installed: list.filter((d) => d.installed).length,
    total: list.length,
  };
}

export async function installDriver(cfg, body = {}) {
  const id = String(body.id || '').trim();
  if (!id) throw new Error('缺少驱动 id');
  if (id === 'llamacpp') {
    const job = await downloadRuntime(cfg, body.backend || 'cpu');
    return { ok: true, id, job };
  }
  if (id === 'media') {
    const exe = await ensureMediaRuntime();
    return { ok: true, id, path: exe, status: driverStatus(cfg) };
  }
  if (id === 'ffmpeg') {
    const exe = await ensureFfmpeg(cfg);
    return { ok: true, id, path: exe };
  }
  if (id === 'stratum') {
    const cur = detectStratum(cfg, true);
    if (cur.installed) return { ok: true, id, path: cur.exe, already: true, status: driverStatus(cfg) };
    if (!body.source && !body.url) throw new Error('没有找到 Stratum：默认包应内置；也可以选择 stratum-server zip 安装');
    await installPackage('stratum', body);
    resetStratumCache();
    return { ok: true, id, status: driverStatus(cfg) };
  }
  if (id === 'magnitude' || id === 'tela') {
    await installPackage(id, body);
    return { ok: true, id, status: driverStatus(cfg) };
  }
  throw new Error('未知驱动：' + id);
}

export function driverJob(id) {
  return jobFor(String(id || ''));
}
