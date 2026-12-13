// 隐私与数据治理（1000 点 A10）：目录统计、缓存清理、加密、脱敏、离线与出网审计、
// 许可提示、保留策略、备份迁移、权限与安全擦除。
// 这个模块只放纯函数和本地文件操作，不依赖 runtime/gateway/media，避免模块环。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDir } from './settings.mjs';

export const PRIVACY_VERSION = 1;

/** 默认数据分区；路径都来自配置，拿不到时退回 DATA_DIR 下的约定目录。 */
export function zonesFromConfig(cfg = {}) {
  const data = DATA_DIR;
  return [
    { id: 'models', label: '模型', paths: [cfg.modelsDir, ...(Array.isArray(cfg.extraModelDirs) ? cfg.extraModelDirs : [])].filter(Boolean) },
    { id: 'kv', label: 'KV 缓存', paths: [cfg.lab?.kvDiskDir || path.join(data, 'kv')] },
    { id: 'rag', label: '文档索引', paths: [cfg.rag?.dir || path.join(data, 'rag')] },
    { id: 'media', label: '生成物', paths: [cfg.media?.outputDir || path.join(data, 'media')] },
    { id: 'logs', label: '日志', paths: [path.join(data, 'logs')] },
    { id: 'cache', label: '缓存与临时文件', paths: [path.join(data, 'cache'), path.join(data, 'tmp')] },
  ];
}

/** 递归统计目录；不跟随符号链接，避免环与越界。 */
export function dirStats(root, opts = {}) {
  const maxEntries = Math.max(1, Number(opts.maxEntries) || 200000);
  const out = { path: String(root || ''), bytes: 0, files: 0, dirs: 0, exists: false, truncated: false, errors: [] };
  if (!root) return out;
  let st;
  try { st = fs.lstatSync(root); } catch { return out; }
  out.exists = true;
  if (!st.isDirectory()) {
    out.bytes = st.size;
    out.files = 1;
    return out;
  }
  const stack = [root];
  let seen = 0;
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) {
      if (out.errors.length < 20) out.errors.push({ path: dir, error: String(e?.code || e?.message || e) });
      continue;
    }
    for (const ent of entries) {
      if (++seen > maxEntries) { out.truncated = true; break; }
      const full = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        out.dirs += 1;
        stack.push(full);
      } else if (ent.isFile()) {
        try { out.bytes += fs.statSync(full).size; out.files += 1; } catch { /* 文件可能刚被删除 */ }
      }
    }
    if (out.truncated) break;
  }
  return out;
}

/** 按分区聚合；供 A10-001 / A10-002 的“数据目录”卡使用。 */
export function scanZones(zones = []) {
  const rows = [];
  let totalBytes = 0;
  for (const zone of zones) {
    const paths = (Array.isArray(zone.paths) ? zone.paths : [zone.paths]).filter(Boolean);
    let bytes = 0;
    let files = 0;
    let exists = false;
    const errors = [];
    for (const p of paths) {
      const s = dirStats(p);
      bytes += s.bytes;
      files += s.files;
      exists = exists || s.exists;
      if (s.errors?.length) errors.push(...s.errors);
    }
    totalBytes += bytes;
    rows.push({ id: zone.id, label: zone.label || zone.id, paths, bytes, files, exists, errors });
  }
  return { at: new Date().toISOString(), totalBytes, zones: rows };
}

/** 文件类型归类；用于 A10-002 的“模型/索引/生成物/日志/缓存”聚合。 */
export function classifyFile(file, zoneId = '') {
  const id = String(zoneId || '').toLowerCase();
  if (['models', 'kv', 'rag', 'media', 'logs', 'cache'].includes(id)) {
    if (id === 'models') return 'model';
    if (id === 'kv' || id === 'cache') return 'cache';
    if (id === 'rag') return 'index';
    if (id === 'media') return 'generated';
    if (id === 'logs') return 'log';
  }
  const ext = path.extname(String(file || '')).toLowerCase();
  if (['.gguf', '.safetensors', '.ggml', '.onnx', '.pth', '.bin'].includes(ext)) return 'model';
  if (['.log', '.jsonl'].includes(ext)) return 'log';
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.webm', '.wav', '.mp3'].includes(ext)) return 'generated';
  if (['.index', '.faiss', '.sqlite', '.db'].includes(ext)) return 'index';
  if (['.json', '.yaml', '.yml', '.toml', '.ini'].includes(ext)) return 'config';
  return 'other';
}

/** 只清 cache/tmp/logs 三类；模型与生成物不在目标里，调用方也无法误传。 */
export function cacheCleanTargets(zones = []) {
  const allowed = new Set(['cache', 'logs']);
  return zones
    .filter((z) => allowed.has(String(z.id)))
    .flatMap((z) => (Array.isArray(z.paths) ? z.paths : [z.paths]))
    .filter(Boolean);
}

/** 清空目标目录的子项，保留目录本身；返回删了多少、失败在哪。 */
export function cleanCache(targets = [], opts = {}) {
  const dryRun = opts.dryRun === true;
  const keepRecentMs = Math.max(0, Number(opts.keepRecentMs) || 0);
  const cutoff = keepRecentMs ? Date.now() - keepRecentMs : 0;
  const out = { dryRun, removedFiles: 0, removedBytes: 0, skipped: 0, errors: [], targets: [] };
  for (const root of targets) {
    let entries;
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (e) {
      if (e?.code !== 'ENOENT') out.errors.push({ path: root, error: String(e?.code || e?.message) });
      continue;
    }
    out.targets.push(root);
    for (const ent of entries) {
      const full = path.join(root, ent.name);
      let bytes = 0;
      let files = 1;
      try {
        if (ent.isDirectory()) {
          const s = dirStats(full);
          bytes = s.bytes;
          files = s.files;
        } else if (ent.isFile()) {
          bytes = fs.statSync(full).size;
        } else { out.skipped += 1; continue; }
        if (cutoff && fs.statSync(full).mtimeMs >= cutoff) { out.skipped += 1; continue; }
        if (!dryRun) fs.rmSync(full, { recursive: true, force: true });
        // BUG-11：目录里有几千个文件也只算 1 项，面板无法和磁盘变化对账。
        out.removedFiles += files;
        out.removedBytes += bytes;
      } catch (e) {
        out.errors.push({ path: full, error: String(e?.code || e?.message) });
      }
    }
  }
  return out;
}

/** 敏感词：默认关闭；命中只提示，不阻断。 */
export const DEFAULT_SENSITIVE_WORDS = ['身份证', '银行卡', '密码', '验证码', '私钥'];

export function parseWordList(input) {
  const raw = Array.isArray(input) ? input.join('\n') : String(input || '');
  return raw.split(/[\n,，;；]+/).map((s) => s.trim()).filter(Boolean).slice(0, 500);
}

export function scanSensitive(text, words = []) {
  const s = String(text || '');
  const list = parseWordList(words);
  const hits = [];
  for (const word of list) {
    let from = 0;
    while (from < s.length) {
      const idx = s.indexOf(word, from);
      if (idx < 0) break;
      hits.push({ word, index: idx });
      from = idx + word.length;
      if (hits.length >= 100) break;
    }
    if (hits.length >= 100) break;
  }
  return { hits, count: hits.length, enabled: list.length > 0 };
}

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function scryptKey(passphrase, salt) {
  return crypto.scryptSync(String(passphrase), salt, 32, SCRYPT);
}

/** AES-256-GCM 封装；口令不落盘，盐与 IV 每次随机。 */
export function encryptBuffer(input, passphrase) {
  const pass = String(passphrase || '');
  if (pass.length < 4) throw new Error('备份口令至少 4 位');
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input || '');
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', scryptKey(pass, salt), iv);
  const data = Buffer.concat([cipher.update(buf), cipher.final()]);
  return {
    v: PRIVACY_VERSION,
    alg: 'aes-256-gcm',
    kdf: 'scrypt',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

export function decryptBuffer(envelope, passphrase) {
  const env = envelope && typeof envelope === 'object' ? envelope : {};
  if (env.alg !== 'aes-256-gcm' || !env.salt || !env.iv || !env.tag) throw new Error('不是可识别的加密数据');
  const salt = Buffer.from(env.salt, 'base64');
  const iv = Buffer.from(env.iv, 'base64');
  const tag = Buffer.from(env.tag, 'base64');
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', scryptKey(String(passphrase || ''), salt), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(env.data || '', 'base64')), decipher.final()]);
  } catch {
    throw new Error('口令错误或数据已损坏');
  }
}

export function encryptJson(value, passphrase) {
  return encryptBuffer(Buffer.from(JSON.stringify(value), 'utf8'), passphrase);
}

export function decryptJson(envelope, passphrase) {
  return JSON.parse(decryptBuffer(envelope, passphrase).toString('utf8'));
}

/** 遥测默认全关；只有显式 opt-in 且记录同意时间才允许。 */
export function telemetryPolicy(cfg = {}) {
  const on = cfg.privacy?.telemetry === true && Boolean(cfg.privacy?.telemetryConsentAt);
  return { enabled: on, reason: on ? '用户已显式开启' : '默认关闭，插件不发送统计' };
}

export const DEFAULT_HOST_WHITELIST = [
  'huggingface.co', 'hf-mirror.com', 'cdn-lfs.huggingface.co', 'cdn-lfs.hf-mirror.com',
  'modelscope.cn', 'modelscope.oss-cn-beijing.aliyuncs.com',
  'github.com', 'api.github.com', 'raw.githubusercontent.com', 'objects.githubusercontent.com',
];

/** 完全离线模式：下载、更新、目录刷新一并禁用。 */
export function offlineActionAllowed(cfg = {}, action = '') {
  const offline = cfg.privacy?.offlineOnly === true || cfg.supply?.offlineOnly === true;
  const networkActions = new Set(['download', 'update', 'catalogRefresh', 'remoteMedia', 'modelSearch', 'licenseFetch']);
  if (!offline) return { allowed: true, reason: '' };
  if (!networkActions.has(String(action))) return { allowed: true, reason: '' };
  return { allowed: false, reason: '已开启完全离线模式：下载 / 更新 / 目录刷新不可用' };
}

export function hostAllowed(host, whitelist = DEFAULT_HOST_WHITELIST) {
  const h = String(host || '').trim().toLowerCase().replace(/\.$/, '');
  if (!h) return false;
  if (whitelist === '*') return true;
  const list = (Array.isArray(whitelist) ? whitelist : parseWordList(whitelist)).map((x) => String(x).toLowerCase());
  return list.some((w) => h === w || h.endsWith('.' + w));
}

/** 出网审计只记域名、用途、字节数，不记请求体。 */
const NET_AUDIT_FILE = path.join(DATA_DIR, 'net-audit.jsonl');

export function recordNetwork(entry = {}) {
  const row = {
    at: new Date().toISOString(),
    host: String(entry.host || '').slice(0, 200),
    purpose: String(entry.purpose || '').slice(0, 80),
    bytes: Math.max(0, Number(entry.bytes) || 0),
    ok: entry.ok !== false,
    status: Number(entry.status) || 0,
  };
  try {
    ensureDir(DATA_DIR);
    fs.appendFileSync(NET_AUDIT_FILE, JSON.stringify(row) + '\n', 'utf8');
    try {
      const st = fs.statSync(NET_AUDIT_FILE);
      if (st.size > 512 * 1024) {
        const lines = fs.readFileSync(NET_AUDIT_FILE, 'utf8').trim().split('\n').slice(-1500);
        fs.writeFileSync(NET_AUDIT_FILE, lines.join('\n') + '\n', 'utf8');
      }
    } catch { /* ignore */ }
    return row;
  } catch { return null; }
}

export function networkAudit(limit = 100) {
  try {
    const lines = fs.readFileSync(NET_AUDIT_FILE, 'utf8').trim().split('\n').filter(Boolean);
    return lines.slice(-Math.max(1, Math.min(1000, Number(limit) || 100))).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean).reverse();
  } catch { return []; }
}

export function checkOutbound(url, cfg = {}) {
  let host = '';
  try { host = new URL(String(url)).hostname; } catch { return { allowed: false, reason: 'URL 非法', host: '' }; }
  const offline = offlineActionAllowed(cfg, 'network');
  if (!offline.allowed) return { allowed: false, reason: offline.reason, host };
  if (cfg.privacy?.networkGuard !== true) return { allowed: true, reason: '未开启出网白名单', host };
  const list = cfg.privacy?.networkWhitelist || DEFAULT_HOST_WHITELIST;
  if (!hostAllowed(host, list)) return { allowed: false, reason: `域名 ${host} 不在出网白名单`, host };
  return { allowed: true, reason: '', host };
}

/** 模型许可：缺失时明确显示“未知”，不猜。 */
export function licenseInfo(entry = {}) {
  const raw = entry.license || entry.licenseName || entry.meta?.license || '';
  const license = String(raw || '').trim() || '未知';
  let commercial = entry.commercial;
  if (commercial === undefined) commercial = entry.licenseCommercial;
  if (commercial === undefined || commercial === null || commercial === '') commercial = '未知';
  else commercial = Boolean(commercial);
  const note = commercial === false ? '许可禁止商用，请先确认用途' : commercial === '未知' ? '许可信息缺失，商用前请查仓库页' : '可用于商用（以仓库许可原文为准）';
  return { license, commercial, note };
}

/** 非商用模型下载前提示一次；用户可“不再提示”。 */
export function commercialPrompt(entry = {}, cfg = {}) {
  const info = licenseInfo(entry);
  const id = String(entry.id || entry.modelId || entry.name || '');
  const skipped = Array.isArray(cfg.privacy?.licensePromptSkip) ? cfg.privacy.licensePromptSkip : [];
  if (info.commercial === true) return { required: false, ...info, id };
  if (skipped.includes(id)) return { required: false, ...info, id, skipped: true };
  return { required: info.commercial === false, ...info, id };
}

/** AI 生成标识：默认开启；写入 PNG tEXt 或 MP4 注释。 */
export function aiMetadata(opts = {}) {
  return {
    Software: 'dsh-plugin-local-llm',
    'AI-Generated': 'true',
    'Generation-Model': String(opts.model || '').slice(0, 120),
    'Generated-At': String(opts.at || new Date().toISOString()),
  };
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0, 0);
  return Buffer.concat([len, body, crc]);
}

let CRC_TABLE = null;
function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 在 IEND 前插入 tEXt 块；不是合法 PNG 时原样返回。 */
export function insertPngText(png, meta = {}) {
  const buf = Buffer.isBuffer(png) ? png : Buffer.from(png || []);
  const sig = Buffer.from('89504e470d0a1a0a', 'hex');
  if (buf.length < 20 || !buf.subarray(0, 8).equals(sig)) return buf;
  const iend = buf.lastIndexOf(Buffer.from('IEND', 'ascii'));
  if (iend < 4) return buf;
  const start = iend - 4;
  const chunks = Object.entries(meta).filter(([, v]) => v !== undefined && v !== null && String(v) !== '').map(([k, v]) => {
    const key = String(k).replace(/[^\x20-\x7e]/g, '').slice(0, 79) || 'Comment';
    return pngChunk('tEXt', Buffer.concat([Buffer.from(key, 'latin1'), Buffer.from([0]), Buffer.from(String(v).slice(0, 1000), 'latin1')]));
  });
  return Buffer.concat([buf.subarray(0, start), ...chunks, buf.subarray(start)]);
}

/** 未成年人模式：默认关，开启时必须二次确认。 */
export function minorPolicy(cfg = {}) {
  const on = cfg.privacy?.minorMode === true;
  return {
    enabled: on,
    allowGenerate: !on,
    allowAdvanced: !on,
    sensitiveFilter: on,
    requireConfirmToChange: true,
    note: on ? '已拦截图片/视频/音频生成，并对对话输入启用敏感词拦截' : '未开启',
  };
}

export function retentionPolicies(cfg = {}) {
  const r = cfg.privacy?.retention || {};
  return {
    logs: Math.max(0, Number(r.logs) || 0),
    media: Math.max(0, Number(r.media) || 0),
    sessions: Math.max(0, Number(r.sessions) || 0),
  };
}

/** files: [{path, mtimeMs, kind}]；days<=0 表示永久保留。 */
export function retentionPlan(files = [], opts = {}) {
  const days = Math.max(0, Number(opts.days) || 0);
  if (!days) return [];
  const now = Number(opts.now) || Date.now();
  const cutoff = now - days * 86400000;
  return files.filter((f) => Number(f.mtimeMs) > 0 && Number(f.mtimeMs) < cutoff);
}

/** 加密备份：配置 + 审计 + 压缩记录 + 模型清单；不包含模型权重。 */
export function createBackupBundle(input = {}, passphrase) {
  const payload = {
    kind: 'dsh-local-llm-backup',
    version: PRIVACY_VERSION,
    at: new Date().toISOString(),
    config: input.config || {},
    audit: Array.isArray(input.audit) ? input.audit.slice(-2000) : [],
    compactLog: Array.isArray(input.compactLog) ? input.compactLog.slice(-200) : [],
    models: Array.isArray(input.models) ? input.models : [],
  };
  return { manifest: { kind: payload.kind, version: payload.version, at: payload.at, bytes: JSON.stringify(payload).length }, envelope: encryptJson(payload, passphrase) };
}

export function restoreBackupBundle(bundle, passphrase) {
  const payload = decryptJson(bundle?.envelope || bundle, passphrase);
  if (payload?.kind !== 'dsh-local-llm-backup') throw new Error('不是本插件的备份包');
  return payload;
}

/** 换机迁移：去掉密钥与代理凭据，只保留可重建的设置。 */
export function migrationBundle(input = {}) {
  const config = JSON.parse(JSON.stringify(input.config || {}));
  delete config.apiKey;
  delete config.hfToken;
  if (config.apiService) {
    delete config.apiService.apiKey;
    delete config.apiService.hmacSecret;
    if (Array.isArray(config.apiService.keys)) config.apiService.keys = [];
  }
  if (config.media?.api) delete config.media.api.apiKey;
  if (config.selfUpdate) delete config.selfUpdate.publicKey;
  if (config.proxy) delete config.proxy;
  return {
    kind: 'dsh-local-llm-migration',
    version: PRIVACY_VERSION,
    at: new Date().toISOString(),
    secretsOmitted: true,
    config,
    models: Array.isArray(input.models) ? input.models.map((m) => ({ id: m.id, path: m.path, quant: m.quant })) : [],
    note: '迁移包不含模型权重与任何密钥，导入后请重新填写 Token / API Key',
  };
}

/** 隐私说明页的静态数据；与代码行为保持一致，不做营销话术。 */
export function privacyStatement() {
  return [
    { area: '对话与推理', local: '在本机 llama-server 完成，请求内容不写入插件日志', network: '不联网（云端媒体除外）' },
    { area: '模型下载', local: '写入你选择的模型目录', network: '仅访问 HuggingFace / 镜像 / ModelScope 域名' },
    { area: '文档索引', local: '索引与向量保存在 data/rag', network: '不联网' },
    { area: '图片 / 视频生成', local: '本地引擎输出到 data/media', network: '云端媒体后端开启时会上传提示词与参考图' },
    { area: '插件更新', local: '只替换插件目录，保留配置', network: '访问 GitHub Release 或你配置的更新源' },
    { area: '遥测', local: '默认关闭，不生成统计文件', network: '不发送任何遥测' },
  ];
}

export function fileModeFor(kind = 'dir') {
  return kind === 'secret' || kind === 'config' ? 0o600 : 0o700;
}

/** POSIX 下收紧权限；Windows 返回建议的 icacls 命令，不自动改 ACL。 */
export function hardenPermissions(target, kind = 'dir') {
  const mode = fileModeFor(kind);
  if (process.platform === 'win32') {
    const user = process.env.USERNAME || '%USERNAME%';
    return { ok: true, skipped: true, mode, note: 'Windows 使用 ACL 继承；如需收紧请手动执行', icacls: `icacls "${target}" /inheritance:r /grant:r "${user}:(OI)(CI)F"` };
  }
  try { fs.chmodSync(target, mode); return { ok: true, skipped: false, mode }; } catch (e) { return { ok: false, skipped: false, mode, error: String(e?.message || e) }; }
}

const CONFIRM_VERBS = { delete: '删除', wipe: '清空', reset: '重置', remove: '移除', format: '格式化' };

export function confirmPhrase(action, name) {
  return `${CONFIRM_VERBS[action] || action} ${name}`.trim();
}

export function confirmMatches(action, name, input) {
  return String(input || '').trim() === confirmPhrase(action, name);
}

/** 本机数据清单；用于合规审查与“本机存了什么”。 */
export function buildInventory(zones = [], opts = {}) {
  const items = [];
  for (const zone of zones) {
    for (const root of (Array.isArray(zone.paths) ? zone.paths : [zone.paths]).filter(Boolean)) {
      const st = dirStats(root, { maxEntries: opts.maxEntries || 50000 });
      if (!st.exists) continue;
      items.push({ zone: zone.id, label: zone.label, path: root, bytes: st.bytes, files: st.files, kind: classifyFile(root, zone.id) });
    }
  }
  return { generatedAt: new Date().toISOString(), totalBytes: items.reduce((n, x) => n + x.bytes, 0), items };
}

/** 覆写删除：默认普通删除；overwrite=true 时用 0 覆写一遍再删。 */
export async function secureErase(file, opts = {}) {
  const overwrite = opts.overwrite === true;
  const st = fs.statSync(file);
  if (!st.isFile()) throw new Error('只支持删除单个文件');
  if (!overwrite) {
    fs.unlinkSync(file);
    return { removed: true, overwritten: false, bytes: st.size };
  }
  const chunk = Buffer.alloc(Math.min(Number(opts.chunkSize) || 1024 * 1024, Math.max(1, st.size)));
  const fd = fs.openSync(file, 'r+');
  try {
    let left = st.size;
    while (left > 0) {
      const n = Math.min(left, chunk.length);
      fs.writeSync(fd, chunk, 0, n);
      left -= n;
    }
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.unlinkSync(file);
  return { removed: true, overwritten: true, bytes: st.size };
}

export function thirdPartyNotices() {
  return [
    { name: 'llama.cpp', license: 'MIT', use: '本地推理运行时（llama-server）' },
    { name: 'stable-diffusion.cpp', license: 'MIT', use: '本地图片生成（可选）' },
    { name: 'FFmpeg', license: 'LGPL-2.1 / GPL-2.0（按构建）', use: '视频封装与转码（可选）' },
    { name: 'Node.js', license: 'MIT', use: '插件宿主运行时' },
    { name: 'Qwen / Llama / 其他模型权重', license: '以各仓库 LICENSE 为准', use: '模型权重不随插件分发' },
  ];
}

export function thirdPartyNoticesMarkdown() {
  const rows = thirdPartyNotices().map((x) => `| ${x.name} | ${x.license} | ${x.use} |`);
  return ['# 第三方许可清单', '', '| 组件 | 许可 | 用途 |', '| --- | --- | --- |', ...rows, '', '> 模型权重不随插件分发，许可以下载仓库为准。'].join('\n');
}

export function auditCsv(rows = []) {
  const head = ['at', 'event', 'pid', 'source', 'ip'];
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return [head.join(','), ...rows.map((r) => head.map((k) => esc(r[k])).join(','))].join('\n');
}
