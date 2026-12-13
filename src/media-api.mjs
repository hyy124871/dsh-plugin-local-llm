// 云端媒体后端：把 dsh-images 的核心思路接到本地模型插件里。
// 生图走 OpenAI 兼容的 POST /images/generations；带参考图时走 /images/edits
// （或把图放进 extra_body.image 的网关）。生视频走通用的异步任务接口：
// POST /videos 提交任务，GET /videos/{id} 轮询，成功后下载文件。
// 本模块只负责 HTTP 与二进制解析，不写插件目录，方便单测。

import fs from 'node:fs';
import path from 'node:path';
import { expandHome, mask } from './settings.mjs';

export const MAX_API_IMAGES = 16;
export const MAX_IMAGE_BYTES = 30 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 512 * 1024 * 1024;
export const IMAGE_SIZES = ['1024x1024', '1536x1024', '1024x1536', '2048x2048'];
export const VIDEO_SIZES = ['1280x720', '720x1280', '1024x1024', '1920x1080'];

function str(v) {
  return String(v == null ? '' : v).trim();
}

function isHttpUrl(v) {
  return /^https?:\/\//i.test(str(v));
}

function apiRoot(baseURL) {
  const base = str(baseURL).replace(/\/+$/, '');
  if (!base) return '';
  // 和 dsh-images 一致：已经带 /v1 的地址直接拼，否则补 /v1。
  return /\/v\d+[a-z]*$/i.test(base) ? base : base + '/v1';
}

function joinApi(baseURL, endpoint) {
  const p = str(endpoint);
  if (isHttpUrl(p)) return p;
  const root = apiRoot(baseURL);
  return root + '/' + p.replace(/^\/+/, '');
}

function pick(obj, keys) {
  for (const key of keys) {
    if (obj && obj[key] != null && obj[key] !== '') return obj[key];
  }
  return null;
}

function nested(obj, keys) {
  return pick(obj, keys) || pick(obj && obj.data, keys) || pick(obj && obj.output, keys)
    || pick(obj && obj.result, keys) || pick(obj && obj.task, keys);
}

function redact(value, key) {
  let text = String(value == null ? '' : value);
  if (key) text = text.split(String(key)).join('«已隐藏»');
  return text.slice(0, 600);
}

/** 从供应商错误体里提取能看懂的一句话，尽量不改写原文。 */
export function providerError(json, status = 0, key = '') {
  let message = '';
  if (typeof json === 'string') message = json;
  else if (json && typeof json === 'object') {
    const e = json.error;
    if (typeof e === 'string') message = e;
    else if (e && typeof e === 'object') message = e.message || e.msg || '';
    message = message || json.message || json.detail || json.reason || '';
    if (!message && Array.isArray(json.errors)) message = json.errors[0]?.message || '';
  }
  message = redact(message || '请求失败', key);
  return status ? `HTTP ${status}：${message}` : message;
}

async function readReply(res, key) {
  const text = await res.text().catch(() => '');
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* 供应商可能返回纯文本 */ }
  if (!res.ok || (json && json.error)) throw new Error(providerError(json || text, res.status, key));
  return json;
}

async function requestJson(url, options, timeoutMs, key) {
  const timeout = Math.max(1000, Number(timeoutMs) || 180000);
  let res;
  try {
    res = await fetch(url, { ...options, signal: AbortSignal.timeout(timeout) });
  } catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw new Error('请求超时（' + Math.round(timeout / 1000) + ' 秒）');
    throw new Error('请求失败：' + redact(e && e.message ? e.message : e, key));
  }
  return readReply(res, key);
}

/** 插件设置里的云端媒体配置归一化；不把密钥放进返回值以外的日志。 */
export function resolveApiConfig(cfg = {}) {
  const raw = cfg.media && cfg.media.api && typeof cfg.media.api === 'object' ? cfg.media.api : {};
  const envKey = str(process.env.DSH_MEDIA_API_KEY);
  const apiKey = str(raw.apiKey) || envKey;
  const baseURL = str(raw.baseURL).replace(/\/+$/, '');
  const imageModel = str(raw.imageModel);
  const videoModel = str(raw.videoModel);
  const enabled = raw.enabled !== false && Boolean(baseURL) && Boolean(imageModel || videoModel);
  return {
    enabled,
    configured: Boolean(baseURL && (imageModel || videoModel)),
    baseURL,
    imageModel,
    videoModel,
    imageSize: str(raw.imageSize) || '1024x1024',
    videoSize: str(raw.videoSize) || '1280x720',
    videoSeconds: Math.max(1, Math.min(30, Number(raw.videoSeconds) || 5)),
    timeoutMs: Math.max(10000, Math.min(600000, Number(raw.timeoutMs) || 180000)),
    pollMs: Math.max(500, Math.min(30000, Number(raw.pollMs) || 2500)),
    maxWaitMs: Math.max(30000, Math.min(3600000, Number(raw.maxWaitMs) || 900000)),
    editTransport: ['auto', 'edits', 'inline'].includes(str(raw.editTransport)) ? str(raw.editTransport) : 'auto',
    videoSubmitPath: str(raw.videoSubmitPath) || '/videos',
    videoStatusPath: str(raw.videoStatusPath) || '/videos/{id}',
    videoContentPath: str(raw.videoContentPath) || '/videos/{id}/content',
    videoImageField: str(raw.videoImageField) || 'image',
    videoSecondsField: str(raw.videoSecondsField) || 'seconds',
    apiKey,
    keySource: str(raw.apiKey) ? 'config' : (envKey ? 'env' : 'none'),
  };
}

/** 面板用：只回显密钥掩码，不回传明文。 */
export function apiPublic(cfg = {}) {
  const a = resolveApiConfig(cfg);
  return {
    enabled: Boolean(cfg.media?.api?.enabled) && a.configured,
    configured: a.configured,
    baseURL: a.baseURL,
    imageModel: a.imageModel,
    videoModel: a.videoModel,
    imageSize: a.imageSize,
    videoSize: a.videoSize,
    videoSeconds: a.videoSeconds,
    editTransport: a.editTransport,
    timeoutMs: a.timeoutMs,
    keyMasked: mask(a.apiKey),
    apiKeyMasked: mask(a.apiKey),
    keySource: a.keySource,
    models: [],
  };
}

function headers(a, json = true) {
  const h = {};
  if (json) h['content-type'] = 'application/json';
  if (a.apiKey) h.authorization = 'Bearer ' + a.apiKey;
  return h;
}

function dataUri(bytes, mime) {
  return 'data:' + mime + ';base64,' + Buffer.from(bytes).toString('base64');
}

function sniffMime(bytes) {
  if (!bytes || bytes.length < 12) return '';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return '';
}

function extensionOf(mime, fallback = 'png') {
  return { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm' }[mime] || fallback;
}

function dimensionsOf(bytes, mime) {
  const none = { width: 0, height: 0 };
  if (!bytes || bytes.length < 24) return none;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mime === 'image/png') return { width: view.getUint32(16), height: view.getUint32(20) };
  if (mime === 'image/jpeg') {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) { at += 1; continue; }
      const marker = bytes[at + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
      const length = view.getUint16(at + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
      }
      at += 2 + length;
    }
  }
  if (mime === 'image/webp') {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8 ' && bytes.length >= 30) return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    if (chunk === 'VP8L' && bytes.length >= 25) {
      const b = view.getUint32(21, true);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8X' && bytes.length >= 30) {
      return { width: 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)), height: 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) };
    }
  }
  return none;
}

/** 从 "1280x720" 之类的请求尺寸里取宽高；供应商不回传时用于展示。 */
function sizeDims(value) {
  const m = /^(\d{2,5})x(\d{2,5})$/i.exec(str(value));
  return m ? { width: Number(m[1]), height: Number(m[2]) } : { width: 0, height: 0 };
}

async function readImageRef(refKey, a) {
  const ref = str(refKey);
  if (!ref) throw new Error('参考图为空');
  if (ref.startsWith('data:')) {
    const m = /^data:([^;,]+)?;base64,(.*)$/is.exec(ref);
    if (!m) throw new Error('参考图 data URI 格式不对');
    const bytes = Buffer.from(m[2], 'base64');
    const mime = m[1] || sniffMime(bytes);
    if (!mime || !['image/png', 'image/jpeg', 'image/webp'].includes(mime)) throw new Error('参考图只支持 PNG / JPEG / WebP');
    return { bytes, mime, name: 'ref.' + extensionOf(mime) };
  }
  if (isHttpUrl(ref)) {
    let res;
    try { res = await fetch(ref, { signal: AbortSignal.timeout(a.timeoutMs) }); } catch (e) { throw new Error('参考图下载失败：' + (e.message || e)); }
    if (!res.ok) throw new Error('参考图下载失败：HTTP ' + res.status);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error('参考图超过 30MB');
    const mime = sniffMime(bytes);
    if (!mime) throw new Error('参考图只支持 PNG / JPEG / WebP');
    return { bytes, mime, name: 'ref.' + extensionOf(mime) };
  }
  const file = path.resolve(expandHome(ref));
  if (!fs.existsSync(file)) throw new Error('参考图不存在：' + file);
  if (!fs.statSync(file).isFile()) throw new Error('参考图不是文件：' + file);
  const bytes = fs.readFileSync(file);
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error('参考图超过 30MB');
  const mime = sniffMime(bytes);
  if (!mime) throw new Error('参考图不是 PNG / JPEG / WebP：' + path.basename(file));
  return { bytes, mime, name: path.basename(file) };
}

async function readRefs(body, a) {
  const list = Array.isArray(body.initImages) ? body.initImages.slice() : [];
  if (body.initImage) list.unshift(body.initImage);
  const unique = [];
  for (const item of list) {
    const key = str(item);
    if (key && !unique.includes(key)) unique.push(key);
  }
  if (unique.length > MAX_API_IMAGES) throw new Error('参考图最多 ' + MAX_API_IMAGES + ' 张');
  const out = [];
  for (const item of unique) out.push(await readImageRef(item, a));
  return out;
}

function imageRequest(body, a) {
  const payload = {
    model: a.imageModel,
    prompt: str(body.prompt),
  };
  const n = Math.max(1, Math.min(4, Number(body.n) || 1));
  payload.n = n;
  if (body.size || a.imageSize) payload.size = str(body.size || a.imageSize);
  if (body.quality && body.quality !== 'auto') payload.quality = str(body.quality);
  if (body.background && body.background !== 'auto') payload.background = str(body.background);
  return payload;
}

function buildEditForm(payload, images) {
  const form = new FormData();
  for (const [key, value] of Object.entries(payload)) form.append(key, String(value));
  const field = images.length > 1 ? 'image[]' : 'image';
  for (const img of images) form.append(field, new Blob([img.bytes], { type: img.mime }), img.name);
  return form;
}

function imageItems(json) {
  if (!json || typeof json !== 'object') throw new Error('供应商没有返回 JSON');
  if (json.error) throw new Error(providerError(json));
  const rows = Array.isArray(json.data) ? json.data
    : Array.isArray(json.images) ? json.images
      : Array.isArray(json.output) ? json.output
        : [];
  const out = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const b64 = row.b64_json || row.b64 || row.image_base64 || '';
    const url = row.url || row.image_url || '';
    if (b64 || url) out.push({ b64: str(b64), url: str(url), revisedPrompt: str(row.revised_prompt) });
  }
  if (!out.length) throw new Error('供应商没有返回图片');
  return out;
}

async function fetchBytes(url, a, maxBytes, withAuth = false) {
  let res;
  try {
    res = await fetch(url, {
      headers: withAuth && a.apiKey && url.startsWith(apiRoot(a.baseURL)) ? { authorization: 'Bearer ' + a.apiKey } : {},
      signal: AbortSignal.timeout(a.timeoutMs),
    });
  } catch (e) {
    throw new Error('下载生成文件失败：' + (e.message || e));
  }
  if (!res.ok) throw new Error('下载生成文件失败：HTTP ' + res.status);
  const contentLength = Number(res.headers.get('content-length') || 0);
  if (contentLength > maxBytes) throw new Error('生成文件超过大小限制');
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > maxBytes) throw new Error('生成文件超过大小限制');
  return { bytes, contentType: str(res.headers.get('content-type')).split(';')[0].toLowerCase() };
}

async function imageBytes(item, a) {
  if (item.b64) {
    const bytes = Buffer.from(item.b64.replace(/^data:[^,]+,/i, ''), 'base64');
    const mime = sniffMime(bytes);
    if (!mime) throw new Error('供应商返回的图片格式无法识别');
    return { bytes, mime };
  }
  const url = asHttpUrl(item.url, a.baseURL);
  if (!url) throw new Error('供应商返回的图片地址无效');
  const { bytes, contentType } = await fetchBytes(url, a, MAX_IMAGE_BYTES, false);
  const mime = sniffMime(bytes) || (contentType.startsWith('image/') ? contentType : '');
  if (!mime) throw new Error('供应商返回的图片格式无法识别');
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime)) throw new Error('云端生图只支持 PNG / JPEG / WebP');
  return { bytes, mime };
}

/** 云端生图。返回二进制和元数据，由媒体引擎落盘。 */
export async function generateApiImage(cfg, body = {}) {
  const a = resolveApiConfig(cfg);
  if (!a.enabled) throw new Error('云端媒体 API 还没启用，请先在「媒体创作」里填写地址、模型和密钥');
  if (!a.imageModel) throw new Error('云端生图模型没有填写');
  const prompt = str(body.prompt);
  if (!prompt) throw new Error('生图提示词不能为空');
  const refs = await readRefs(body, a);
  const payload = imageRequest(body, a);
  let json;
  const inline = a.editTransport === 'inline'
    || (a.editTransport === 'auto' && /agnes-ai\.(cn|com)/i.test(a.baseURL));
  if (refs.length && inline) {
    payload.extra_body = { image: refs.map((r) => dataUri(r.bytes, r.mime)) };
    json = await requestJson(joinApi(a.baseURL, '/images/generations'), {
      method: 'POST', headers: headers(a), body: JSON.stringify(payload),
    }, a.timeoutMs, a.apiKey);
  } else if (refs.length) {
    json = await requestJson(joinApi(a.baseURL, '/images/edits'), {
      method: 'POST', headers: headers(a, false), body: buildEditForm(payload, refs),
    }, a.timeoutMs, a.apiKey);
  } else {
    json = await requestJson(joinApi(a.baseURL, '/images/generations'), {
      method: 'POST', headers: headers(a), body: JSON.stringify(payload),
    }, a.timeoutMs, a.apiKey);
  }
  const item = imageItems(json)[0];
  const { bytes, mime } = await imageBytes(item, a);
  const dims = dimensionsOf(bytes, mime);
  return {
    bytes, mime, ext: extensionOf(mime, 'png'),
    width: dims.width || 0, height: dims.height || 0,
    revisedPrompt: item.revisedPrompt,
    model: a.imageModel,
    referenceCount: refs.length,
    transport: refs.length ? (inline ? 'inline' : 'edits') : 'generations',
  };
}

function taskStatus(json) {
  const raw = nested(json, ['status', 'state', 'task_status', 'phase']);
  return str(raw).toLowerCase();
}

function taskId(json) {
  return str(nested(json, ['id', 'task_id', 'taskId', 'job_id', 'video_id']));
}

function asHttpUrl(value, base = '') {
  const raw = str(value);
  if (!raw) return '';
  if (isHttpUrl(raw)) return raw;
  if (base && raw.startsWith('/')) {
    try {
      const u = new URL(raw, base);
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : '';
    } catch { /* 不是合法相对地址 */ }
  }
  return '';
}

function resultUrl(json, base = '') {
  const direct = nested(json, ['url', 'video_url', 'videoUrl', 'output_url', 'download_url']);
  const url = asHttpUrl(direct, base);
  if (url) return url;
  const content = nested(json, ['content']);
  if (content && typeof content === 'object') {
    const inner = asHttpUrl(content.url, base);
    if (inner) return inner;
  }
  const data = json && json.data;
  if (Array.isArray(data)) {
    for (const row of data) {
      const inner = row && asHttpUrl(row.url, base);
      if (inner) return inner;
    }
  }
  return '';
}

function resultB64(json) {
  return str(nested(json, ['b64_json', 'b64', 'video_base64']));
}

function statusUrl(a, id) {
  const p = a.videoStatusPath.replace(/\{id\}/g, encodeURIComponent(id));
  return joinApi(a.baseURL, p);
}

function contentUrl(a, id) {
  return joinApi(a.baseURL, a.videoContentPath.replace(/\{id\}/g, encodeURIComponent(id)));
}

/** 云端异步生视频：提交、轮询、下载。 */
export async function generateApiVideo(cfg, body = {}) {
  const a = resolveApiConfig(cfg);
  if (!a.enabled) throw new Error('云端媒体 API 还没启用，请先在「媒体创作」里填写地址、模型和密钥');
  if (!a.videoModel) throw new Error('云端生视频模型没有填写');
  const prompt = str(body.prompt);
  if (!prompt) throw new Error('生视频提示词不能为空');
  const refs = await readRefs(body, a);
  const payload = { model: a.videoModel, prompt };
  if (body.size || a.videoSize) payload.size = str(body.size || a.videoSize);
  payload[a.videoSecondsField] = Math.max(1, Math.min(30, Number(body.seconds) || a.videoSeconds));
  if (refs.length) payload[a.videoImageField] = dataUri(refs[0].bytes, refs[0].mime);
  if (refs.length > 1) payload.images = refs.map((r) => dataUri(r.bytes, r.mime));
  const submit = await requestJson(joinApi(a.baseURL, a.videoSubmitPath), {
    method: 'POST', headers: headers(a), body: JSON.stringify(payload),
  }, a.timeoutMs, a.apiKey);
  let id = taskId(submit);
  let url = resultUrl(submit, a.baseURL);
  let b64 = resultB64(submit);
  const failedStatus = ['failed', 'error', 'cancelled', 'canceled', 'expired'];
  const doneStatus = ['succeeded', 'success', 'completed', 'complete', 'done', 'finished'];
  let status = taskStatus(submit);
  if (failedStatus.includes(status)) throw new Error('视频生成失败：' + (providerError(submit, 0, a.apiKey) || status));
  if (!id && !url && !b64) throw new Error('供应商没有返回视频任务 id 或视频地址');
  const started = Date.now();
  let lastJson = submit;
  while (!url && !b64 && id && !doneStatus.includes(status)) {
    if (Date.now() - started > a.maxWaitMs) throw new Error('视频任务等待超过 ' + Math.round(a.maxWaitMs / 60000) + ' 分钟');
    await new Promise((r) => setTimeout(r, a.pollMs));
    lastJson = await requestJson(statusUrl(a, id), { method: 'GET', headers: headers(a) }, a.timeoutMs, a.apiKey);
    status = taskStatus(lastJson);
    url = resultUrl(lastJson, a.baseURL);
    b64 = resultB64(lastJson);
    if (failedStatus.includes(status)) {
      throw new Error('视频生成失败：' + (providerError(lastJson, 0, a.apiKey) || status));
    }
    if (doneStatus.includes(status)) break;
    if (body.onProgress) {
      const pct = Math.max(3, Math.min(94, 3 + Math.round((Date.now() - started) / a.maxWaitMs * 90)));
      try { body.onProgress(pct, '视频任务 ' + (status || 'running') + ' · ' + id); } catch { /* ignore */ }
    }
  }
  let bytes;
  let mime = 'video/mp4';
  if (b64) {
    bytes = Buffer.from(b64.replace(/^data:[^,]+,/i, ''), 'base64');
  } else if (url) {
    const downloaded = await fetchBytes(url, a, MAX_VIDEO_BYTES, false);
    bytes = downloaded.bytes;
    if (downloaded.contentType.startsWith('video/')) mime = downloaded.contentType;
  } else {
    // 部分供应商成功后只给任务 id，视频内容在 /videos/{id}/content。
    const content = await fetchBytes(contentUrl(a, id), a, MAX_VIDEO_BYTES, true);
    bytes = content.bytes;
    if (content.contentType.startsWith('video/')) mime = content.contentType;
    if (content.contentType.includes('json')) {
      const json = JSON.parse(bytes.toString('utf8'));
      const inner = resultUrl(json, a.baseURL);
      if (!inner) throw new Error('视频内容接口没有返回视频地址');
      const d = await fetchBytes(inner, a, MAX_VIDEO_BYTES, false);
      bytes = d.bytes;
      if (d.contentType.startsWith('video/')) mime = d.contentType;
    }
  }
  if (!bytes || !bytes.length) throw new Error('视频任务完成但没有下载到文件');
  if (bytes.length > MAX_VIDEO_BYTES) throw new Error('视频文件超过 512MB');
  const dims = sizeDims(payload.size);
  return {
    bytes, mime, ext: extensionOf(mime, 'mp4'),
    model: a.videoModel, taskId: id, status: status || 'succeeded',
    width: dims.width, height: dims.height,
    seconds: Number(payload[a.videoSecondsField]) || a.videoSeconds,
    referenceCount: refs.length,
  };
}

/** 测试连接并尽力列出供应商模型；不实际生图，避免产生费用。 */
export async function testApiProvider(cfg) {
  const a = resolveApiConfig(cfg);
  if (!a.baseURL) throw new Error('请先填写 API 地址');
  const json = await requestJson(joinApi(a.baseURL, '/models'), {
    method: 'GET', headers: headers(a, false),
  }, Math.min(a.timeoutMs, 30000), a.apiKey);
  const rows = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : [];
  const models = rows.map((m) => str(m && (m.id || m.name || m.model))).filter(Boolean);
  return { ok: true, models, count: models.length, baseURL: a.baseURL };
}
