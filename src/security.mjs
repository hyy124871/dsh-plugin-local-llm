// 安全基础件：日志脱敏、CIDR 白名单、令牌桶限流、审计日志、上传魔数校验。
// 这个模块只放纯函数/本地状态，不依赖 runtime/gateway，避免模块环。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDir, loadConfig } from './settings.mjs';

const AUDIT_FILE = path.join(DATA_DIR, 'audit.jsonl');
const BUCKETS = new Map();
const SECRET_KEY_RE = /(api[_-]?key|token|authorization|cookie|secret|password|passwd|private[_-]?key)/i;

/** 统一脱敏：Key、Bearer、token、cookie、Windows/Unix 绝对路径。 */
export function redactText(input, opts = {}) {
  let s = String(input ?? '');
  s = s.replace(/\b(api-[a-f0-9]{12,})\b/gi, (m) => m.slice(0, 7) + '••••' + m.slice(-4));
  s = s.replace(/\b(sk-[A-Za-z0-9_-]{12,})\b/g, (m) => m.slice(0, 5) + '••••' + m.slice(-4));
  s = s.replace(/(Bearer\s+)[A-Za-z0-9._~+\/=-]{12,}/gi, '$1••••');
  s = s.replace(/((?:api[_-]?key|token|secret|password)\s*[=:]\s*)[^\s,;"']{8,}/gi, '$1••••');
  s = s.replace(/([A-Za-z]:\\[^\s"']+|(?:^|\s)\/(?:Users|home|root|etc)\/[^\s"']+)/g, (m) => {
    const lead = m.startsWith(' ') ? ' ' : '';
    return lead + '«本地路径已隐藏»';
  });
  if (opts.stack) s = s.split('\n').slice(0, 6).join('\n');
  return s;
}

/** 递归脱敏对象里的密钥字段；用于配置导出/日志。 */
export function redactObject(value, depth = 0) {
  if (depth > 8) return '[deep]';
  if (Array.isArray(value)) return value.map((v) => redactObject(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(k) && typeof v === 'string' && v) out[k] = '«已脱敏»';
      else out[k] = redactObject(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') return redactText(value);
  return value;
}

function ipToLong(ip) {
  const s = String(ip || '').trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return null;
  const parts = s.split('.').map(Number);
  if (parts.some((n) => n < 0 || n > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

/** 解析 CIDR；支持逗号/换行分隔。非法项忽略。 */
export function parseCidrs(input) {
  const raw = Array.isArray(input) ? input.join(',') : String(input || '');
  return raw.split(/[\s,;]+/).map((item) => item.trim()).filter(Boolean).map((item) => {
    const [ip, bitsRaw] = item.split('/');
    const base = ipToLong(ip);
    if (base === null) return null;
    const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
    if (!Number.isInteger(bits) || bits < 0 || bits > 32) return null;
    const mask = bits === 0 ? 0 : ((0xffffffff << (32 - bits)) >>> 0);
    return { base: (base & mask) >>> 0, mask, bits };
  }).filter(Boolean);
}

export function ipAllowed(ip, cfg = loadConfig()) {
  const list = parseCidrs(cfg.apiService?.ipWhitelist || '');
  if (!list.length) return true;
  const value = ipToLong(String(ip || '').replace(/^::ffff:/, ''));
  if (value === null) return false;
  return list.some((c) => ((value & c.mask) >>> 0) === c.base);
}

/**
 * 令牌桶：key -> {tokens, at}。rate 为每秒补充，burst 为桶容量。
 * 返回 {ok, remaining, retryAfterSec}。
 */
export function rateCheck(key, ratePerSec, burst = ratePerSec, now = Date.now()) {
  const rate = Math.max(0, Number(ratePerSec) || 0);
  if (!rate) return { ok: true, remaining: null, retryAfterSec: 0 };
  const cap = Math.max(1, Number(burst) || rate);
  const id = String(key || 'anonymous');
  let b = BUCKETS.get(id);
  if (!b) { b = { tokens: cap, at: now }; BUCKETS.set(id, b); }
  b.tokens = Math.min(cap, b.tokens + ((now - b.at) / 1000) * rate);
  b.at = now;
  if (b.tokens >= 1) {
    b.tokens -= 1;
    return { ok: true, remaining: Math.floor(b.tokens), retryAfterSec: 0 };
  }
  return { ok: false, remaining: 0, retryAfterSec: Math.max(1, Math.ceil((1 - b.tokens) / rate)) };
}

export function resetRateBuckets() { BUCKETS.clear(); }

/** 追加一条审计日志；不可关闭，写失败不阻塞业务。 */
export function audit(event, detail = {}) {
  try {
    ensureDir(DATA_DIR);
    const row = {
      at: new Date().toISOString(),
      event: String(event || 'unknown'),
      pid: process.pid,
      ...redactObject(detail, 0),
    };
    fs.appendFileSync(AUDIT_FILE, JSON.stringify(row) + '\n', 'utf8');
    // 控制体积：超过 2MB 时保留最近 4000 行。
    try {
      const st = fs.statSync(AUDIT_FILE);
      if (st.size > 2 * 1024 * 1024) {
        const lines = fs.readFileSync(AUDIT_FILE, 'utf8').trim().split('\n').slice(-4000);
        fs.writeFileSync(AUDIT_FILE, lines.join('\n') + '\n', 'utf8');
      }
    } catch { /* ignore */ }
    return row;
  } catch { return null; }
}

export function auditList(limit = 100) {
  try {
    const lines = fs.readFileSync(AUDIT_FILE, 'utf8').trim().split('\n').filter(Boolean);
    return lines.slice(-Math.max(1, Math.min(500, Number(limit) || 100))).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean).reverse();
  } catch { return []; }
}

/** 对外错误只保留可读信息，不暴露堆栈与绝对路径。 */
export function publicError(err, fallback = '请求失败') {
  const message = redactText(err?.message || String(err || '') || fallback, { stack: false });
  return { message: message.slice(0, 600) || fallback, type: 'local_llm_error', retryable: false };
}

const MAGIC = {
  png: Buffer.from('89504e470d0a1a0a', 'hex'),
  jpg: Buffer.from('ffd8ff', 'hex'),
  webp: Buffer.from('52494646', 'hex'),
  gif: Buffer.from('47494638', 'hex'),
  mp4: Buffer.from('000000', 'hex'),
  wav: Buffer.from('52494646', 'hex'),
  mp3: Buffer.from('494433', 'hex'),
  pdf: Buffer.from('25504446', 'hex'),
  zip: Buffer.from('504b0304', 'hex'),
};

/** 校验上传文件魔数；mp4 只做 ftyp 位置校验，避免误杀。 */
export function sniffFile(buf, filename = '') {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  const ext = path.extname(String(filename || '')).slice(1).toLowerCase();
  if (!b.length) return { ok: false, ext: '', reason: '空文件' };
  let kind = '';
  for (const [k, magic] of Object.entries(MAGIC)) {
    if (k === 'mp4') continue;
    if (b.length >= magic.length && b.subarray(0, magic.length).equals(magic)) { kind = k; break; }
  }
  if (!kind && b.length >= 12 && b.subarray(4, 8).toString('ascii') === 'ftyp') kind = 'mp4';
  const allowed = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'wav', 'mp3', 'pdf', 'zip', 'txt', 'md', 'json'];
  const normalized = ext === 'jpeg' ? 'jpg' : ext;
  if (!allowed.includes(normalized)) return { ok: false, kind, ext: normalized, reason: '扩展名不在白名单' };
  if (!kind) {
    // txt/md/json/zip 允许无魔数；图片/音视频必须命中。
    if (['txt', 'md', 'json'].includes(normalized)) return { ok: true, kind: 'text', ext: normalized, reason: '' };
    if (normalized === 'zip' && kind === 'zip') return { ok: true, kind, ext: normalized, reason: '' };
    return { ok: false, kind: '', ext: normalized, reason: '文件头与扩展名不匹配' };
  }
  const expected = normalized === 'jpg' ? 'jpg' : normalized;
  if (expected !== kind && !(expected === 'zip' && kind === 'zip')) {
    return { ok: false, kind, ext: normalized, reason: `扩展名 ${normalized} 与实际 ${kind} 不符` };
  }
  return { ok: true, kind, ext: normalized, reason: '' };
}

/** 生成安全的下载文件名，不使用用户输入直接拼路径。 */
export function safeUploadName(original = 'upload.bin') {
  const ext = path.extname(String(original || '')).slice(0, 10).replace(/[^.\w]/g, '');
  return 'upload-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex') + ext;
}

export function newIdempotencyKey(prefix = 'idem') {
  return prefix + '-' + crypto.randomBytes(8).toString('hex');
}

/** 可选 HMAC 签名：sign = HMAC-SHA256(secret, method + '\n' + path + '\n' + timestamp)。 */
export function hmacSign(secret, method, pathname, timestamp) {
  return crypto.createHmac('sha256', String(secret || '')).update(`${String(method || 'POST').toUpperCase()}\n${pathname || '/'}\n${timestamp || ''}`).digest('hex');
}

export function verifyHmac(req, cfg) {
  if (!cfg.apiService?.hmacEnabled) return { ok: true, skipped: true };
  const secret = String(cfg.apiService?.hmacSecret || '');
  if (!secret) return { ok: false, reason: 'hmac_secret_missing' };
  const ts = String(req.headers['x-timestamp'] || '');
  const signature = String(req.headers['x-signature'] || '');
  const n = Number(ts);
  if (!Number.isFinite(n) || Math.abs(Date.now() - n) > 5 * 60 * 1000) return { ok: false, reason: 'timestamp_out_of_window' };
  const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
  const expected = hmacSign(secret, req.method, pathname, ts);
  const a = Buffer.from(signature.toLowerCase(), 'utf8'); const b = Buffer.from(expected.toLowerCase(), 'utf8');
  if (a.length !== b.length) return { ok: false, reason: 'signature_mismatch' };
  try { return { ok: crypto.timingSafeEqual(a, b), reason: 'signature_mismatch' }; } catch { return { ok: false, reason: 'signature_mismatch' }; }
}

// ---- 1000 点 B9 剩余切口：Key 生命周期、监听边界、命令/工具沙箱、只读与最小权限 ----

/** Key 是否仍可用：enabled + expiresAt + 轮换过渡期 retireAt。 */
export function keyActive(entry, now = Date.now()) {
  if (!entry || entry.enabled === false) return { ok: false, reason: 'key_disabled' };
  if (entry.expiresAt && Date.parse(entry.expiresAt) <= now) return { ok: false, reason: 'key_expired' };
  if (entry.retireAt && Date.parse(entry.retireAt) <= now) return { ok: false, reason: 'key_retired' };
  return { ok: true, reason: '' };
}

export function isLoopbackHost(host) {
  const h = String(host || '').trim().toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

/** 局域网监听必须同时满足：开启服务 + allowLan + 显式确认。 */
export function lanSafety(cfg = {}) {
  const api = cfg.apiService || {};
  if (!api.enabled) return { ok: true, exposed: false, reason: '服务未开启' };
  if (api.allowLan !== true) return { ok: true, exposed: false, reason: '仅回环' };
  if (api.lanConfirmed !== true) return { ok: false, exposed: true, reason: '开启局域网需要二次确认（apiService.lanConfirmed）' };
  if (api.requireKey === false) return { ok: false, exposed: true, reason: '局域网模式必须要求 API Key' };
  return { ok: true, exposed: true, reason: '已确认局域网访问' };
}

export function bodyLimitBytes(cfg = {}) {
  const raw = cfg.apiService?.maxBodyMB;
  const n = raw === undefined || raw === null || raw === '' ? 32 : Number(raw);
  const mb = Math.max(1, Math.min(512, Number.isFinite(n) ? n : 32));
  return mb * 1024 * 1024;
}

/** 命令白名单：只允许这些可执行文件，参数必须走数组，禁止 shell。 */
export const DEFAULT_COMMAND_ALLOWLIST = [
  'llama-server.exe', 'llama-server', 'llama-cli.exe', 'llama-cli',
  'ffmpeg.exe', 'ffmpeg', 'ffprobe.exe', 'ffprobe',
  'nvidia-smi.exe', 'nvidia-smi', 'taskkill.exe', 'taskkill', 'tar', 'where.exe', 'where',
];

export function checkSpawn(command, args = [], policy = {}) {
  const allow = new Set((Array.isArray(policy.allowlist) ? policy.allowlist : DEFAULT_COMMAND_ALLOWLIST).map((x) => String(x).toLowerCase()));
  const base = path.basename(String(command || '')).toLowerCase();
  if (!base || /[\\/]/.test(String(command || '')) && !policy.allowPaths) {
    // 绝对路径只在显式允许时放行；默认要求命令名可被 PATH 解析。
    if (!policy.allowPaths) return { ok: false, reason: '命令不能带路径，需使用白名单内的可执行文件名' };
  }
  if (!allow.has(base)) return { ok: false, reason: `命令 ${base} 不在白名单` };
  const list = Array.isArray(args) ? args : [];
  if (!Array.isArray(args)) return { ok: false, reason: '参数必须是数组，禁止 shell 字符串' };
  for (const a of list) {
    const s = String(a);
    if (/[\r\n\0]/.test(s)) return { ok: false, reason: '参数包含控制字符' };
    if (/[;&|`$><]/.test(s) && !policy.allowShellChars) return { ok: false, reason: '参数包含 shell 元字符' };
  }
  return { ok: true, reason: '', command: base, args: list };
}

/** 工具沙箱：写/执行类工具只能落在允许根目录内。 */
export function toolSandboxPolicy(cfg = {}) {
  const lab = cfg.lab || {};
  const roots = [cfg.modelsDir, cfg.rag?.dir, cfg.lab?.kvDiskDir, ...(Array.isArray(cfg.extraModelDirs) ? cfg.extraModelDirs : [])].filter(Boolean);
  return {
    enabled: lab.toolSandbox === true,
    roots: roots.map((x) => path.resolve(String(x))),
    allowCommands: Array.isArray(lab.commandAllowlist) && lab.commandAllowlist.length ? lab.commandAllowlist : DEFAULT_COMMAND_ALLOWLIST,
  };
}

export function checkToolPath(target, policy = {}) {
  const p = path.resolve(String(target || ''));
  if (!policy.enabled) return { ok: true, reason: '', path: p };
  const roots = Array.isArray(policy.roots) ? policy.roots : [];
  const inside = roots.some((root) => {
    const rel = path.relative(root, p);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
  return inside ? { ok: true, reason: '', path: p } : { ok: false, reason: '路径不在工具沙箱允许目录内', path: p };
}

/**
 * 只读模式：默认拒绝，只有明确列出的读操作放行。
 * 旧实现靠 WRITE_ACTIONS 字符串黑名单，但白名单与 service.action() 的真实 case
 * 长期对不上（24 条里 10 条根本不存在），结果只拦住 14 个动作。这里改成白名单，
 * 新增动作默认被拦，不会再因为忘记登记而漏拦。
 */
export const READ_ACTIONS = new Set([
  'snapshot', 'state', 'status', 'detect', 'recommend', 'modelHealth', 'healthReport', 'diagnostics',
  'serverLogs', 'configFile', 'privacySnapshot', 'privacyInventory', 'privacyAudit', 'privacyNetAudit',
  'privacyCheckHost', 'privacyThirdParty', 'licenseInfo', 'confirmPhrase', 'securityPosture',
  'driverStatus', 'diskPath', 'kvStatus', 'ggufStatus', 'quantizeStatus', 'benchList', 'benchCompare',
  'replayList', 'replayGet', 'replayCompare', 'mediaGallery', 'mediaQueueStatus', 'mediaTelaStatus',
  'audioStatus', 'apiUsage', 'apiQuota', 'apiServiceKeys', 'apiServiceKey', 'apiServiceLogs',
  'apiServiceSelfTest', 'labStatus', 'costEstimate', 'repoTree', 'repoMap', 'npmAudit', 'downloadPlan',
  'cleanupPlan', 'exportConfigSafe', 'parseLink', 'checkToken', 'chat', 'testChat', 'ragQuery',
  'externalScan', 'pluginUpdateStatus', 'pluginUpdateCheck', 'compactionDebug', 'compactLog',
  'mediaApiTest', 'mediaScan', 'mediaOpenFolder', 'mediaOpenOutputs', 'openFolder', 'pickDirectory', 'pickFile',
]);

/** 兼容旧引用：只读模式已改为白名单，这个列表仅用于文档/迁移提示。 */
export const WRITE_ACTIONS = [
  'patch', 'download', 'start', 'stop', 'restart', 'driverInstall', 'runtimeDownload', 'mediaGenerate',
  'apiServiceCreateKey', 'privacyCleanCache', 'secureErase', 'kvClear', 'setEngine', 'labPatch',
];

export function readOnlyBlocked(cfg = {}, action = '') {
  if (cfg.lab?.readOnly !== true) return { blocked: false, reason: '' };
  if (READ_ACTIONS.has(String(action))) return { blocked: false, reason: '' };
  return { blocked: true, reason: '只读模式已开启：该操作会修改本机数据' };
}

/** Windows 下用 hosts 文件是否可写判断是否管理员；不启动子进程。 */
export function privilegeInfo() {
  if (process.platform !== 'win32') {
    return { elevated: typeof process.getuid === 'function' && process.getuid() === 0, platform: process.platform, note: 'POSIX 下以 uid 判断' };
  }
  let elevated = false;
  try { fs.accessSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts'), fs.constants.W_OK); elevated = true; } catch { elevated = false; }
  return { elevated, platform: 'win32', note: elevated ? '当前具备管理员写权限' : '当前为普通用户权限，插件不需要管理员' };
}

export function uacAdvice(needElevated = false) {
  if (!needElevated) return { needed: false, text: '该操作不需要管理员权限；请直接用普通用户运行。' };
  return { needed: true, text: '该操作需要管理员权限：请右键以管理员身份运行，或在系统设置中手动授权；插件不会静默提权。' };
}

/** 运行时完整性：与 BUILD.json 中的 sha256 比对；缺失哈希时明确“未校验”。 */
export function fileSha256(file) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toLowerCase(); } catch { return ''; }
}

export function verifyRuntimeFile(file, expectedSha256) {
  const expected = String(expectedSha256 || '').trim().toLowerCase();
  if (!expected) return { ok: true, checked: false, reason: 'BUILD.json 未提供哈希，跳过校验（不视为已验签）' };
  const actual = fileSha256(file);
  if (!actual) return { ok: false, checked: true, reason: '运行时文件不存在或不可读', actual: '' };
  return { ok: actual === expected, checked: true, reason: actual === expected ? '' : '运行时哈希与 BUILD.json 不一致，请重装', actual };
}

/** 隐私模式：不落盘请求内容与生成参数历史。 */
export function privacyModePolicy(cfg = {}) {
  const on = cfg.privacy?.privacyMode === true;
  return { enabled: on, persistRequest: !on, persistParams: !on, persistCompactLog: !on, note: on ? '隐私模式：退出即清，不写请求正文' : '普通模式' };
}

/** 审计导出：CSV，字段固定，便于合规审查。 */
export function auditCsv(rows = []) {
  const head = ['at', 'event', 'pid', 'source', 'ip'];
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return [head.join(','), ...rows.map((r) => head.map((k) => esc(r[k])).join(','))].join('\n');
}

