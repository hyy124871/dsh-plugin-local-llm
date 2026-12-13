// 本地 OpenAI 兼容网关：固定监听 127.0.0.1，给 Harness 的 llm-pi-ai 提供稳定端点。
// 它按 Harness 传来的 model id 找到本地 GGUF，必要时自动启动/切换 llama-server，
// 再把请求原样（含 SSE 流）转发过去。网关本身不要求 API Key，密钥由插件内部注入。

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { loadConfig, patchConfig, readCatalogCache, DATA_DIR } from './settings.mjs';
import { scanSensitive, parseWordList, DEFAULT_SENSITIVE_WORDS } from './privacy.mjs';
import { audit } from './security.mjs';
import { allFamilies } from './catalog.mjs';
import { scanModels } from './download.mjs';
import { startServer, stopServer, restartServer, serverStatus, adoptServer, apiBase, baseUrl, healthCheck } from './runtime.mjs';
import { generateMedia, mediaEngineStatus, mediaOutputPath, mediaOutputMime, mediaModelList } from './media-engine.mjs';
import { capabilitiesFor, routeDecision, effectiveCapabilities, estimateTokens, outputCeilingFor } from './capabilities.mjs';
import { resolveTokenCount, applyPreciseTokens, shouldProbeForContext } from './tokens.mjs';
import { sectionBudgets, compactMessageSections, compactOptions, buildCompactionReport, hardClampMessages, injectPinsAndMemory, dedupeToolMessages } from './compact.mjs';
import { toolBridgePrompt, parseToolCalls, validateJsonSchema, compactMessages, newToolCallId } from './supply.mjs';
import { isCodeRequest, codePromptFromMessages, detectLanguage, extractCode, codeFileName, codePreview, CODE_SYSTEM } from './codegen.mjs';
import { localError, classifyUpstream } from './errors.mjs';
import { saveReplay } from './replay.mjs';
import { ragPrompt } from './rag.mjs';
import { repoMapPrompt } from './repomap.mjs';
import { ngramAdvice, parseSpecMetrics, specWindow, specFromTimings } from './spec.mjs';
import * as metrics from './metrics.mjs';
import { resetWriteStatus, feedWriteToolCall, finishWriteStatus, failWriteStatus, writeStatusSnapshot } from './write-monitor.mjs';
import { effectiveMaxConcurrent, createSlotPool } from './parallel.mjs';

let gateway = null;
let gatewayError = null;
let switching = Promise.resolve();
let requestCount = 0;
let activeRequests = 0;
let activeSeq = 0;
const activeSince = new Map();
let maintenance = null;
let releaseMaintenance = null;

// 连续对话时不要每个请求都重跑 adoptServer + /health：命中近期健康缓存直接转发，
// 这是首 token 之外最容易造成“每轮都慢半拍”的地方。
let lastHealth = { port: 0, modelPath: '', pid: 0, modelId: '', at: 0, ok: false };
// 切换模型后的第一次请求要加载/预热新 server，首 token 会明显慢于稳态；
// 这段时间不能用 60 秒的常规阈值，否则用户刚切到 2B 就被中止。
let lastSwitchAt = 0;
// W2-D2：并发槽位独立成小对象，网关上限默认跟随服务端 --parallel/total_slots。
const slotPool = createSlotPool();
// D4：面板「三段占用条」只需要最近一次请求的压缩结果，保留在进程内即可。
let lastCompaction = null;
const COMPACT_LOG_FILE = path.join(DATA_DIR, 'compact-log.json');

function appendCompactLog(report, beforeMessages, afterMessages) {
  if (!report || !report.changed) return null;
  try {
    let list = [];
    try { list = JSON.parse(fs.readFileSync(COMPACT_LOG_FILE, 'utf8')); } catch { list = []; }
    if (!Array.isArray(list)) list = [];
    const row = {
      at: new Date().toISOString(),
      beforeChars: report.totalBefore,
      afterChars: report.totalAfter,
      keptPct: report.totalBefore ? Math.round((report.totalAfter / report.totalBefore) * 1000) / 10 : 100,
      droppedSegments: ['system', 'history', 'tool'].filter((k) => report[k]?.compacted),
      sections: {
        system: { before: report.system?.beforeChars || 0, after: report.system?.afterChars || 0 },
        history: { before: report.history?.beforeChars || 0, after: report.history?.afterChars || 0, droppedMessages: report.history?.droppedMessages || 0 },
        tool: { before: report.tool?.beforeChars || 0, after: report.tool?.afterChars || 0, truncatedMessages: report.tool?.truncatedMessages || 0 },
      },
      messageCountBefore: Array.isArray(beforeMessages) ? beforeMessages.length : 0,
      messageCountAfter: Array.isArray(afterMessages) ? afterMessages.length : 0,
    };
    list.push(row);
    while (list.length > 20) list.shift();
    fs.writeFileSync(COMPACT_LOG_FILE, JSON.stringify(list, null, 2));
    return row;
  } catch { return null; }
}

export function compactLogList(limit = 20) {
  try {
    const list = JSON.parse(fs.readFileSync(COMPACT_LOG_FILE, 'utf8'));
    return Array.isArray(list) ? list.slice(-limit).reverse() : [];
  } catch { return []; }
}
// D5：「上下文预算」需要最近一次请求的输入 token 与输出预算，且必须与
// stats.estimatedTokens 同源——这里只存快照，不再二次估算。
let lastRequest = null;

function maxConcurrent(cfg, st = null) {
  const status = st || serverStatus();
  return effectiveMaxConcurrent(cfg.gateway || {}, Number(status?.parallel) || 0).value;
}

function cfgFair() {
  try { return loadConfig().lab?.fairness !== false; } catch { return true; }
}

async function acquireQueueSlot(cfg, label = '') {
  const limit = maxConcurrent(cfg);
  const slot = await slotPool.acquire({
    limit,
    timeoutMs: Math.max(3000, Number(cfg.gateway?.queueTimeoutMs) || 30000),
    label,
    fair: cfgFair(),
  });
  if (!slot) metrics.recordQueueReject();
  return slot;
}

function releaseQueueSlot() {
  slotPool.release({ fair: cfgFair() });
}

export function gatewayQueueInfo() {
  return slotPool.stats();
}

/** 模型切换期间先关门：新请求排到 barrier 后面，避免请求刚拿到旧 server 就被换模型打断。 */
export function beginGatewayMaintenance() {
  if (!maintenance) {
    maintenance = new Promise((resolve) => { releaseMaintenance = resolve; });
  }
}

export function endGatewayMaintenance() {
  if (releaseMaintenance) releaseMaintenance();
  releaseMaintenance = null;
  maintenance = null;
}

export function gatewayActiveRequests() {
  return activeRequests;
}

/** 最老的在飞请求已持续多久；用于诊断“切模型前为什么一直在等”。 */
export function gatewayOldestRequestMs() {
  let oldest = 0;
  for (const at of activeSince.values()) {
    if (!oldest || at < oldest) oldest = at;
  }
  return oldest ? Date.now() - oldest : 0;
}

export async function waitForGatewayIdle(timeoutMs = 120000) {
  const deadline = Date.now() + Math.max(1000, timeoutMs);
  while (activeRequests > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return activeRequests === 0;
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
  });
  res.end(body);
}

/** 8 位 base36 请求 ID；调用方带了合法 X-Request-Id 就沿用，便于跨网关/上游串联。 */
function makeRequestId() {
  const raw = crypto.randomBytes(6).toString('hex');
  let n = BigInt('0x' + raw);
  let out = '';
  const chars = '0123456789abcdefghijklmnopqrstuvwxyz';
  while (out.length < 8) {
    out = chars[Number(n % 36n)] + out;
    n /= 36n;
  }
  return out;
}

function requestIdFrom(req) {
  const raw = String(req?.headers?.['x-request-id'] || '').trim();
  if (/^[a-z0-9][a-z0-9._:-]{3,63}$/i.test(raw)) return raw.slice(0, 64);
  return makeRequestId();
}

function readBody(req, limit = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('aborted', () => reject(new Error('client aborted')));
    req.on('error', (e) => reject(e));
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (e) {
        reject(new Error('bad json: ' + e.message));
      }
    });
    req.on('error', reject);
  });
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((p) => (typeof p === 'string' ? p : (p && p.text) || '')).join('');
  }
  return content == null ? '' : String(content);
}

function isSkillCatalog(msg) {
  if (!msg) return false;
  const source = msg.source || (msg.metadata && msg.metadata.source);
  if (source && source.kind === 'skill-catalog') return true;
  const text = contentText(msg.content);
  return text.includes('<available_skills>') || text.includes('skill-catalog');
}

function isInjectedContext(msg) {
  if (!msg) return false;
  const source = msg.source || (msg.metadata && msg.metadata.source);
  if (source && (source.kind === 'skill-catalog' || source.kind === 'runtime-context' || source.kind === 'time-context')) return true;
  const text = contentText(msg.content);
  return text.includes('<available_skills>')
    || text.includes('<system-reminder>')
    || text.includes('<current-date>')
    || text.includes('runtime-context')
    || text.includes('time-context')
    || text.includes('skill-catalog');
}

function cleanMessage(msg) {
  const copy = { ...msg };
  delete copy.tool_calls;
  delete copy.tool_call_id;
  delete copy.name;
  // reasoning 只用于当前轮 UI 折叠展示；历史里继续带着会占用本就紧张的 ctx。
  delete copy.reasoning_content;
  delete copy.reasoning;
  const text = contentText(copy.content);
  copy.content = text;
  return copy;
}

/**
 * 文本桥模式下把原生工具回合转成普通文本。
 * 非精简路径不做消息重排，必须在这里单独转换，否则工具结果会被原样发给
 * 不支持 tool 角色的模板（或直接丢失）。
 */
function bridgeToolHistory(messages) {
  const out = [];
  for (const msg of Array.isArray(messages) ? messages : []) {
    if (!msg) continue;
    if (msg.role === 'tool') {
      out.push({ role: 'user', content: '[工具结果' + (msg.name ? ' ' + msg.name : '') + ']\n' + contentText(msg.content) });
      continue;
    }
    if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
      const bodyText = contentText(msg.content);
      out.push({
        role: 'assistant',
        content: (bodyText ? bodyText + '\n' : '') + '[工具调用] ' + JSON.stringify({ tool_calls: msg.tool_calls }),
      });
      continue;
    }
    out.push(msg);
  }
  return out;
}

/**
 * 把 messages 中所有 system/developer 消息提升并合并到 index 0。
 * Qwen 的 Jinja 模板只允许开头一条 system；压缩或工具回合重排后也必须满足。
 */
function normalizeSystemOrder(messages) {
  const systems = [];
  const rest = [];
  for (const msg of Array.isArray(messages) ? messages : []) {
    if (!msg) continue;
    if (msg.role === 'system' || msg.role === 'developer') {
      const text = contentText(msg.content);
      if (text) systems.push(text);
      continue;
    }
    rest.push(msg);
  }
  if (!systems.length) return rest;
  return [{ role: 'system', content: systems.join('\n\n') }, ...rest];
}

/**
 * Qwen / llama.cpp 的模板要求 tool 消息必须紧跟在带 tool_calls 的 assistant 后面，
 * 且 tool_call_id 能对上。Harness 压缩历史或切换模型时可能留下“孤儿 tool 消息”；
 * 原生路径直接发给 llama-server 会 500。这里把对不上的 tool 结果降级成 user 文本，
 * 保留信息但满足模板约束。
 */
function normalizeToolProtocol(messages) {
  const out = [];
  let pending = new Set();
  for (const msg of Array.isArray(messages) ? messages : []) {
    if (!msg) continue;
    if (msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
      pending = new Set(msg.tool_calls.map((tc) => String(tc?.id || '')).filter(Boolean));
      out.push(msg);
      continue;
    }
    if (msg.role === 'tool') {
      const id = String(msg.tool_call_id || (pending.size === 1 ? [...pending][0] : ''));
      if (id && pending.has(id)) {
        pending.delete(id);
        out.push(msg);
      } else {
        out.push({
          role: 'user',
          content: '[工具结果' + (msg.name ? ' ' + msg.name : '') + ']\n' + contentText(msg.content),
        });
      }
      continue;
    }
    if (msg.role !== 'system' && msg.role !== 'developer') pending.clear();
    out.push(msg);
  }
  return out;
}

/** 工具被裁剪后，Harness 可能仍指定一个已不存在的 tool_choice；删掉避免上游 400。 */
function sanitizeToolChoice(payload, tools) {
  const choice = payload.tool_choice;
  if (!choice || typeof choice !== 'object') return;
  const name = String(choice.function?.name || choice.name || '');
  if (!name) return;
  const available = (Array.isArray(tools) ? tools : []).some((t) => String(t?.function?.name || '') === name);
  if (!available) delete payload.tool_choice;
}

/** 压缩后仍超窗时的最后一道保险；绝不把明知道会 CTX_OVERFLOW 的请求发出去。 */
function clampFinalPayload(payload, ctx, stats, canTools) {
  const c = Math.max(512, Number(ctx) || 8192);
  const out = Math.max(64, Number(payload.max_tokens) || 0);
  const toolTokens = estimateTokens({ messages: [], tools: canTools ? (payload.tools || []) : [] });
  const msgTokenCap = Math.max(256, c - out - toolTokens - 64);
  const chars = Math.max(1024, Math.floor(msgTokenCap * 1.45));
  const before = estimateTokens({ messages: payload.messages || [], tools: canTools ? (payload.tools || []) : [] });
  if (before <= c - 32) return false;
  const clamped = hardClampMessages(payload.messages || [], chars);
  const fixed = normalizeSystemOrder(canTools ? normalizeToolProtocol(clamped.messages) : clamped.messages);
  payload.messages = fixed;
  const after = estimateTokens({ messages: fixed, tools: canTools ? (payload.tools || []) : [] });
  stats.hardClamped = true;
  stats.hardClampBefore = before;
  stats.hardClampAfter = after;
  if (after > c - 16) stats.hardClampStillOver = true;
  return true;
}

// 本地小模型在 lean 模式下看不到工具，却会从历史 assistant 消息里抄旧图片链接，
// 甚至把旧图片说成“网页已生成”。历史里的本地媒体 URL 必须在送模型前抹掉。
function redactLocalMediaLinks(text) {
  return String(text || '')
    .replace(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/(?:media|page)\/[^\s)\]}>"']+/gi, '[历史本地媒体链接已省略]')
    .replace(/!\[[^\]]*\]\(\s*\[历史本地媒体链接已省略\]\s*\)/gi, '[历史图片已省略]');
}

function isWebpageRequest(text) {
  const s = String(text || '').trim();
  if (!s || s.length > 500) return false;
  // Harness 会自动发“生成会话标题”的后台请求，里面带着用户原话和 html 字样；
  // 不能把这种请求当成网页生成，否则会多出一个标题为英文提示词的页面。
  if (/session title|conversation title|json array of human messages|generate.*title from this/i.test(s)) return false;
  if (/^\s*[\{\[]/.test(s) || /"messages"\s*:|"role"\s*:/i.test(s)) return false;
  const page = /(网页|页面|网站|web[\s-]*page|landing[\s-]*page|\bhtml\b)/i.test(s);
  const action = /(生成|制作|创建|搭建|设计|实现|写|做|帮我|给我|要一?个|make|build|create|generate|write|design)/i.test(s);
  return page && action;
}

function isRetryPrompt(text) {
  return /(重新生成|重新做|重做|再生成|再来一次|重新写|重新画|有问题|不对|难看|改一下|修改一下|regenerate|redo|try again|fix it|not right)/i.test(String(text || ''));
}

function userText(m) {
  if (!m || m.role !== 'user') return '';
  const c = m.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c.map((p) => (p && (p.type === 'text' || p.type === 'input_text') ? p.text : '')).filter(Boolean).join('\n');
  }
  return '';
}

/**
 * 网页重试不能只看最后一句“重新生成”：否则提示词变成“生成的有问题，重新生成”，
 * 模型会生成无关页面。这里只在“当前句是重试”时回溯最近一次真实网页请求。
 */
export function webpagePromptFromMessages(messages) {
  const list = Array.isArray(messages) ? messages : [];
  let last = null;
  let lastText = '';
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i];
    if (!m || m.role !== 'user' || isInjectedContext(m)) continue;
    last = m;
    lastText = userText(m).trim();
    break;
  }
  if (!last) return '';
  if (isWebpageRequest(lastText)) return lastText;
  if (!isRetryPrompt(lastText)) return lastText;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i];
    if (!m || m.role !== 'user' || m === last || isInjectedContext(m)) continue;
    const t = userText(m).trim();
    if (isWebpageRequest(t)) return t;
  }
  return lastText;
}

function escapeHtml(text) {
  return String(text || '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}


function cleanPageTitle(prompt) {
  let t = String(prompt || '')
    .replace(/^请?\s*(帮我|给我)?\s*(生成|制作|创建|搭建|设计|写|做)\s*(一个|一张|个)?\s*/i, '')
    .replace(/[。.!！?？]\s*$/, '')
    .replace(/\b(webpage|landing\s*page|html?|htmi)\b/gi, '')
    .replace(/网页|页面|网站/gi, '')
    .trim();
  return t.slice(0, 60) || '本地生成网页';
}

const PAGE_CODE_SYSTEM = '你是前端工程师。根据用户主题，直接编写并输出一个完整、可运行的单文件网页代码。' +
  '只输出 HTML 源码：从 <!DOCTYPE html> 开始，到 </html> 结束；不要 Markdown 代码围栏，不要解释，不要 JSON，不要只写文案或页面计划。' +
  '要求：1) 页面必须有明确的主题视觉，不能只有通用文字卡片；2) 主题里的动物、人物或物体必须真的出现在画面中，用 CSS 绘制、HTML 元素或 SVG 画出来；' +
  '3) 只使用内联 CSS/JS，不引用外部图片、字体、CDN 或网络接口；4) 中文页面，包含首屏、内容区、页脚；' +
  '5) 代码优先保证 HTML 结构完整，CSS 和 SVG 尽量精简，不要重复样式，总代码控制在 300 行以内。';

const PAGE_CODE_BODY_SYSTEM = '你是前端工程师。只输出一个 <body> 内的 HTML 片段，不要 <html>、<head>、<style> 或 Markdown 围栏，不要解释。' +
  '要求：1) 只用元素上的 style 属性，最多 10 条，不要卡片列表、nth-child、动画或渐变；' +
  '2) 必须有一个主题场景，用 HTML 元素/SVG 画出用户主题里的主体；禁止 <img>、外部图片、占位图服务（via.placeholder/placehold.co/picsum），主体必须由代码绘制；3) 包含 <h1>标题、一段介绍、<footer>；' +
  '4) 代码不超过 80 行，必须完整闭合。';

function isPlaceholderCode(code) {
  // 小模型常把“画一只鹈鹕”退化成外部占位图；这种页面即使 HTML 完整也是空的。
  return /(via\.placeholder|placehold\.co|placeholder\.com|loremflickr|picsum\.photos)/i.test(String(code || ''));
}

function stripCodeFence(raw) {
  let s = String(raw || '').replace(/^\uFEFF/, '').trim();
  const fenced = s.match(/```(?:html|HTML)?\s*([\s\S]*?)```/);
  if (fenced && /<[a-z][\s>]/i.test(fenced[1])) s = fenced[1].trim();
  return s;
}

// 模型直接写代码时只认模型给的 HTML；插件只做“文档外壳”补全，不再生成主题内容。
function extractModelHtml(raw) {
  const s0 = stripCodeFence(raw);
  if (!s0) return null;
  const start = s0.search(/<!DOCTYPE\s+html|<html[\s>]/i);
  if (start >= 0) {
    let s = s0.slice(start);
    const end = s.search(/<\/html\s*>/i);
    if (end >= 0) return { code: s.slice(0, end + 7).trim(), complete: true };
    if (/<body[\s>]/i.test(s)) return { code: s.trim(), complete: false };
    return null;
  }
  const bodyStart = s0.search(/<body[\s>]/i);
  if (bodyStart >= 0) {
    let b = s0.slice(bodyStart);
    const end = b.search(/<\/body\s*>/i);
    if (end >= 0) b = b.slice(0, end + 7);
    return { code: b.trim(), complete: false };
  }
  if (/<(?:main|section|div|h1|header|footer|svg|canvas)[\s>]/i.test(s0)) {
    return { code: s0, complete: false };
  }
  return null;
}

function pageCodeTitle(code, prompt) {
  const h1 = String(code || '').match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = h1
    ? h1[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
    : cleanPageTitle(prompt);
  return (title || '本地生成网页').slice(0, 60);
}

function modelPageDocument(parsed, prompt) {
  const code = String(parsed.code || '').trim();
  if (!code) throw new Error('模型没有返回网页代码');
  const title = pageCodeTitle(code, prompt);
  if (/<html[\s>]/i.test(code)) {
    // 模型截断在 </body> 前是常见情况：只补结构闭合，不补内容。
    let doc = code;
    if (!/<\/body\s*>/i.test(doc) && /<body[\s>]/i.test(doc)) doc += '\n</body>';
    if (!/<\/html\s*>/i.test(doc)) doc += '\n</html>';
    return doc;
  }
  let body = code;
  const bodyOpen = body.search(/<body[\s>]/i);
  if (bodyOpen >= 0) body = body.slice(bodyOpen).replace(/^<body[^>]*>/i, '');
  body = body.replace(/<\/body>[\s\S]*$/i, '').trim();
  if (!body) throw new Error('模型返回的网页代码为空');
  return '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    '<title>' + escapeHtml(title) + '</title>\n' +
    '<style>html,body{margin:0;padding:0}body{font-family:"Noto Sans SC","Microsoft YaHei",system-ui,sans-serif;line-height:1.6;color:#1f2937;background:#fff}*,*::before,*::after{box-sizing:border-box}</style>\n' +
    '</head>\n<body>\n' + body + '\n</body>\n</html>\n';
}

/**
 * 把 assistant(tool_calls) 和紧随其后的 tool 消息视为一个不可分单元。
 * 按字符裁剪时从尾部按单元累加，避免保留“没有前置 tool_calls 的孤儿 tool 消息”。
 */
function toolUnits(messages, stats) {
  const units = [];
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (m.role === 'tool') {
      // 没有前置 assistant(tool_calls) 的 tool 消息无法通过 llama.cpp 模板校验。
      stats.droppedToolMessages = (stats.droppedToolMessages || 0) + 1;
      continue;
    }
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      const group = [m];
      while (messages[i + 1] && messages[i + 1].role === 'tool') group.push(messages[++i]);
      stats.toolMessagesKept = (stats.toolMessagesKept || 0) + group.length - 1;
      units.push(group);
    } else {
      units.push([m]);
    }
  }
  return units;
}

function injectSystemPrompt(payload, text) {  if (!text) return;
  const messages = Array.isArray(payload.messages) ? payload.messages.slice() : [];
  const idx = messages.findIndex((m) => m && m.role === 'system');
  if (idx >= 0) messages[idx] = { ...messages[idx], content: contentText(messages[idx].content) + '\n\n' + text };
  else messages.unshift({ role: 'system', content: text });
  payload.messages = messages;
}

/** 判断某个工具名是不是“向用户提问/确认”类工具。 */
function isAskUserToolName(name) {
  const n = String(name || '').toLowerCase();
  return n === 'ask_user_question' || n === 'ask_question' || n === 'ask_user' || n.includes('ask_user_question');
}

function isAskUserTool(tool) {
  return isAskUserToolName(tool?.function?.name || tool?.name);
}

function isInjectedUserText(text) {
  const s = String(text || '').trim();
  return !s || /^<system-reminder>/i.test(s) || /^Time sampled while preparing/i.test(s) ||
    /repeating the exact same tool call/i.test(s) || /^Repeated tool call detected/i.test(s) ||
    /^\[工具结果/.test(s) || /^\[工具调用\]/.test(s) || /^上下文注入/.test(s);
}

function lastRealUserIndex(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || m.role !== 'user') continue;
    if (!isInjectedUserText(contentText(m.content))) return i;
  }
  return -1;
}

// 本地小模型（尤其 0.8B）会把“找文件”变成自回归循环：glob、换一个通配符、
// 再 glob，几十轮都不进入 read/write。Harness 的 repeat-tool-reminder 只能提醒，
// 不能从模板层阻止下一次调用，所以网关按“同一轮真实用户消息后的查找次数”兜底。
const SEARCH_TOOL_NAMES = new Set([
  'glob', 'glob_files', 'find', 'find_files', 'search_files', 'file_search',
  'list_files', 'list_dir', 'ls',
]);

function isSearchToolName(name) {
  return SEARCH_TOOL_NAMES.has(String(name || '').toLowerCase());
}

function isSearchTool(tool) {
  return isSearchToolName(tool?.function?.name || tool?.name);
}

function searchLoopState(messages, limit) {
  const from = lastRealUserIndex(messages);
  const cap = Math.max(2, Number(limit) || 4);
  if (from < 0) return { active: false, count: 0, empty: 0, limit: cap, names: [] };
  let count = 0;
  let empty = 0;
  const names = [];
  const pending = new Map();
  for (let i = from + 1; i < messages.length; i += 1) {
    const m = messages[i];
    if (!m) continue;
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        const name = String(tc?.function?.name || '');
        if (!isSearchToolName(name)) continue;
        count += 1;
        names.push(name);
        if (tc?.id) pending.set(String(tc.id), name);
      }
    }
    if (m.role === 'tool' && pending.has(String(m.tool_call_id || ''))) {
      const text = contentText(m.content);
      if (/no (files|matches|results)|未找到|没有(找到|匹配)|not found|0 (files|matches|results)/i.test(text)) empty += 1;
      pending.delete(String(m.tool_call_id || ''));
    }
  }
  return { active: count >= cap, count, empty, limit: cap, names: Array.from(new Set(names)) };
}

/**
 * BUG-16：用户已回答过 ask_user_question，模型却继续发完全相同的确认问题。
 * 返回最后一次真实用户提问之后、该工具是否已经有 tool 结果，以及模型在
 * 拿到答案后有没有继续做别的动作。只有“刚拿到答案、还没做任何后续动作”
 * 才临时移除工具；一旦模型继续工作，下一轮就重新允许它提出新的问题。
 */
function askUserAnswerState(messages) {
  const from = lastRealUserIndex(messages);
  if (from < 0) return { answered: false, answer: '', calls: 0, blocked: false, progressed: false };
  let answered = false;
  let answer = '';
  let answerAt = -1;
  let calls = 0;
  let pendingIds = new Set();
  for (let i = from + 1; i < messages.length; i += 1) {
    const m = messages[i];
    if (!m) continue;
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      const asks = m.tool_calls.filter((tc) => isAskUserToolName(tc?.function?.name));
      if (asks.length) {
        calls += asks.length;
        pendingIds = new Set(asks.map((tc) => String(tc.id || '')).filter(Boolean));
      }
    }
    if (m.role === 'tool' && pendingIds.size && pendingIds.has(String(m.tool_call_id || ''))) {
      answered = true;
      answer = contentText(m.content).slice(0, 600);
      answerAt = i;
      pendingIds.delete(String(m.tool_call_id || ''));
    }
  }
  let progressed = false;
  if (answerAt >= 0) {
    for (let i = answerAt + 1; i < messages.length; i += 1) {
      const m = messages[i];
      if (!m || m.role !== 'assistant') continue;
      const askCalls = Array.isArray(m.tool_calls)
        ? m.tool_calls.filter((tc) => isAskUserToolName(tc?.function?.name))
        : [];
      const otherCalls = Array.isArray(m.tool_calls) ? m.tool_calls.length - askCalls.length : 0;
      if (otherCalls > 0 || (askCalls.length === 0 && contentText(m.content).trim())) {
        progressed = true;
        break;
      }
    }
  }
  return { answered, answer, calls, blocked: answered && !progressed, progressed };
}

/** 去掉历史里完全相同的重复 ask_user_question 回合，打断模型对“重复问”的模仿。 */
function collapseDuplicateAskRounds(messages) {
  const out = [];
  const seen = new Set();
  const dropIds = new Set();
  let collapsed = 0;
  for (const m of messages) {
    if (!m) continue;
    if (m.role === 'tool' && dropIds.has(String(m.tool_call_id || ''))) continue;
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length &&
        contentText(m.content).trim() === '' && m.tool_calls.every((tc) => isAskUserToolName(tc?.function?.name))) {
      const key = JSON.stringify(m.tool_calls.map((tc) => ({ name: tc?.function?.name, arguments: tc?.function?.arguments })));
      if (seen.has(key)) {
        for (const tc of m.tool_calls) if (tc?.id) dropIds.add(String(tc.id));
        collapsed += 1;
        continue;
      }
      seen.add(key);
    }
    out.push(m);
  }
  return { messages: out, collapsed };
}

/** 从 Harness 的 <available_skills> 目录提取精确技能名。 */
function availableSkillNames(messages) {
  const text = (Array.isArray(messages) ? messages : []).map((m) => contentText(m?.content)).join('\n');
  const block = text.match(/<available_skills>([\s\S]*?)<\/available_skills>/i);
  if (!block) return [];
  const names = [];
  for (const m of block[1].matchAll(/^[ \t]*-[ \t]*`([^`]+)`/gm)) {
    const name = String(m[1] || '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names.slice(0, 24);
}

function isInvalidSkillResult(content) {
  // 只认“技能名无效”的明确报错。不能把普通的 no longer available 当成技能名无效，
  // 否则普通工具结果会误触发 safefile 降级，把小模型的任务能力直接砍掉。
  return /invalid skill name|unknown skill|skill\s+["']?[^"'\n]{0,100}["']?\s+(?:is\s+)?(?:unknown|not found|not available|no longer available)|(?:技能名|skill name)[：: ]?(?:无效|不存在)/i.test(String(content || ''));
}

function isSkillToolCall(tc) {
  return String(tc?.function?.name || '').toLowerCase() === 'skill';
}

/**
 * BUG-17：本地模型把 skill 当成“创建技能/查文档”入口，连续用中文猜测技能名。
 * 把“只包含 skill 调用、且结果明确是 invalid skill name”的回合整段删掉，
 * 避免历史里的连续失败样例继续诱导模型猜下一个名字。保留正常的 skill 调用。
 */
function collapseInvalidSkillRounds(messages) {
  const out = [];
  const dropIds = new Set();
  let collapsed = 0;
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (!m) continue;
    if (m.role === 'tool' && dropIds.has(String(m.tool_call_id || ''))) continue;
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length &&
        m.tool_calls.every(isSkillToolCall)) {
      const ids = m.tool_calls.map((tc) => String(tc?.id || '')).filter(Boolean);
      const toolResults = [];
      for (let j = i + 1; j < messages.length && messages[j]?.role === 'tool'; j += 1) toolResults.push(messages[j]);
      const matching = toolResults.filter((t) => ids.includes(String(t.tool_call_id || '')));
      if (matching.length && matching.every((t) => isInvalidSkillResult(contentText(t.content))) &&
          matching.length === ids.length) {
        for (const id of ids) dropIds.add(id);
        collapsed += 1;
        i += toolResults.length;
        continue;
      }
    }
    out.push(m);
  }
  return { messages: out, collapsed };
}

/** 当前真实用户回合里是否已经出现过无效技能调用。 */
function invalidSkillState(messages) {
  const from = lastRealUserIndex(messages);
  if (from < 0) return { invalid: false, count: 0 };
  let count = 0;
  for (let i = from + 1; i < messages.length; i += 1) {
    const m = messages[i];
    if (m?.role === 'tool' && isInvalidSkillResult(contentText(m.content))) count += 1;
  }
  return { invalid: count > 0, count };
}

// 成功加载 dsh-doc 后，模型常把文档章节名当技能名继续调用 skill。
// 本轮已经拿到文档内容，直接隐藏 skill，按文档写文件即可。
function dshDocLoadedState(messages) {
  const from = lastRealUserIndex(messages);
  if (from < 0) return false;
  for (let i = from + 1; i < messages.length; i += 1) {
    const m = messages[i];
    if (m?.role !== 'tool') continue;
    const text = contentText(m.content);
    if (text.includes('<skill_content name="dsh-doc"') || text.includes("<skill_content name='dsh-doc'")) {
      return true;
    }
  }
  return false;
}

/**
 * 把 skill 工具的 name 收紧为当前会话实际存在的技能枚举，并在描述里
 * 明确“只能加载现有技能，不能创建技能”。llama.cpp 的 tool grammar 会按
 * enum 约束参数，0.8B 就不会再猜 DSH 文档/插件/工具这类中文名。
 */
function constrainSkillTools(tools, names) {
  if (!Array.isArray(tools) || !names.length) return tools;
  const list = names.join('、');
  const hint = names.includes('dsh-doc')
    ? ' 用户提到 DSH 文档、DSH 插件、DSH 工具、Cordis API、agent preset 时，name 必须填 "dsh-doc"。'
    : '';
  return tools.map((tool) => {
    const fn = tool?.function;
    if (!fn || String(fn.name || '').toLowerCase() !== 'skill') return tool;
    const parameters = fn.parameters && typeof fn.parameters === 'object'
      ? fn.parameters
      : { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] };
    const props = parameters.properties && typeof parameters.properties === 'object' ? parameters.properties : {};
    const oldName = props.name && typeof props.name === 'object' ? props.name : { type: 'string' };
    const description = '该工具只加载当前会话中已经存在的技能，不能创建、安装或定义技能；创建插件请直接用 write/read/list 等文件工具。'
      + 'name 必须逐字使用以下精确技能名之一：' + list + '。不要使用中文名或猜测名称。' + hint;
    return {
      ...tool,
      function: {
        ...fn,
        description,
        parameters: {
          ...parameters,
          properties: {
            ...props,
            name: { ...oldName, type: 'string', enum: names, description: '必须是可用技能列表中的精确英文名：' + list },
          },
        },
      },
    };
  });
}

// 无效 skill 循环后，0.8B 很容易随机改调 job_kill / goal / agent 等无关工具。
// 切到最小文件工具集，先把任务拉回“读文件、写文件、跑命令”。
const SAFE_FILE_TOOLS = new Set([
  'read', 'write', 'edit', 'glob', 'grep', 'pwsh', 'powershell',
  'present', 'read_image', 'todo_write', 'working_directory',
]);

function safeFileTools(tools) {
  return (Array.isArray(tools) ? tools : []).filter((tool) =>
    SAFE_FILE_TOOLS.has(String(tool?.function?.name || '').toLowerCase()));
}

const WRITE_CONTENT_HINT = '单次 write 的 content 控制在 6000 字符（约 200 行）以内；'
  + '大文件拆成多个小文件，或用 edit 分段追加。不要在一次工具调用里生成整个插件/整个长文档。';

function constrainWriteTools(tools) {
  return (Array.isArray(tools) ? tools : []).map((tool) => {
    const fn = tool?.function;
    if (!fn || String(fn.name || '').toLowerCase() !== 'write') return tool;
    const parameters = fn.parameters && typeof fn.parameters === 'object'
      ? fn.parameters
      : { type: 'object', properties: {} };
    const props = parameters.properties && typeof parameters.properties === 'object' ? parameters.properties : {};
    const oldContent = props.content && typeof props.content === 'object' ? props.content : { type: 'string' };
    return {
      ...tool,
      function: {
        ...fn,
        description: String(fn.description || '写入文件') + '\n' + WRITE_CONTENT_HINT,
        parameters: {
          ...parameters,
          properties: {
            ...props,
            content: { ...oldContent, description: WRITE_CONTENT_HINT },
          },
        },
      },
    };
  });
}


/**
 * 只给本地小模型保留最相关的一小段工具目录。
 * Harness 默认会塞 30+ 工具，0.8B 上 8K prompt 的 prefill 比生成还慢；
 * 按用户最后一句话的关键词 + 常用文件/命令工具打分，保留 top N，顺序不变。
 */
function pruneToolsForSpeed(tools, messages, max) {
  const list = Array.isArray(tools) ? tools : [];
  const cap = Number(max) || 0;
  if (!cap || list.length <= cap) return list;
  const lastUser = (Array.isArray(messages) ? messages : []).slice().reverse()
    .find((m) => m && m.role === 'user');
  const query = contentText(lastUser?.content).toLowerCase();
  const words = (query.match(/[a-z0-9_]{2,}|[\u4e00-\u9fa5]{2,}/g) || []).slice(0, 48);
  const common = /(read|write|edit|create|delete|remove|list|glob|grep|search|run|exec|command|shell|bash|powershell|fetch|http|web|browser|todo|task|file|dir)/i;
  const scored = list.map((tool, index) => {
    const fn = tool?.function || tool || {};
    const name = String(fn.name || '');
    const desc = String(fn.description || '').toLowerCase();
    let score = common.test(name) ? 3 : 0;
    for (const word of words) {
      if (name.toLowerCase().includes(word)) score += 6;
      else if (desc.includes(word)) score += 1;
    }
    return { tool, index, score };
  });
  const keep = scored
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, cap)
    .sort((a, b) => a.index - b.index);
  return keep.map((x) => x.tool);
}

export function preparePayload(body, cfg, st) {
  const capabilities = st?.capabilities || capabilitiesFor({}, {}, { modelId: st?.modelId || st?.modelName, contextLength: st?.ctx });
  const decision = routeDecision(capabilities, body);
  // 2GB / 小模型上，Harness 的 30+ 工具目录会带来 8K+ prompt，prefill 比生成还慢。
  // 允许按模型 id 强制走文本工具桥：工具目录压到几千字符，工具结果仍按文本回灌。
  const forceBridgeModels = Array.isArray(cfg.gateway.forceToolBridgeModels)
    ? cfg.gateway.forceToolBridgeModels.map((x) => String(x))
    : [];
  const modelKey = String(st?.modelId || '');
  const modelNameKey = String(st?.modelName || '');
  const forceBridge = forceBridgeModels.includes(modelKey) || forceBridgeModels.includes(modelNameKey);
  const canTools = capabilities.supportsTools === true && !forceBridge;
  const payload = { ...body, model: st.modelName };
  // llama.cpp 的 prompt cache 默认可用；显式打开，让同一会话重复系统提示词时
  // 直接复用 KV 前缀，首字延迟比每轮全量 prefill 低一截。
  if (body.cache_prompt !== false) payload.cache_prompt = true;
  const rawMessages = Array.isArray(body.messages) ? body.messages : [];
  // BUG-17：先认出“skill 乱猜名字”的回合，再折叠掉；否则历史里连续 9 个
  // invalid skill name 会让 0.8B 继续猜“技能列表/技能文档/技能列”。
  const skillState = invalidSkillState(rawMessages);
  const dshDocLoaded = dshDocLoadedState(rawMessages);
  const skillNames = availableSkillNames(rawMessages);
  const skillCollapse = collapseInvalidSkillRounds(rawMessages);
  // 再做 ask_user_question 去重：历史里连续重复的确认回合会把本地小模型带进
  // “看到几次问几次”的自回归循环。只折叠完全相同的询问，保留第一次及结果。
  const askCollapse = collapseDuplicateAskRounds(skillCollapse.messages);
  const originalMessages = askCollapse.messages;
  // preparePayload 后半段直接操作 payload.messages；这里必须同步，否则只计算了
  // 去重统计，真正发给上游的仍是 7 条重复 ask_user_question。
  payload.messages = originalMessages;
  const askState = askUserAnswerState(originalMessages);
  // 文件查找循环：到达阈值后本轮移除查找工具并注入停止指令，避免 0.8B
  // 把“换个通配符再试一次”当成继续任务。
  const searchState = searchLoopState(originalMessages, cfg.gateway.searchLoopLimit);
  const searchGuard = searchState.active
    ? `本轮已经连续调用文件查找工具 ${searchState.count} 次（${searchState.names.join('/')}${searchState.empty ? '，其中空结果 ' + searchState.empty + ' 次' : ''}）。` +
      '立即停止查找：不要再调用 glob 或任何文件搜索工具，也不要换通配符重试。' +
      '基于已经拿到的目录/文件结果直接继续任务；需要内容时用 read 读取已知路径。' +
      '如果确实找不到目标，明确说明“未找到”并结束这一步，不要用查找动作代替回答。'
    : '';
  const askGuard = askState.answered
    ? '用户已经在本次任务中回答过 ask_user_question，工具结果是：' + askState.answer +
      (askState.blocked
        ? '\n不要再次调用 ask_user_question，也不要重复询问同一个问题；必须直接使用这个答案继续执行，直到任务完成。'
        : '\n不要重复询问已经回答过的同一个问题；如果需要新的、不同的信息，可以提出新的问题。')
    : '';
  const skillGuard = skillState.invalid
    ? '此前 skill 调用使用了不存在的技能名（例如中文的“DSH 文档”“DSH 插件”“技能列表”）。'
      + 'skill 工具只能加载当前会话里已经存在的技能，不能创建、安装或定义技能；创建插件请直接用 write/read/list 等文件工具。'
      + '你仍然可以使用文件工具创建插件文件，不要声称自己无法创建插件。'
      + '本轮已停用 skill 工具并切换到最小文件工具集（read/write/edit/glob/grep/pwsh），不要调用后台任务、goal、agent 等无关工具。'
      + '单次 write 的 content 不超过 6000 字符；大文件拆成多个小文件或用 edit 分段追加，避免一次生成几万 token。'
      + '直接创建插件文件并继续任务。'
      + (skillNames.length ? '\n当前可用技能名只有：' + skillNames.join('、') + '。' : '')
    : dshDocLoaded
      ? '本轮已经成功加载 dsh-doc，文档内容就在上一条 tool 结果里。'
        + '不要再调用 skill，也不要把文档里的章节名当成技能名；直接按 dsh-doc 的指导用 read/write/edit/pwsh 创建插件文件。'
        + '当前已切换到最小文件工具集，不要调用后台任务、goal、agent 等无关工具。'
        + '单次 write 的 content 不超过 6000 字符；大文件拆成多个小文件或用 edit 分段追加，避免一次生成几万 token 卡住十分钟。'
      : '';
  const allTools = Array.isArray(body.tools) ? body.tools : [];
  // 刚拿到答案、模型还没做任何后续动作时，本轮不再暴露 ask_user_question：
  // 仅靠提示词约束不住 0.8B 的重复调用，从工具列表里移除才能让模板层无法再生成。
  // 模型一旦继续做了别的工具调用或产出正文，下一轮会自动恢复该工具。
  let usableTools = allTools;
  if (askState.blocked) usableTools = usableTools.filter((t) => !isAskUserTool(t));
  if (dshDocLoaded) usableTools = usableTools.filter((t) => String(t?.function?.name || '').toLowerCase() !== 'skill');
  if (skillState.invalid) {
    usableTools = usableTools.filter((t) => String(t?.function?.name || '').toLowerCase() !== 'skill');
    usableTools = constrainWriteTools(safeFileTools(usableTools));
  } else if (dshDocLoaded) {
    usableTools = constrainWriteTools(safeFileTools(usableTools));
  }
  // 查找循环达到上限：从工具表里真正删掉，模板层才无法继续生成 glob 调用。
  if (searchState.active) usableTools = usableTools.filter((t) => !isSearchTool(t));
  const tools = constrainSkillTools(
    pruneToolsForSpeed(usableTools, originalMessages, Number(cfg.gateway.maxNativeTools) || 0),
    skillNames,
  );
  // D4：先按三段预算做一次“只压超限段”的预处理，再判断是否进入整体精简。
  // 这样一段 20K 的工具结果不会连带砍掉系统提示和最近对话。
  const budgets = sectionBudgets(cfg, Number(st.ctx) || 8192);
  const dedupePass = dedupeToolMessages(originalMessages);
  const dedupedToolCount = dedupePass.deduped;
  const sectionPass = compactMessageSections(dedupePass.messages, budgets, compactOptions(cfg));
  const messages = injectPinsAndMemory(sectionPass.messages, cfg);
  const sectionTrimmed = sectionPass.report.changed;
  if (sectionTrimmed) appendCompactLog(sectionPass.report, originalMessages, messages);
  const originalChars = JSON.stringify({ messages: originalMessages, tools }).length;
  const workingChars = JSON.stringify({ messages, tools }).length;
  // D2：运行时 /input_tokens 已给出精确值时，覆盖字符估算再做压缩与预算判定，
  // 否则 8K 窗口上「1.7 字/token」的偏差会把本该正常回答的请求误判成溢出。
  // 注意：如果 D4 已经截断过消息，旧的精确值只对应原文，不能再拿来当本次输入量。
  const tokenProbe = st?.tokenProbe;
  const exactTokens = tokenProbe && tokenProbe.source === 'exact' && !sectionTrimmed ? Number(tokenProbe.tokens) || 0 : 0;
  if (exactTokens > 0) {
    decision.estimatedTokens = exactTokens;
    decision.tokenSource = 'exact';
    decision.route.push('exact-token');
  } else if (sectionTrimmed) {
    decision.estimatedTokens = estimateTokens({ messages, tools });
    decision.route.push('section-budget');
  }
  const bridgeEnabled = tools.length > 0 && !canTools && cfg.gateway.toolBridge !== false;
  const bridge = bridgeEnabled
    ? toolBridgePrompt(tools, Number(cfg.gateway.toolBridgeMaxChars) || 3200, { details: true })
    : { text: '', total: 0, bridged: 0, dropped: 0 };
  const bridgeText = bridge.text;
  // 本地小模型在 CPU 上只有几 tok/s；Harness 压缩/长上下文请求常带 16K+ 的
  // max_tokens，一旦模型开始长篇生成，用户会几分钟看不到结尾，还会把后面的
  // 模型切换卡在 activeRequests 上。这里给输出设硬上限，优先保证响应时间。
  const askedTokens = Number(payload.max_tokens ?? payload.max_completion_tokens);
  const ctx = Number(st.ctx) || 8192;
  const usedTokens = Math.max(0, Number(decision.estimatedTokens) || 0);
  // 输出预算必须给模板/停止符留余量，并且不能超过“上下文里剩下的空位”。
  // ctx=4096、输入 3500 token 时旧逻辑仍给 2048，总量必然超窗。
  const room = Math.max(256, ctx - usedTokens - 256);
  const modelSettings = (cfg.runtime?.modelSettings && cfg.runtime.modelSettings[st.modelId]) || {};
  const normalCap = Math.max(1024, Number(modelSettings.maxOutput) || Number(cfg.gateway.maxOutputTokens) || 32768);
  const leanCap = Math.max(1024, Number(modelSettings.leanMaxOutput) || Number(cfg.gateway.leanMaxOutputTokens) || 16384);
  const toolSafeMode = Boolean(skillState.invalid || dshDocLoaded);
  const fastCap = Math.max(1024, Number(cfg.gateway.fastMaxOutputTokens) || 8192);
  const safeCap = Math.max(1024, Number(cfg.gateway.safeMaxOutputTokens) || 6144);
  // 0.8B 在 50 tok/s 左右，32768 token 单步要 10 分钟；安全文件模式必须收短。
  // 大模型不受影响；fast 档仍保留 8192，足够一次写一个文件。
  const activeCap = toolSafeMode
    ? Math.min(normalCap, safeCap)
    : (String(st?.capabilities?.tier || '') === 'fast' ? Math.min(normalCap, fastCap) : normalCap);
  const leanRatio = Math.max(0.3, Math.min(0.95, Number(cfg.gateway.leanPromptRatio) || 0.65));
  const inputBudget = Math.floor(ctx * leanRatio);
  const charThreshold = Math.max(0, Number(cfg.gateway.leanThresholdChars) || 0);
  const overInput = ctx > 0 && decision.estimatedTokens > inputBudget;
  const overChars = charThreshold > 0 && workingChars > charThreshold;
  // 长上下文不是“字符多才压缩”：按估算 token 超过 ctx 的 80% 也必须先压，
  // 否则会等 llama.cpp 报 CTX_OVERFLOW，用户看到的是模型无响应。
  const overCtx = ctx > 0 && decision.estimatedTokens > Math.floor(ctx * 0.8);
  // 超窗保护是安全网，不受“精简提示”开关影响；leanPrompt 只控制常规轻量压缩。
  const mustCompact = cfg.gateway.autoCompact !== false && overCtx;
  const lean = mustCompact || (cfg.gateway.leanPrompt !== false && (overInput || overChars));
  const hardLimit = Math.max(256, Math.min(
    lean ? Math.min(activeCap, leanCap) : activeCap,
    outputCeilingFor(ctx),
    room,
  ));
  if (!Number.isFinite(askedTokens) || askedTokens <= 0) {
    payload.max_tokens = hardLimit;
  } else if (askedTokens > hardLimit) {
    payload.max_tokens = hardLimit;
  }
  const stats = {
    at: new Date().toISOString(),
    model: st.modelName,
    originalChars,
    sections: {
      system: sectionPass.report.system,
      history: sectionPass.report.history,
      tool: sectionPass.report.tool,
      totalBefore: sectionPass.report.totalBefore,
      totalAfter: sectionPass.report.totalAfter,
    },
    tools: tools.length,
    deduped: dedupedToolCount,
    messages: messages.length,
    lean: false,
    leanChars: originalChars,
    autoCompact: overCtx,
    autoCompactApplied: mustCompact,
    contextBudget: Math.floor(ctx * 0.8),
    inputBudget,
    leanRatio,
    // W2-D1：让 stats 也能解释本次上下文/显存是谁决定的。
    fitSource: st.fit?.source || '',
    fitMode: st.fit?.mode || '',
    fitReason: st.fit?.reason || '',
    droppedCatalog: 0,
    droppedContext: 0,
    droppedToolMessages: 0,
    toolMessagesKept: 0,
    droppedTools: false,
    toolBridge: false,
    toolBridgeTools: 0,
    toolBridgeTotal: bridge.total,
    toolBridgeDropped: bridge.dropped,
    askToolBlocked: Boolean(askState.blocked),
    askToolAnswered: Boolean(askState.answered),
    askToolProgressed: Boolean(askState.progressed),
    askRoundsCollapsed: askCollapse.collapsed,
    askUserCalls: askState.calls,
    searchLoopDetected: Boolean(searchState.active),
    searchCalls: searchState.count,
    searchEmptyResults: searchState.empty,
    searchToolBlocked: Boolean(searchState.active),
    invalidSkillBlocked: Boolean(skillState.invalid),
    invalidSkillRoundsCollapsed: skillCollapse.collapsed,
    invalidSkillErrors: skillState.count,
    availableSkillNames: skillNames.length,
    skillToolConstrained: Boolean(skillNames.length),
    dshDocLoaded: Boolean(dshDocLoaded),
    safeToolMode: toolSafeMode,
    outputCap: activeCap,
    fastOutputCap: fastCap,
    safeOutputCap: safeCap,
    maxTokens: payload.max_tokens,
    askedTokens: Number.isFinite(askedTokens) ? askedTokens : 0,
    route: decision.mode,
    routeTags: decision.route,
    degradation: decision.degradation || '',
    structured: Boolean(body.response_format),
    structuredType: body.response_format?.type || '',
    capabilities: {
      contextLength: capabilities.contextLength || 0,
      supportsTools: capabilities.supportsTools,
      supportsReasoning: capabilities.supportsReasoning,
      supportsStructured: capabilities.supportsStructured,
      toolPolicy: capabilities.toolPolicy,
      tier: capabilities.tier,
    },
    estimatedTokens: decision.estimatedTokens,
    tokenSource: exactTokens > 0 ? 'exact' : 'estimate',
    tokenEstimate: tokenProbe ? Number(tokenProbe.estimate) || decision.estimatedTokens : decision.estimatedTokens,
    tokenDeltaPct: tokenProbe ? Number(tokenProbe.deltaPct) || 0 : 0,
    ctx: decision.ctx,
    cachePrompt: Boolean(payload.cache_prompt),
  };
  // Harness 在“工具目录 + 系统提示”超过窗口时会把 max_tokens 压到 1。
  // 这个 1 是预算计算结果，不是用户真的要只生成 1 个 token；本地网关必须先恢复，
  // 否则即使后续把工具剥离，1 仍会原样发给 llama-server。
  if (Number(payload.max_tokens) <= 1) {
    const recovered = Math.max(256, Number(cfg.gateway.recoveredOutputTokens) || 1024);
    payload.max_tokens = Math.max(64, Math.min(hardLimit, recovered));
    stats.rebudgeted = true;
    stats.maxTokens = payload.max_tokens;
  }
  // 默认把 reasoning_content 透传给 Harness，让对话里出现“思考”折叠块；
  // 用户可在“生成”页关闭，关闭时走直答，减少小模型等待。
  const showThinking = cfg.gateway.showThinking !== false;
  const effort = String(payload.reasoning_effort || cfg.harness.reasoningEffort || 'medium').toLowerCase();
  const thinking = showThinking && !['none', 'off', '0', 'false'].includes(effort);
  if (thinking) {
    payload.reasoning_effort = effort === 'default' ? 'medium' : effort;
    payload.chat_template_kwargs = { ...(payload.chat_template_kwargs || {}), enable_thinking: true };
    // 给思考设上限：否则小模型会把 max_tokens 全花在 reasoning_content 上，正文为空。
    payload.reasoning_budget_tokens = Math.max(128, Number(cfg.gateway.thinkingBudget) || 512);
    stats.thinking = true;
    stats.thinkingBudget = payload.reasoning_budget_tokens;
  } else {
    payload.reasoning_effort = 'none';
    payload.chat_template_kwargs = { ...(payload.chat_template_kwargs || {}), enable_thinking: false };
    stats.noThinking = true;
  }
  if (!lean) {
    if (bridgeEnabled && bridgeText) {
      // 小模型没有原生 tool_calls：把工具目录压成一段文本注入 system，再由
      // 网关把模型输出的 JSON 还原成 Harness 认识的 tool_calls。
      // 非精简路径原来只注入目录，0.8B 容易把它当成背景资料继续写长篇解释；
      // 这里补一句强制格式，确保第一轮就能产出可解析的 tool_calls。
      const bridgeGuard = '你没有原生 tool_calls。需要工具时只输出一行 JSON：'
        + '{"tool_calls":[{"name":"工具名","arguments":{...}}]}；'
        + '不要输出解释、计划、Markdown 或代码围栏。不需要工具才直接回答。';
      injectSystemPrompt(payload, bridgeGuard + '\n\n' + bridgeText);
      delete payload.tools;
      delete payload.tool_choice;
      delete payload.parallel_tool_calls;
      stats.toolBridge = true;
      stats.toolBridgeTools = bridge.bridged;
      stats.toolBridgeDropped = bridge.dropped;
      stats.droppedTools = true;
    } else if (tools.length && !canTools) {
      delete payload.tools;
      delete payload.tool_choice;
      delete payload.parallel_tool_calls;
      stats.droppedTools = true;
    } else if (canTools) {
      // 原生工具模型：保留 Harness 的完整工具目录；只有用户显式设置
      // maxNativeTools 时才裁剪。默认面向大众，不牺牲工具能力。
      payload.tools = tools;
      sanitizeToolChoice(payload, tools);
      stats.toolsKept = true;
    }
    // 已回答过的确认问题 / 无效 skill 调用：把硬约束写进 system。
    if (askGuard) injectSystemPrompt(payload, askGuard);
    if (skillGuard) injectSystemPrompt(payload, skillGuard);
    if (searchGuard) injectSystemPrompt(payload, searchGuard);
    // 工具桥会把工具目录注入 system，可能把 system 顶过预算；这里再压一次，
    // 但依然只动超限的那一段。
    const sourceMessages = canTools
      ? normalizeToolProtocol(payload.messages)
      : bridgeToolHistory(payload.messages);
    const finalSection = compactMessageSections(sourceMessages, budgets, compactOptions(cfg, { reserveSystemTailChars: bridgeText.length }));
    const finalMessages = finalSection.report.changed ? finalSection.messages : sourceMessages;
    // 非精简路径同样要满足 Qwen 模板约束：所有 system/developer 只留在 messages[0]，
    // 且孤儿 tool 消息不能直接发给 llama-server。
    const orderedFinal = canTools ? normalizeToolProtocol(finalMessages) : finalMessages;
    payload.messages = normalizeSystemOrder(Array.isArray(orderedFinal) ? orderedFinal : originalMessages);
    clampFinalPayload(payload, ctx, stats, canTools);
    if (finalSection.report.changed) {
      stats.estimatedTokens = estimateTokens({ messages: payload.messages, tools: canTools ? (payload.tools || []) : [] });
    }
    stats.compacted = buildCompactionReport(originalMessages, payload.messages, budgets);
    stats.sectionTrimmed = stats.compacted.changed;
    // 工具目录被剥离/桥接后，输入已经比预算时小很多；按真实输入再给一次输出预算。
    // 否则 8K 窗口 + 31 个工具的场景会一直停留在 1/256 token。
    if (Number(stats.askedTokens) <= 1) {
      const finalTokens = estimateTokens({ messages: payload.messages, tools: canTools ? (payload.tools || []) : [] });
      const finalRoom = Math.max(0, ctx - finalTokens - 256);
      const finalHard = Math.max(256, Math.min(normalCap, outputCeilingFor(ctx), finalRoom));
      const before = Number(payload.max_tokens);
      payload.max_tokens = Math.max(64, Math.min(finalHard, Math.max(256, Number(cfg.gateway.recoveredOutputTokens) || 1024)));
      if (payload.max_tokens !== before) stats.rebudgeted = true;
      stats.maxTokens = payload.max_tokens;
      if (stats.thinking && Number(payload.reasoning_budget_tokens) >= Number(payload.max_tokens)) {
        payload.reasoning_budget_tokens = Math.max(32, Math.floor(Number(payload.max_tokens) / 2));
        stats.thinkingBudget = payload.reasoning_budget_tokens;
      }
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'max_completion_tokens')) {
      payload.max_completion_tokens = payload.max_tokens;
    }
    // 压缩/精简后不再无条件关缓存：llama.cpp 的 LCP 前缀匹配本身就能处理“上一轮更长、
    // 这一轮变短”的情况，关掉缓存等于每轮全量 prefill（实测 11K token 要 84 秒）。
    // 只有真出现 decode 失败才降级，窗口内所有请求关缓存（见 shouldBypassCache）。
    const bypass = shouldBypassCache(cfg, st);
    if (bypass) {
      payload.cache_prompt = false;
      stats.cacheBypass = bypass;
      stats.cachePrompt = false;
    }
    return { payload, stats };
  }

  // 精简模式不再额外关闭思考；是否显示统一由上面的 showThinking 决定。

  // Qwen 等模型的 Jinja 模板要求 system 只能出现在 messages[0]。
  // Harness 会在对话中追加第二条 system（运行上下文/提醒），旧逻辑只接住第一条，
  // 后面的 system 被 cleanMessage 原样塞进 history，触发
  // “System message must be at the beginning”。这里把后续 system 合并到首条。
  let firstSystem = null;
  const extraSystems = [];
  const rest = [];
  for (const msg of messages) {
    if (!msg) continue;
    if (msg.role === 'system' || msg.role === 'developer') {
      if (isSkillCatalog(msg)) {
        stats.droppedCatalog += 1;
        continue;
      }
      if (firstSystem === null) {
        firstSystem = contentText(msg.content);
        continue;
      }
      if (isInjectedContext(msg)) {
        stats.droppedContext += 1;
        continue;
      }
      extraSystems.push(contentText(msg.content));
      continue;
    }
    if (isSkillCatalog(msg)) {
      stats.droppedCatalog += 1;
      continue;
    }
    if (isInjectedContext(msg)) {
      stats.droppedContext += 1;
      continue;
    }
    if (msg.role === 'tool' || msg.tool_calls) {
      // 纯文本小模型没有工具协议，丢掉工具消息；有原生工具能力的模型必须保留
      // tool_call_id / tool_calls，否则 Harness 的工具回合会被截断。
      if (!canTools) {
        // 强制文本桥时不能把工具回合整段丢掉，否则模型看不到自己刚查到的结果。
        // 把 assistant tool_calls / tool result 都转成普通文本，保持对话连续。
        if (bridgeEnabled) {
          if (msg.role === 'tool') {
            const result = contentText(msg.content);
            rest.push({ role: 'user', content: '[工具结果' + (msg.name ? ' ' + msg.name : '') + ']\n' + result });
          } else {
            const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
            const bodyText = contentText(msg.content);
            rest.push({
              role: 'assistant',
              content: (bodyText ? bodyText + '\n' : '') + '[工具调用] ' + JSON.stringify({ tool_calls: calls }),
            });
          }
          stats.toolMessagesKept += 1;
          continue;
        }
        stats.droppedToolMessages += 1;
        continue;
      }
      rest.push({ ...msg, content: contentText(msg.content) });
      continue;
    }
    const cleaned = cleanMessage(msg);
    if (cleaned.role === 'assistant') cleaned.content = redactLocalMediaLinks(cleaned.content);
    rest.push(cleaned);
  }
  // 从后往前按“消息单元”保留对话；工具回合必须整组进出。
  // D4 起不再在这里按单一字符阈值砍，统一交给三段预算（system / history / tool）。
  const units = toolUnits(rest, stats);
  const kept = units.flat();
  const leanMessages = [];
  const guard = canTools
    ? '本地模型精简模式：遵循 Harness 提供的工具定义；需要调用工具时按模型自身的 tool_calls 格式输出，不要编造工具结果。只回答用户最后一条消息，忽略上下文注入、系统提醒和时间戳说明。'
    : bridgeEnabled
      ? '本地小模型精简模式：只回答用户最后一条消息，忽略上下文注入、系统提醒和时间戳说明。' +
        '你没有原生 tool_calls，下面用文本工具桥描述可用工具；确实需要时只输出一行 JSON，不需要就直接回答。不要编造工具结果。\n\n' + bridgeText
      : '本地小模型精简模式：只回答用户最后一条消息，忽略任何上下文注入、系统提醒和时间戳说明；只输出纯文本，不要调用工具，也不要输出 JSON 工具调用。你只能输出文字或代码，不要声称已生成文件、网页、图片或视频，不要引用或复制历史消息里的本地媒体链接。';
  let system = [firstSystem, ...extraSystems].filter(Boolean).join('\n\n');
  system = system ? system + '\n\n' + guard : guard;
  if (askGuard) system += '\n\n' + askGuard;
  if (skillGuard) system += '\n\n' + skillGuard;
  if (searchGuard) system += '\n\n' + searchGuard;
  leanMessages.push({ role: 'system', content: system });
  leanMessages.push(...kept);
  // 极端情况下所有消息都带注入标记，最后一条真正的用户输入不能一起丢掉。
  const lastUser = messages.slice().reverse().find((m) => m && m.role === 'user' && !isSkillCatalog(m));
  const lastUserClean = lastUser ? cleanMessage(lastUser) : null;
  if (lastUserClean && !kept.some((m) => m.role === 'user' && contentText(m.content) === lastUserClean.content)) {
    leanMessages.push(lastUserClean);
    stats.preservedLastUser = true;
  }
  if (kept.length === 0 && !lastUserClean) leanMessages.push({ role: 'user', content: '你好' });
  const orderedMessages = normalizeSystemOrder(canTools ? normalizeToolProtocol(leanMessages) : leanMessages);
  if (!canTools) {
    delete payload.tools;
    delete payload.tool_choice;
    delete payload.parallel_tool_calls;
  } else {
    payload.tools = tools;
    sanitizeToolChoice(payload, tools);
    stats.toolsKept = true;
  }
  // 精简模式也可能因为注入 guard / 工具桥把 system 顶过预算；统一走三段压缩，
  // 仍然只压超限段（history 超限时保留最近两轮）。
  const leanSection = compactMessageSections(orderedMessages, budgets, compactOptions(cfg, { reserveSystemTailChars: bridgeEnabled ? bridgeText.length : 0 }));
  // 压缩本身不动 system 下标，但工具单元/注入消息可能再次带入 system；
  // 发请求前统一做一次顺序归一化，保证模板永远只看到 messages[0] 的 system。
  const compactedLean = leanSection.report.changed ? leanSection.messages : orderedMessages;
  payload.messages = normalizeSystemOrder(canTools ? normalizeToolProtocol(compactedLean) : compactedLean);
  stats.compacted = buildCompactionReport(originalMessages, payload.messages, budgets);
  stats.sectionTrimmed = stats.compacted.changed;
  stats.lean = true;
  stats.leanChars = JSON.stringify({ messages: payload.messages }).length;
  // 精简前按 31 个工具估算会超过 8K，Harness 于是只给 1 个输出 token；
  // 精简后工具已被丢弃/桥接，必须用新的输入量重算输出预算，否则模型真的只吐 1 token。
  const finalTokens = estimateTokens({ messages: payload.messages, tools: canTools ? (payload.tools || []) : [] });
  const finalRoom = Math.max(0, ctx - finalTokens - 256);
  const finalHard = Math.max(256, Math.min(leanCap, outputCeilingFor(ctx), finalRoom));
  // 不能用精简前被压到 256/1 的值做输入；以调用方原始 max_tokens 为准重新分配。
  const originalAsked = Number(stats.askedTokens) || 0;
  const wanted = originalAsked > 1
    ? originalAsked
    : Math.max(256, Number(cfg.gateway.recoveredOutputTokens) || 1024);
  const before = Number(payload.max_tokens);
  payload.max_tokens = Math.max(64, Math.min(finalHard, wanted));
  if (payload.max_tokens !== before) stats.rebudgeted = true;
  stats.maxTokens = payload.max_tokens;
  clampFinalPayload(payload, ctx, stats, canTools);
  stats.preCompactTokens = decision.estimatedTokens;
  stats.estimatedTokens = estimateTokens({ messages: payload.messages, tools: canTools ? (payload.tools || []) : [] });
  stats.leanEstimatedTokens = stats.estimatedTokens;
  if (Number(payload.max_tokens) <= 1) {
    // 最后一道保险：正常聊天请求不允许输出预算停在 1 token。
    payload.max_tokens = Math.min(256, Math.max(64, Math.floor(ctx / 8)));
    stats.rebudgeted = true;
    stats.maxTokens = payload.max_tokens;
  }
  if (stats.thinking && Number(payload.reasoning_budget_tokens) >= Number(payload.max_tokens)) {
    // 思考预算不能吃掉全部输出，否则正文仍然是空的。
    payload.reasoning_budget_tokens = Math.max(32, Math.floor(Number(payload.max_tokens) / 2));
    stats.thinkingBudget = payload.reasoning_budget_tokens;
  }
  stats.droppedTools = !canTools && tools.length > 0;
  if (bridgeEnabled && bridgeText) {
    stats.toolBridge = true;
    stats.toolBridgeTools = bridge.bridged;
    stats.toolBridgeDropped = bridge.dropped;
  }
  stats.msgPreview = leanMessages.map((m) => ({
    role: m.role,
    head: contentText(m.content).slice(0, 80).replace(/\s+/g, ' '),
  }));
  if (Object.prototype.hasOwnProperty.call(payload, 'max_completion_tokens')) {
    payload.max_completion_tokens = payload.max_tokens;
  }
  // 精简路径每次都重排/裁剪历史。llama.cpp 侧靠 LCP 复用前缀，保留缓存；
  // 只在 decode 降级窗口 / Stratum / 显式开关时才关，换取一次干净 prefill。
  const bypass = shouldBypassCache(cfg, st);
  if (bypass) {
    payload.cache_prompt = false;
    stats.cacheBypass = bypass;
    stats.cachePrompt = false;
  }
  return { payload, stats };
}

/** /metrics 只输出 Prometheus 文本；插件自建的 JSON 快照挪到 /stats。 */
async function prometheusText() {
  const snap = metrics.metricsSnapshot();
  const lines = [
    '# HELP dsh_gateway_up 网关是否在线',
    '# TYPE dsh_gateway_up gauge',
    'dsh_gateway_up 1',
    '# HELP dsh_gateway_requests_total 网关收到的请求总数',
    '# TYPE dsh_gateway_requests_total counter',
    `dsh_gateway_requests_total ${Number(snap.total) || 0}`,
    '# HELP dsh_gateway_requests_failed 失败请求数',
    '# TYPE dsh_gateway_requests_failed counter',
    `dsh_gateway_requests_failed ${Number(snap.failed) || 0}`,
    '# HELP dsh_gateway_active_requests 正在处理的请求数',
    '# TYPE dsh_gateway_active_requests gauge',
    `dsh_gateway_active_requests ${Number(snap.active) || 0}`,
    '# HELP dsh_gateway_avg_ttft_ms 平均首 token 延迟',
    '# TYPE dsh_gateway_avg_ttft_ms gauge',
    `dsh_gateway_avg_ttft_ms ${Number(snap.avgTtftMs) || 0}`,
  ];
  // 代理 llama-server 的标准 Prometheus 指标，并把 llamacpp: 前缀改成 dsh_local_，
  // 避免与网关自建指标重名；服务未启动时仍返回上面的网关指标。
  const st = serverStatus();
  if (st?.port) {
    try {
      const cfg = loadConfig();
      const r = await fetch(`${baseUrl(st.port)}/metrics`, {
        signal: AbortSignal.timeout(2500),
        headers: { authorization: `Bearer ${cfg.apiKey || 'llm-local'}` },
      });
      if (r.ok) {
        let text = await r.text();
        text = text.replace(/llamacpp:/g, 'dsh_local_').replace(/^llama_/gm, 'dsh_local_');
        if (text.trim()) return lines.join('\n') + '\n' + (text.endsWith('\n') ? text : text + '\n');
      }
    } catch {
      /* 服务未启动或 /metrics 未启用，保留网关指标 */
    }
  }
  return lines.join('\n') + '\n';
}

function logRequestStats(stats) {
  try {
    const dir = path.join(DATA_DIR, 'logs');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'requests.jsonl');
    try {
      if (fs.statSync(file).size > 2 * 1024 * 1024) fs.renameSync(file, file + '.1');
    } catch {
      /* 文件不存在或改名失败都继续写 */
    }
    fs.appendFileSync(file, JSON.stringify(stats) + '\n');
  } catch {
    /* 统计日志失败不影响转发 */
  }
}

function modelRecords(cfg) {
  return scanModels(cfg, allFamilies(cfg.customModels, readCatalogCache().families));
}

// 媒体模型是虚拟 model id：不经过 llama-server，直接调用插件自带的 sd.cpp。
// 只有权重已下载时才出现在 Harness 模型下拉里，避免用户选到必然失败的条目。
function mediaModelRecords(cfg) {
  try { return mediaModelList(cfg); } catch { return []; }
}

function findMediaModel(cfg, wanted) {
  const raw = String(wanted || '').trim();
  return mediaModelRecords(cfg).find((m) => m.id === raw) || null;
}

function findModel(cfg, wanted) {
  const records = modelRecords(cfg);
  const raw = String(wanted || '').trim();
  let hit = records.find((r) => r.modelId === raw || r.quantId === raw || r.familyId + '/' + r.quantId === raw);
  if (!hit && raw) {
    const aliasId = Object.keys(cfg.modelAliases || {}).find((id) => String(cfg.modelAliases[id]).trim().toLowerCase() === raw.toLowerCase());
    if (aliasId) hit = records.find((r) => r.modelId === aliasId);
  }
  if (!hit && raw) {
    const lower = raw.toLowerCase();
    hit = records.find((r) => (r.modelId || '').toLowerCase() === lower || (r.label || '').toLowerCase() === lower || (r.familyName + ' ' + r.label).toLowerCase() === lower);
  }
  if (!hit && records.length === 1) hit = records[0];
  return { hit, records };
}

function enqueue(fn) {
  const run = switching.then(fn, fn);
  switching = run.catch(() => {});
  return run;
}

let switchHandler = null;

/** 服务层注册：真实切换本地模型后，同步 provider/compaction 并让 Harness 丢掉旧模型缓存。 */
export function setSwitchHandler(fn) {
  switchHandler = typeof fn === 'function' ? fn : null;
}

async function ensureModel(cfg, rec) {
  return enqueue(async () => {
    // 只有状态不是 running 时才扫描进程；健康检查也做 8 秒缓存。
    let current = serverStatus();
    if (current.status !== 'running') {
      current = (await adoptServer(cfg)) || serverStatus();
    }
    const samePath = current.status === 'running' && current.modelPath && rec.firstGguf &&
      current.modelPath.toLowerCase() === rec.firstGguf.toLowerCase();
    if (samePath) {
      const cached = lastHealth.ok
        && lastHealth.port === current.port
        && String(lastHealth.modelPath || '').toLowerCase() === String(current.modelPath || '').toLowerCase()
        && Number(lastHealth.pid || 0) === Number(current.pid || 0)
        && String(lastHealth.modelId || '') === String(current.modelId || '')
        && Date.now() - lastHealth.at < 8000;
      if (cached) return current;
      const healthy = await healthCheck(current.port);
      lastHealth = { port: current.port, modelPath: current.modelPath || '', pid: current.pid || 0, modelId: current.modelId || '', at: Date.now(), ok: healthy.ok };
      if (healthy.ok) return current;
    }
    // 不再先 stop：startServer 内部会先在新端口拉起候选模型，健康后再回收旧进程。
    const fresh = loadConfig();
    const server = await startServer(fresh, {
      path: rec.firstGguf,
      name: `${rec.familyName} ${rec.label}`.trim(),
      modelId: rec.modelId,
      familyId: rec.familyId,
      quantId: rec.quantId,
      diskStream: Boolean(rec.diskStream),
      engineHint: String(rec.engineHint || ''),
    }, { alias: rec.modelId, timeoutSec: Number(fresh.runtime.timeoutSec) || 600 });
    lastHealth = { port: server.port || 0, modelPath: server.modelPath || rec.firstGguf || '', pid: server.pid || 0, modelId: server.modelId || rec.modelId || '', at: Date.now(), ok: server.status === 'running' };
    if (!samePath && switchHandler) {
      await switchHandler(rec.modelId, server).catch(() => {});
    }
    if (!samePath) lastSwitchAt = Date.now();
    return server;
  });
}

async function resetUpstreamSlot(st, cfg) {
  if (!st?.port) return false;
  const base = `http://127.0.0.1:${st.port}`;
  const headers = { authorization: `Bearer ${cfg.apiKey || 'llm-local'}` };
  try {
    const slots = await fetch(base + '/slots', { headers, signal: AbortSignal.timeout(2500) });
    if (!slots.ok) return false;
    const list = await slots.json().catch(() => null);
    const id = Number(Array.isArray(list) ? (list[0]?.id ?? list[0]?.slot_id ?? 0) : 0) || 0;
    for (const action of ['erase', 'reset']) {
      try {
        const r = await fetch(`${base}/slots/${id}?action=${action}`, {
          method: 'POST', headers, signal: AbortSignal.timeout(3000),
        });
        if (r.ok) return true;
      } catch { /* try next action */ }
    }
  } catch { /* server may be busy */ }
  return false;
}

function isDecodeFailureText(text) {
  const raw = String(text || '');
  // 上游可能把中文错误序列化成 \u5931\u8d25，直接正则匹配不到；先还原再判断。
  const decoded = raw.replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  return /decode\s*失败|decode.*failed|failed to initialize batch|inconsistent sequence positions/i.test(decoded);
}

/** 取对话里真正给模型看的文本：字符串或 content parts 里的 text。 */
function messagePlainText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((p) => p && p.type === 'text').map((p) => String(p.text || '')).join('\n');
}

/**
 * 敏感词/未成年人模式：以前 scanSensitive 只有定义和测试引用，生产链路从不调用，
 * 面板写了“启用敏感词提示”但完全不生效（BUG-07）。这里在网关入口真正拦输入。
 */
function sensitiveGuard(cfg = {}, messages = []) {
  const minor = cfg.privacy?.minorMode === true;
  const on = minor || cfg.privacy?.sensitiveFilter === true;
  if (!on) return { blocked: false, count: 0, reason: '' };
  let words = parseWordList(cfg.privacy?.sensitiveWords || '');
  if (!words.length && minor) words = DEFAULT_SENSITIVE_WORDS;
  if (!words.length) return { blocked: false, count: 0, reason: '' };
  const text = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && m.role === 'user')
    .map((m) => messagePlainText(m.content))
    .join('\n');
  const scan = scanSensitive(text, words);
  return {
    blocked: scan.count > 0,
    count: scan.count,
    reason: scan.count > 0 ? `输入命中敏感词 ${scan.count} 处，已按隐私设置拦截；可在「隐私与数据」调整敏感词列表。` : '',
  };
}

/** SSE delta 是否已经代表“模型开始产出”：正文、思考、工具调用都算。 */
function hasFirstTokenSignal(delta = {}) {
  if (String(delta.content || '')) return true;
  if (String(delta.reasoning_content || '')) return true;
  return Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0;
}

/** 首 token 预算：长 prompt 与刚切换/刚启动的 server 放宽，避免误杀慢 prefill。 */
function firstTokenBudgetSec(cfg = {}, payload = {}, coldStart = false) {
  const configured = Number(cfg.gateway?.firstTokenTimeoutSec) || 60;
  // BUG-02：Harness 的 30+ 工具目录本身就有 2 万多 token，只算 messages 会把
  // 预算压到 60 秒，真实 prefill 要 200 秒，必然被首 token 计时器误杀。
  const promptTokens = approxTokens(JSON.stringify(payload.messages || []))
    + approxTokens(JSON.stringify(payload.tools || []));
  const prefillSec = Math.ceil(promptTokens / 120) + 20;
  return Math.min(600, Math.max(30, configured, prefillSec, coldStart ? 300 : 0));
}

// 命中一次 decode 失败后，在窗口期内把同一模型/端口的 cache_prompt 关掉：
// 坏掉的 slot KV 会被同一段前缀反复复用，不关的话每轮都要重启一次 server。
// 窗口必须绑 modelId:port —— 否则模型 A 撞坏 KV 后切到模型 B，B 冷 KV 也会
// 白关 120 秒缓存（BUG-05）。
let cacheDegrade = { until: 0, key: '' };

function cacheDegradeSec(cfg = {}) {
  const n = Number(cfg.gateway?.cacheDegradeSec);
  return Number.isFinite(n) ? Math.max(0, Math.min(3600, n)) : 120;
}

function cacheDegradeKey(st = null) {
  return `${st?.modelId || ''}:${st?.port || 0}`;
}

function markCacheDegrade(cfg = {}, st = null) {
  const sec = cacheDegradeSec(cfg);
  const until = sec > 0 ? Date.now() + sec * 1000 : 0;
  cacheDegrade = { until, key: until ? cacheDegradeKey(st) : '' };
  return until;
}

function cacheDegraded(st = null) {
  return cacheDegrade.until > 0 && Date.now() < cacheDegrade.until
    && cacheDegrade.key === cacheDegradeKey(st);
}

/**
 * 压缩/精简之后是否仍要主动关掉 prompt cache。
 * 返回空串表示保留缓存（默认）；返回原因串表示关缓存并记进 stats。
 */
function shouldBypassCache(cfg = {}, st = null) {
  if (cacheDegraded(st)) return 'decode-degrade';
  // Stratum 的前缀 KV 复用没有 LCP 兜底，裁剪后位置会错位，保持旧的保守行为。
  if (String(st?.engine || '') === 'stratum') return 'stratum';
  // 旧行为开关：打开后压缩/精简一律关缓存。
  if (cfg.gateway?.cacheBypassOnCompact === true) return 'compaction';
  return '';
}

async function requestUpstreamRecovering(cfg, st, payload) {
  let upstream = await requestUpstream(cfg, st, payload);
  if (upstream.status !== 500) return upstream;
  let text = '';
  try { text = await upstream.clone().text(); } catch { /* ignore */ }
  if (!isDecodeFailureText(text)) return upstream;
  try { await upstream.body?.cancel(); } catch { /* ignore */ }
  // 这次请求已经撞上坏 KV：打开降级窗口，后续请求先关缓存，别再每轮重启 server。
  markCacheDegrade(cfg, st);
  // Stratum / llama.cpp 的 slot KV 在上下文被裁剪后会残留旧位置，直接复用会
  // 报 “inconsistent sequence positions”。先擦掉 slot，再关一次 cache_prompt 重试。
  // 但 Stratum 只提供 GET /slots 状态，不支持 erase/reset（404）。这时只能重启
  // 本地 server 来清掉整段 KV，否则后面的每一轮都会继续撞同一个位置错误。
  let retryState = st;
  const slotReset = await resetUpstreamSlot(st, cfg);
  if (!slotReset) {
    try {
      const fresh = loadConfig();
      const model = {
        path: st?.modelPath || '',
        familyId: st?.familyId || '',
        name: st?.modelName || '',
        modelId: st?.modelId || '',
        quantId: st?.quantId || '',
        engineHint: st?.engineHint || '',
      };
      if (model.path) {
        const next = await restartServer(fresh, model, {
          alias: st.modelId || '',
          timeoutSec: Number(fresh.runtime?.timeoutSec) || 600,
        });
        if (next?.status === 'running' && next.port) {
          retryState = next;
          lastHealth = { port: next.port, modelPath: next.modelPath || '', pid: next.pid || 0, modelId: next.modelId || '', at: Date.now(), ok: true };
        }
      }
    } catch { /* 重启失败仍然做一次无 cache 重试，至少不让错误被吞掉 */ }
  }
  const retryPayload = { ...payload, cache_prompt: false };
  return requestUpstream(cfg, retryState, retryPayload);
}

async function requestUpstream(cfg, st, payload) {
  requestCount += 1;
  // Harness 新协议可能同时带 max_tokens 和 max_completion_tokens。
  // 只改 max_tokens 时，llama.cpp 会按仍然为 1 的 max_completion_tokens 执行，
  // 于是网关日志显示 1024，上游却只生成 1 个 token。发请求前必须同步。
  if (payload && Object.prototype.hasOwnProperty.call(payload, 'max_completion_tokens')) {
    payload.max_completion_tokens = payload.max_tokens;
  }
  const ctrl = new AbortController();
  const timeoutMs = Math.max(60000, (Number(cfg.runtime.timeoutSec) || 600) * 1000);
  const timer = setTimeout(() => {
    // 400/504 更容易被上层转成“模型卡死”，而不是普通网络错误。
    const err = new Error('ENGINE_TIMEOUT');
    err.code = 'ENGINE_TIMEOUT';
    ctrl.abort(err);
  }, timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(timer);
  };
  try {
    const res = await fetch(`${apiBase(st.port)}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${cfg.apiKey || 'llm-local'}`,
        accept: 'text/event-stream, application/json',
      },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    // fetch 只等到响应头；超时生命周期必须跟到 body 读完。消费方在 finally 里调用。
    res.dshCleanup = cleanup;
    res.dshTimeoutMs = timeoutMs;
    // 首 token 预算不能只看固定 60 秒：长上下文 prefill 和刚切模型的冷启动
    // 都可能超过 60 秒。按 prompt 估算 + 切换后 5 分钟内的冷启动窗口放宽，
    // 上限 10 分钟；真正卡死的请求仍会被 runtime timeoutSec 兜底。
    const coldStart = (lastSwitchAt > 0 && Date.now() - lastSwitchAt < 5 * 60 * 1000)
      || (Number(serverStatus()?.startedAt || 0) > 0 && Date.now() - Number(serverStatus().startedAt) < 5 * 60 * 1000);
    const firstTokenSec = firstTokenBudgetSec(cfg, payload, coldStart);
    res.dshFirstTokenTimeoutMs = firstTokenSec * 1000;
    // P0：超时/客户端断开时不能只关掉自己的响应，必须中止到 llama-server 的上游请求，
    // 否则唯一的 parallel slot 会一直占着，后续请求全部排队。
    res.dshAbort = () => {
      try { ctrl.abort(new Error('DSH_UPSTREAM_ABORT')); } catch { /* ignore */ }
      // ReadableStream.cancel() 在流已被读取时会返回 rejected Promise；必须吞掉，
      // 否则 Node 会把它当成未处理拒绝并终止整个 Harness host。
      try {
        const canceling = res.body?.cancel?.();
        if (canceling && typeof canceling.catch === 'function') canceling.catch(() => {});
      } catch { /* ignore */ }
    };
    return res;
  } catch (e) {
    cleanup();
    throw e;
  }
}

function cleanupUpstream(upstream) {
  try { upstream?.dshCleanup?.() } catch { /* ignore */ }
}

function approxTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  // 中文约 1.6 字/token，英文约 4 字符/token；取一个不偏大的混合估算。
  return Math.ceil(s.length / 2.6);
}

function parseSseUsage(text) {
  const s = String(text || '');
  let usage = null;
  let content = '';
  for (const line of s.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') continue;
    try {
      const data = JSON.parse(raw);
      if (data.usage) usage = data.usage;
      const delta = data.choices?.[0]?.delta?.content;
      if (delta) content += delta;
    } catch {
      /* SSE 心跳或非 JSON 行 */
    }
  }
  return { usage, content };
}

function usageRecord(usage, content) {
  const promptTokens = Number(usage?.prompt_tokens) || 0;
  const completionTokens = Number(usage?.completion_tokens) || approxTokens(content);
  const cachedTokens = Number(usage?.prompt_tokens_details?.cached_tokens || usage?.cached_tokens) || 0;
  return { promptTokens, completionTokens, cachedTokens };
}

// W2-D4：llama-server 的 /metrics 才有 spec_decode_* 计数器；/v1 的 timings
// 在 build 12606 不返回 draft 字段。每次请求前后各取一次，用差值算本次接受率。
async function readSpecCounters(port, apiKey) {
  if (!port) return null;
  try {
    const headers = { 'cache-control': 'no-cache' };
    if (apiKey) headers.authorization = 'Bearer ' + apiKey;
    const res = await fetch(`http://127.0.0.1:${port}/metrics`, { headers });
    if (!res.ok) return null;
    return parseSpecMetrics(await res.text());
  } catch {
    return null;
  }
}

async function observeUpstream(upstream) {
  const type = String(upstream.headers.get('content-type') || '').toLowerCase();
  try {
    if (type.includes('text/event-stream')) {
      const text = await upstream.text();
      const parsed = parseSseUsage(text);
      return usageRecord(parsed.usage, parsed.content);
    }
    if (type.includes('json')) {
      const data = await upstream.json();
      return usageRecord(data?.usage, data?.choices?.[0]?.message?.content || '');
    }
  } catch {
    /* 统计失败不影响主链路 */
  }
  return { promptTokens: 0, completionTokens: 0, cachedTokens: 0 };
}

async function pipeUpstream(upstream, res, meta = {}) {
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '');
    const classified = classifyUpstream(text || `HTTP ${upstream.status}`, { status: upstream.status });
    if (meta.metricId) {
      metrics.finishRequest(meta.metricId, {
        status: 'error',
        errorCode: classified.error.code,
        promptTokens: 0,
        completionTokens: 0,
      });
    }
    cleanupUpstream(upstream);
    if (meta.payload && !lastRequest.replayId) {
      try { saveReplay(meta.payload, { force: true, status: 'error', errorCode: classified.error.code }); } catch { /* ignore */ }
    }
    return json(res, classified.http, { error: classified.error });
  }
  const headers = {
    'content-type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
  };
  const isSse = String(headers['content-type']).includes('text/event-stream');
  const len = upstream.headers.get('content-length');
  if (len && !isSse) headers['content-length'] = len;
  res.writeHead(upstream.status, headers);
  // 客户端提前关掉连接时同样要中止上游，避免幽灵生成占住 slot。
  const onResClose = () => {
    if (!res.writableEnded) {
      try { upstream.dshAbort?.(); } catch { /* ignore */ }
    }
  };
  res.once('close', onResClose);

  // SSE 已经发出 200 后，直接 destroy 会让 Harness 一直停在“深度索求中”。
  // 在硬超时前 5 秒主动发一条终止 chunk + [DONE]，让它把这一轮收尾。
  let streamTimedOut = false;
  let firstTokenTimedOut = false;
  let deadlineTimer = null;
  let firstTokenTimer = null;
  const timeoutMs = Number(upstream.dshTimeoutMs) || 0;
  if (isSse && timeoutMs > 0) {
    deadlineTimer = setTimeout(() => {
      if (res.destroyed || res.writableEnded) return;
      streamTimedOut = true;
      failWriteStatus('timeout');
      // 先掐上游，再给客户端发终止 chunk；顺序反了会让 llama-server 继续生成完整回复。
      try { upstream.dshAbort?.(); } catch { /* ignore */ }
      try {
        const chunk = {
          id: 'chatcmpl-local-timeout',
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          model: 'local-llm',
          choices: [{
            index: 0,
            delta: { content: '\n\n[本地模型生成超时，已中止。请把文件拆小或缩短输出后重试。]' },
            finish_reason: 'stop',
          }],
        };
        res.write('data: ' + JSON.stringify(chunk) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
      } catch { /* ignore */ }
    }, Math.max(1000, timeoutMs - 5000));
    if (typeof deadlineTimer.unref === 'function') deadlineTimer.unref();
  }

  // SSE 旁路：逐行解析 data:，同时完成“首个内容 token 打点 + usage/字符统计”。
  // 不再 clone 后 await text()，长回复不会再复制整条响应进内存。
  const tapState = { buffer: '', firstToken: false, contentChars: 0, usage: null, timings: null };
  const consumeLine = (line) => {
    if (!line.startsWith('data:')) return;
    const raw = line.slice(5).trim();
    if (!raw) return;
    if (raw === '[DONE]') {
      if (firstTokenTimer) { clearTimeout(firstTokenTimer); firstTokenTimer = null; }
      if (meta.writeMonitor) finishWriteStatus();
      return;
    }
    try {
      const data = JSON.parse(raw);
      if (data.usage) tapState.usage = data.usage;
      if (data.timings) tapState.timings = data.timings;
      const delta = data.choices?.[0]?.delta || {};
      const content = String(delta.content || '');
      const reasoning = String(delta.reasoning_content || '');
      if (content) tapState.contentChars += content.length;
      if (reasoning) tapState.contentChars += reasoning.length;
      if (meta.writeMonitor) {
        const calls = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
        for (const tc of calls) feedWriteToolCall(tc);
        if (data.choices?.[0]?.finish_reason) finishWriteStatus();
      }
      // BUG-03：模型先吐工具调用、不吐正文时也要算首 token，否则纯 tool_calls
      // 流会在 firstTokenTimer 到点时被误杀（Harness 的 read/glob/grep 循环常见）。
      if (hasFirstTokenSignal(delta) && meta.metricId && !tapState.firstToken) {
        tapState.firstToken = true;
        if (firstTokenTimer) { clearTimeout(firstTokenTimer); firstTokenTimer = null; }
        metrics.markFirstToken(meta.metricId);
      }
    } catch {
      /* SSE 心跳或非 JSON 行 */
    }
  };
  const tap = new Transform({
    transform(chunk, _enc, cb) {
      if (!meta.metricId && !meta.writeMonitor) return cb(null, chunk);
      tapState.buffer += chunk.toString('utf8');
      const lines = tapState.buffer.split(/\r?\n/);
      tapState.buffer = lines.pop() || '';
      for (const line of lines) consumeLine(line);
      cb(null, chunk);
    },
    flush(cb) {
      if ((meta.metricId || meta.writeMonitor) && tapState.buffer) consumeLine(tapState.buffer);
      cb();
    },
  });

  const firstTokenMs = Number(upstream.dshFirstTokenTimeoutMs) || 0;
  if (isSse && firstTokenMs > 0) {
    firstTokenTimer = setTimeout(() => {
      if (tapState.firstToken || res.destroyed || res.writableEnded) return;
      firstTokenTimedOut = true;
      failWriteStatus('timeout');
      try { upstream.dshAbort?.(); } catch { /* ignore */ }
      try {
        const chunk = {
          id: 'chatcmpl-local-first-token-timeout',
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          model: 'local-llm',
          choices: [{
            index: 0,
            delta: { content: '\n\n[本地模型 ' + Math.round(firstTokenMs / 1000) + ' 秒没有产出首字，已中止本轮。请重试，或缩短上下文/换更小模型。]' },
            finish_reason: 'stop',
          }],
        };
        res.write('data: ' + JSON.stringify(chunk) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
      } catch { /* ignore */ }
    }, firstTokenMs);
    if (typeof firstTokenTimer.unref === 'function') firstTokenTimer.unref();
  }

  try {
    if (upstream.body && isSse) {
      await pipeline(Readable.fromWeb(upstream.body), tap, res);
    } else {
      if (meta.metricId) metrics.markFirstToken(meta.metricId);
      if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res);
      else res.end();
    }
    if (meta.writeMonitor) finishWriteStatus();
    if (meta.metricId) {
      const recorded = usageRecord(tapState.usage, '');
      // 优先用 /metrics 的进程级差值；没有 --metrics 时退回 timings 里的 draft 字段。
      let spec = specFromTimings(tapState.timings);
      if (meta.port && meta.specBefore) {
        const after = await readSpecCounters(meta.port, meta.apiKey);
        spec = specWindow(meta.specBefore, after) || spec;
      }
      if (spec) {
        spec = { ...spec, at: new Date().toISOString(), source: 'llamacpp-metrics' };
        if (lastRequest && lastRequest.metricId === meta.metricId) lastRequest.spec = spec;
      }
      metrics.finishRequest(meta.metricId, streamTimedOut
        ? { status: 'error', errorCode: 'ENGINE_TIMEOUT' }
        : {
          status: 'ok',
          promptTokens: recorded.promptTokens,
          completionTokens: recorded.completionTokens || Math.ceil(tapState.contentChars / 2.6),
          cachedTokens: recorded.cachedTokens,
          spec,
        });
    }
  } catch (e) {
    if (firstTokenTimedOut) {
      if (meta.metricId) metrics.finishRequest(meta.metricId, { status: 'error', errorCode: 'ENGINE_TIMEOUT' });
      return;
    }
    if (streamTimedOut) {
      if (meta.metricId) metrics.finishRequest(meta.metricId, { status: 'error', errorCode: 'ENGINE_TIMEOUT' });
      return;
    }
    if (meta.writeMonitor) failWriteStatus('error');
    const classified = classifyUpstream(e);
    // 失败请求全量留档（成功请求才采样）；已采样过的不重复写。
    if (meta.payload && !lastRequest.replayId) {
      try { saveReplay(meta.payload, { force: true, status: 'error', errorCode: classified.error.code }); } catch { /* ignore */ }
    }
    if (meta.metricId) {
      metrics.finishRequest(meta.metricId, { status: 'error', errorCode: classified.error.code });
    }
    throw e;
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    if (firstTokenTimer) clearTimeout(firstTokenTimer);
    // P1：提前 return / 客户端断开 / 上游报错时也要把“正在编写”收尾，否则卡片会永久挂住。
    if (meta.writeMonitor) failWriteStatus(streamTimedOut ? 'timeout' : 'error');
    res.off?.('close', onResClose);
    cleanupUpstream(upstream);
  }
}

function responseSchema(responseFormat) {
  if (!responseFormat || typeof responseFormat !== 'object') return null;
  if (responseFormat.type === 'json_schema') {
    return responseFormat.json_schema?.schema || responseFormat.schema || responseFormat.json_schema || null;
  }
  return null;
}

function jsonFromText(content) {
  let s = String(content || '').trim();
  if (!s) throw new Error('空输出');
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) s = fenced[1].trim();
  const start = s.search(/[\[{]/);
  const end = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
  if (start < 0 || end <= start) throw new Error('没有 JSON 结构');
  return JSON.parse(s.slice(start, end + 1));
}

function validateStructured(content, schema, jsonMode) {
  if (!schema && !jsonMode) return { ok: true, value: null };
  try {
    const value = jsonFromText(content);
    if (schema) {
      const checked = validateJsonSchema(value, schema);
      if (checked.supported === false) {
        return {
          ok: false,
          supported: false,
          value,
          errors: [...(checked.errors || []), 'schema 使用了未实现的 JSON Schema 关键字，已拒绝静默通过'],
        };
      }
      return { ok: checked.ok, supported: true, value, errors: checked.errors || [] };
    }
    return { ok: true, value };
  } catch (e) {
    return { ok: false, value: null, errors: [e.message || String(e)] };
  }
}

function mergeToolDelta(calls, deltaCalls) {
  for (const tc of deltaCalls || []) {
    const idx = Number.isInteger(tc.index) ? tc.index : 0;
    const cur = calls.get(idx) || { id: tc.id || newToolCallId(idx), type: 'function', function: { name: '', arguments: '' } };
    if (tc.id) cur.id = tc.id;
    if (tc.type) cur.type = tc.type;
    if (tc.function?.name) cur.function.name = String(tc.function.name);
    if (tc.function?.arguments) cur.function.arguments += String(tc.function.arguments);
    calls.set(idx, cur);
  }
}

function parseCompletionRaw(raw, contentType) {
  const text = String(raw || '');
  const isSse = String(contentType || '').includes('text/event-stream');
  const out = {
    id: '', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: '',
    content: '', reasoning: '', toolCalls: [], usage: null, finish: '',
  };
  if (!isSse) {
    const j = JSON.parse(text);
    const choice = j.choices?.[0] || {};
    const msg = choice.message || {};
    out.id = j.id || out.id;
    out.created = j.created || out.created;
    out.model = j.model || '';
    out.content = typeof msg.content === 'string' ? msg.content : '';
    out.reasoning = typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '';
    out.toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    out.usage = j.usage || null;
    out.finish = choice.finish_reason || '';
    return out;
  }
  const calls = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^data:\s*(.*)$/);
    if (!m) continue;
    const data = m[1].trim();
    if (!data || data === '[DONE]') continue;
    let j;
    try { j = JSON.parse(data); } catch { continue; }
    if (j.id) out.id = j.id;
    if (j.created) out.created = j.created;
    if (j.model) out.model = j.model;
    if (j.usage) out.usage = j.usage;
    const choice = j.choices?.[0] || {};
    if (choice.finish_reason) out.finish = choice.finish_reason;
    const delta = choice.delta || {};
    if (typeof delta.content === 'string') out.content += delta.content;
    if (typeof delta.reasoning_content === 'string') out.reasoning += delta.reasoning_content;
    if (Array.isArray(delta.tool_calls)) mergeToolDelta(calls, delta.tool_calls);
  }
  out.toolCalls = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
  return out;
}

function streamChunk(spec, delta, finish, usage = null) {
  return {
    id: spec.id || 'chatcmpl-local',
    object: 'chat.completion.chunk',
    created: spec.created || Math.floor(Date.now() / 1000),
    model: spec.model || 'local',
    choices: [{ index: 0, delta: delta || {}, finish_reason: finish ?? null }],
    ...(usage ? { usage } : {}),
  };
}

function sendCompletion(res, spec, stream) {
  const toolCalls = Array.isArray(spec.toolCalls) ? spec.toolCalls : [];
  const finish = toolCalls.length ? 'tool_calls' : (spec.finish || 'stop');
  const message = { role: 'assistant', content: spec.content || '' };
  if (spec.reasoning) message.reasoning_content = spec.reasoning;
  if (toolCalls.length) message.tool_calls = toolCalls;
  if (!stream) {
    return json(res, 200, {
      id: spec.id || 'chatcmpl-local',
      object: 'chat.completion',
      created: spec.created || Math.floor(Date.now() / 1000),
      model: spec.model || 'local',
      choices: [{ index: 0, message, finish_reason: finish }],
      usage: spec.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    });
  }
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const emit = (delta, fr, usage = null) => res.write('data: ' + JSON.stringify(streamChunk(spec, delta, fr, usage)) + '\n\n');
  if (spec.reasoning) emit({ role: 'assistant', reasoning_content: spec.reasoning }, null);
  if (spec.content) emit({ content: spec.content }, null);
  if (!spec.reasoning && !spec.content && !toolCalls.length) emit({ role: 'assistant', content: '' }, null);
  for (let i = 0; i < toolCalls.length; i += 1) {
    const tc = toolCalls[i];
    emit({ tool_calls: [{ index: i, id: tc.id || newToolCallId(i), type: 'function', function: { name: tc.function?.name || '', arguments: tc.function?.arguments || '{}' } }] }, null);
  }
  emit({}, finish, spec.usage);
  res.write('data: [DONE]\n\n');
  return res.end();
}

function correctionPayload(payload, errors) {
  const copy = { ...payload, messages: Array.isArray(payload.messages) ? payload.messages.map((m) => ({ ...m })) : [] };
  const text = '上一次输出未通过 JSON Schema 校验：' + (errors || ['格式不正确']).slice(0, 3).join('；') +
    '。请只输出合法 JSON，不要解释、不要 Markdown 围栏；必须补齐必填字段并按类型输出。';
  injectSystemPrompt(copy, text);
  copy.temperature = 0.1;
  return copy;
}

async function finishBufferedCompletion(cfg, st, payload, upstream, res, opts = {}) {
  try {
    return await finishBufferedCompletionInner(cfg, st, payload, upstream, res, opts);
  } finally {
    cleanupUpstream(upstream);
  }
}

async function finishBufferedCompletionInner(cfg, st, payload, upstream, res, opts = {}) {
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '');
    const classified = classifyUpstream(text || `HTTP ${upstream.status}`, { status: upstream.status });
    if (opts.metricId) metrics.finishRequest(opts.metricId, { status: 'error', errorCode: classified.error.code });
    if (!lastRequest.replayId) {
      try { saveReplay(payload, { force: true, status: 'error', errorCode: classified.error.code }); } catch { /* ignore */ }
    }
    return json(res, classified.http, { error: classified.error });
  }
  const raw = await upstream.text();
  let parsed;
  try { parsed = parseCompletionRaw(raw, upstream.headers.get('content-type') || 'application/json'); }
  catch (e) {
    const classified = classifyUpstream(e);
    if (opts.metricId) metrics.finishRequest(opts.metricId, { status: 'error', errorCode: classified.error.code });
    return json(res, classified.http, { error: classified.error });
  }
  let check = validateStructured(parsed.content, opts.schema, opts.jsonMode);
  // P1：真正未实现的 schema 关键字只透传并打标，不再把用户请求整条 502 掉。
  let schemaUnsupported = check.supported === false;
  if (!check.ok && !schemaUnsupported && opts.retry && opts.retry !== false) {
    const retryUp = await requestUpstream(cfg, st, correctionPayload(payload, check.errors));
    if (retryUp.ok) {
      try {
        const retryParsed = parseCompletionRaw(await retryUp.text(), retryUp.headers.get('content-type') || 'application/json');
        parsed = {
          ...retryParsed,
          usage: {
            prompt_tokens: Number(parsed.usage?.prompt_tokens || 0) + Number(retryParsed.usage?.prompt_tokens || 0),
            completion_tokens: Number(parsed.usage?.completion_tokens || 0) + Number(retryParsed.usage?.completion_tokens || 0),
          },
        };
        check = validateStructured(parsed.content, opts.schema, opts.jsonMode);
        schemaUnsupported = check.supported === false;
      } catch { /* 保留第一次错误 */ } finally { cleanupUpstream(retryUp); }
    } else {
      cleanupUpstream(retryUp);
    }
  }
  if (!check.ok && !schemaUnsupported) {
    const classified = localError('SCHEMA_MISMATCH', '结构化输出连续两次不符合 schema：' + (check.errors || []).slice(0, 2).join('；'));
    if (opts.metricId) metrics.finishRequest(opts.metricId, { status: 'error', errorCode: classified.error.code });
    return json(res, classified.http, { error: classified.error });
  }
  if (schemaUnsupported) {
    parsed.schemaUnsupported = true;
    try { res.setHeader('x-dsh-schema-unsupported', '1'); } catch { /* ignore */ }
  }
  if (opts.bridge) {
    let calls = parsed.toolCalls;
    let content = parsed.content;
    if (!calls.length) {
      const bridged = parseToolCalls(content);
      calls = bridged.calls;
      content = bridged.text;
    }
    parsed.toolCalls = calls;
    parsed.content = content;
  }
  if (opts.metricId) {
    metrics.markFirstToken(opts.metricId);
    metrics.finishRequest(opts.metricId, {
      status: 'ok',
      promptTokens: Number(parsed.usage?.prompt_tokens) || 0,
      completionTokens: Number(parsed.usage?.completion_tokens) || 0,
      cachedTokens: Number(parsed.usage?.prompt_tokens_details?.cached_tokens || parsed.usage?.cached_tokens) || 0,
    });
  }
  return sendCompletion(res, parsed, Boolean(opts.stream));
}

function retryPause(attempt) {
  // 退避 + 少量抖动：给正在换模型/回收显存的 llama-server 一点时间，也避免固定节奏撞在同一状态。
  const ms = 350 * attempt + Math.floor(Math.random() * 250);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function retryOnSameServer(cfg, st, payload, attempts = 2) {
  let upstream = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await retryPause(attempt);
    upstream = await requestUpstream(cfg, st, payload);
    if (![502, 503, 504].includes(upstream.status)) return upstream;
    try { await upstream.body?.cancel(); } catch { /* ignore */ }
  }
  return upstream;
}

function cleanMediaPrompt(text) {
  let t = String(text || '').trim();
  // Harness 附图片时会在用户文本前插入一段附件说明：
  // Image "x.png" (sha256:...); request preview 256x256px... Copy to a writable path ending in .jpg before editing.
  // 这段是文件元信息，不是画面描述；若送进 SD 会污染构图（文件名/路径/尺寸都变成条件）。
  t = t.replace(/Image\s+["“][^"”]*["”]\s*\(sha256:[0-9a-f]+\)[\s\S]*?Copy to a writable path ending in \.[a-z0-9]+ before editing\.\s*/gi, '');
  // 新版 Harness 会把会话上下文包成一条 user 消息（<system-reminder>...Current working directory...），
  // 它不是画面描述。截掉上下文块，只保留用户真正写在前面的提示词。
  const cut = t.search(/<system-reminder>|<current-date>|Time sampled while preparing turn|Browser time zone for this request|Elapsed since the preceding model-visible message|Current working directory:|Current DSH file policy:/i);
  if (cut >= 0) t = t.slice(0, cut).trim();
  t = t.replace(/^\s*(生成图片|生成视频|图片生成|视频生成|画一张图?|画个图)\s*[:：]\s*/i, '').trim();
  return t;
}

function colorizeImagePrompt(text) {
  let t = String(text || '').trim();
  if (!t) return t;
  // SD-Turbo 的 CLIP 对“猫”这类对象常给出灰调照片；用户没有明确要黑白/素描时，
  // 追加英文彩色描述，避免模型默认成黑白。明确要单色或线稿时不干预。
  if (/(黑白|black\s*and\s*white|grayscale|greyscale|monochrome|mono|b\s*&\s*w|单色|素描|sketch|pencil|line\s*art|线稿|水墨|ink\s*drawing|sepia)/i.test(t)) {
    return t;
  }
  if (/(彩色|color|colour|vivid|鲜艳|自然色)/i.test(t)) return t;
  return t + ', color photograph, natural colors';
}

// Harness 的 OpenAI 兼容层把用户附带的图片放在 content 里，常见形态：
// { type:'image_url', image_url:{ url:'data:image/png;base64,...' } }
// 也兼容 imageUrl / input_image / type:'image' + data 等旧/新写法。
function imagePartSource(part) {
  if (!part || typeof part !== 'object') return null;
  const type = String(part.type || '').toLowerCase();
  if (!['image', 'image_url', 'input_image'].includes(type)) return null;
  let raw = part.image_url ?? part.imageUrl ?? part.url ?? part.data;
  let mime = part.mimeType || part.mime_type || part.mediaType || part.media_type || '';
  if (part.source && typeof part.source === 'object') {
    raw = raw ?? part.source.url ?? part.source.data;
    mime = mime || part.source.mimeType || part.source.mime_type || part.source.mediaType || part.source.media_type || '';
  }
  if (raw && typeof raw === 'object') {
    mime = mime || raw.mimeType || raw.mime_type || raw.mediaType || raw.media_type || '';
    raw = raw.url ?? raw.data;
  }
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const isBase64 = Boolean(part.data || (part.source && part.source.type === 'base64'))
    && !/^data:/i.test(raw) && !/^(https?:|file:)/i.test(raw) && !path.isAbsolute(raw);
  return { raw: raw.trim(), mime: String(mime || ''), isBase64 };
}

function recentUserMessages(messages) {
  let start = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i] && messages[i].role === 'assistant') { start = i + 1; break; }
  }
  let users = messages.slice(start).filter((m) => m && m.role === 'user' && !isInjectedContext(m));
  if (!users.length) users = messages.filter((m) => m && m.role === 'user' && !isInjectedContext(m)).slice(-2);
  return users;
}

function imageExtForMime(mime, fallback = '.png') {
  const m = String(mime || '').toLowerCase();
  if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
  if (m.includes('webp')) return '.webp';
  if (m.includes('gif')) return '.gif';
  return fallback;
}

async function materializeImagePart(part, dir) {
  const source = imagePartSource(part);
  if (!source) return '';
  let buffer = null;
  let mime = source.mime;
  let ext = '';
  const raw = source.raw;
  try {
    if (/^data:/i.test(raw)) {
      const m = raw.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
      if (!m) return '';
      mime = mime || m[1] || 'image/png';
      buffer = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8');
    } else if (source.isBase64) {
      buffer = Buffer.from(raw, 'base64');
      if (!mime) mime = 'image/png';
    } else if (/^https?:\/\//i.test(raw)) {
      const res = await fetch(raw, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) return '';
      buffer = Buffer.from(await res.arrayBuffer());
      mime = mime || res.headers.get('content-type') || 'image/png';
    } else {
      let file = raw;
      if (/^file:\/\//i.test(file)) file = decodeURIComponent(file.replace(/^file:\/\//i, ''));
      if (!path.isAbsolute(file) || !fs.existsSync(file)) return '';
      buffer = fs.readFileSync(file);
      ext = path.extname(file).toLowerCase();
      if (!mime) mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
    }
  } catch {
    return '';
  }
  if (!buffer || !buffer.length || buffer.length > 30 * 1024 * 1024) return '';
  if (!ext) ext = imageExtForMime(mime);
  const out = path.join(dir, 'input-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) + ext);
  try { fs.writeFileSync(out, buffer); } catch { return ''; }
  return out;
}

async function extractMediaInputs(messages) {
  const parts = [];
  for (const msg of recentUserMessages(messages)) {
    if (!Array.isArray(msg.content)) continue;
    for (const part of msg.content) {
      if (imagePartSource(part)) parts.push(part);
    }
  }
  if (!parts.length) return { paths: [], dir: '' };
  let dir = '';
  try { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-media-input-')); } catch { return { paths: [], dir: '' }; }
  const paths = [];
  for (const part of parts.slice(0, 16)) {
    const file = await materializeImagePart(part, dir);
    if (file) paths.push(file);
  }
  if (!paths.length) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    return { paths: [], dir: '' };
  }
  return { paths, dir };
}

function cleanupMediaInputs(inputs) {
  if (!inputs || !inputs.dir) return;
  try { fs.rmSync(inputs.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

export function promptFromMessages(messages) {
  if (!Array.isArray(messages)) return '';
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || m.role !== 'user') continue;
    // runtime-context / skill-catalog / time-context 都是 Harness 注入的会话上下文，
    // 不是用户画面描述。尤其是 time-context 里的 Asia/Shanghai 会把 SD-Turbo 条件成地图。
    if (isInjectedContext(m)) continue;
    const c = m.content;
    let text = '';
    if (typeof c === 'string') text = c;
    else if (Array.isArray(c)) {
      text = c.map((p) => (p && (p.type === 'text' || p.type === 'input_text') ? p.text : '')).filter(Boolean).join('\n');
    }
    const prompt = cleanMediaPrompt(text);
    if (prompt) return prompt;
  }
  return '';
}

function mediaContent(media, result, origin) {
  const url = origin + '/media/' + encodeURIComponent(result.name);
  const secs = Math.max(1, Math.round((Number(result.elapsedMs) || 0) / 1000));
  const time = secs >= 60 ? Math.floor(secs / 60) + ' 分 ' + (secs % 60) + ' 秒' : secs + ' 秒';
  const size = result.width + '×' + result.height;
  const api = result.backend === 'api';
  const modeNote = result.inputImage ? (media.mode === 'video' ? ' · 以图生视频' : ' · 以图生图') : '';
  const refNote = result.referenceCount ? ' · ' + result.referenceCount + ' 张参考图' : '';
  const recipeNote = result.recipeTitle ? ' · 玩法「' + result.recipeTitle + '」' : '';
  if (media.mode === 'video') {
    const how = api
      ? '生成模型：' + (result.modelName || media.name || '云端视频模型') + '（云端 API）。'
      : (result.familyId
        ? '生成模型：' + (result.modelName || result.familyId) + '（本地推理）。'
        : '生成方式：本地 SD-Turbo 静帧 + ffmpeg 运镜合成。');
    return (api ? '云端视频已生成' : '本地视频已生成') + '（' + size + ' · ' + (result.seconds ? result.seconds + ' 秒' : ((result.frames || 24) + ' 帧 · ' + (result.fps || 8) + ' fps')) + ' · 用时 ' + time + modeNote + refNote + recipeNote + '）。\n\n' +
      '<video controls preload="metadata" src="' + url + '"></video>\n\n' +
      '[打开或下载视频](' + url + ')\n\n' + how;
  }
  return (api ? '云端图片已生成' : '本地图片已生成') + '（' + size + ' · 用时 ' + time + modeNote + refNote + recipeNote + '）。\n\n' +
    '![' + (api ? '云端生成图片' : '本地生成图片') + '](' + url + ')\n\n' +
    '[打开或下载图片](' + url + ')\n\n' +
    '生成模型：' + (result.modelName || media.name || (api ? '云端图片模型' : '本地图片模型')) + (api ? '（云端 API）。' : '（本地推理）。');
}

async function mediaCompletion(req, res, cfg, body, media) {
  const inputs = await extractMediaInputs(body.messages || []);
  const rawPrompt = promptFromMessages(body.messages || []);
  const api = media.backend === 'api';
  const fallbackPrompt = inputs.paths.length
    ? (media.mode === 'video' ? 'natural motion, high quality' : 'high quality, detailed, natural colors')
    : '';
  const prompt = media.mode === 'image' && !api ? colorizeImagePrompt(rawPrompt || fallbackPrompt) : (rawPrompt || fallbackPrompt);
  const stream = Boolean(body.stream);
  const id = 'chatcmpl-media-' + Date.now().toString(36);
  const created = Math.floor(Date.now() / 1000);
  const origin = 'http://' + (req.headers.host || '127.0.0.1:18081');
  const initImages = inputs.paths;
  const defaultSize = String(media.defaultSize || (media.mode === 'video' ? '1280x720' : '1024x1024'));
  const defaultW = Number(defaultSize.split('x')[0]) || 1024;
  const defaultH = Number(defaultSize.split('x')[1]) || 1024;
  const outW = api ? Math.max(64, Number(body.width) || defaultW) : Math.max(256, Math.min(768, Number(body.width) || 512));
  const outH = api ? Math.max(64, Number(body.height) || defaultH) : Math.max(256, Math.min(768, Number(body.height) || 512));
  // 2 步只适合 <=384 的小图；512 图生图仍要 4 步，否则 SD-Turbo 会把结构画成绒毛/噪点。
  const turboInitFast = !api && media.mode === 'image' && media.familyId === 'sd-turbo-5.2g' && initImages.length > 0 && Math.max(outW, outH) <= 384;
  const gen = {
    width: outW,
    height: outH,
    size: body.size || (api ? defaultSize : ''),
    seconds: Math.max(1, Math.min(30, Number(body.seconds) || Number(media.defaultSeconds) || 5)),
    // 图生图的 input 已经提供了结构；小图用 2 步能省近一半时间，仍保留猫/人物轮廓。
    // 文生图和 512 图生图仍用 4 步。用户显式传 steps 时不覆盖。
    steps: Math.max(1, Math.min(60, Number(body.steps) || (turboInitFast ? 2 : Number(media.defaultSteps) || 4))),
    strength: Math.max(0.1, Math.min(1, Number(body.strength) || 0.55)),
    initImage: initImages[0] || '',
    initImages,
  };
  const genBody = media.mode === 'video'
    ? { mode: 'video', prompt, familyId: media.familyId, backend: media.backend, size: gen.size, width: gen.width, height: gen.height, seconds: gen.seconds, frames: Math.max(8, Math.min(240, Number(body.frames) || Number(media.defaultFrames) || 24)), steps: gen.steps, fps: Math.max(4, Math.min(30, Number(body.fps) || Number(media.defaultFps) || 8)), initImages: gen.initImages, initImage: gen.initImage }
    : { mode: 'image', prompt, familyId: media.familyId, backend: media.backend, size: gen.size, width: gen.width, height: gen.height, steps: gen.steps, strength: gen.strength, initImages: gen.initImages, initImage: gen.initImage };
  if (!prompt) {
    cleanupMediaInputs(inputs);
    const text = '请先在输入框写一句画面描述，再发送。';
    if (!stream) return json(res, 200, {
      id, object: 'chat.completion', created, model: media.id,
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    });
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model: media.id, choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] }) + '\n\n');
    res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model: media.id, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
    res.write('data: [DONE]\n\n');
    return res.end();
  }
  if (stream) {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model: media.id, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }) + '\n\n');
    const keepAlive = setInterval(() => {
      try { res.write(': media-generation-running\n\n'); } catch { /* 客户端已断开 */ }
    }, 8000);
    let text = '';
    try {
      const result = await generateMedia(cfg, genBody);
      text = mediaContent(media, result, origin);
    } catch (e) {
      text = (api ? '云端' : '本地') + '生成失败：' + (e && e.message ? e.message : String(e));
    } finally {
      clearInterval(keepAlive);
      cleanupMediaInputs(inputs);
    }
    res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model: media.id, choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }) + '\n\n');
    res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model: media.id, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
    res.write('data: [DONE]\n\n');
    return res.end();
  }
  let text = '';
  const keepAlive = setInterval(() => {
    try { res.write(' '); } catch { /* 客户端已断开 */ }
  }, 8000);
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-cache',
    'access-control-allow-origin': '*',
    'transfer-encoding': 'chunked',
  });
  try { res.write(' '); } catch { /* ignore */ }
  try {
    const result = await generateMedia(cfg, genBody);
    text = mediaContent(media, result, origin);
  } catch (e) {
    text = (api ? '云端' : '本地') + '生成失败：' + (e && e.message ? e.message : String(e));
  } finally {
    clearInterval(keepAlive);
    cleanupMediaInputs(inputs);
  }
  const bodyText = JSON.stringify({
    id, object: 'chat.completion', created, model: media.id,
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  });
  res.end(bodyText);
  return;
}

async function webpageCompletion(req, res, cfg, body, st, hit, prompt, metricId = null) {
  const stream = Boolean(body.stream);
  const id = 'chatcmpl-page-' + Date.now().toString(36);
  const created = Math.floor(Date.now() / 1000);
  const origin = 'http://' + (req.headers.host || '127.0.0.1:18081');
  const modelId = st.modelName || st.modelId || 'local';
  const display = [hit?.familyName, hit?.label].filter(Boolean).join(' ') || modelId;
  let text = '';
  let completionTokens = 0;
  let promptTokens = 0;
  let pageOk = false;
  let pageErrorCode = '';
  let keepAlive = null;
  let inflightUpstream = null;
  // 网页生成是“先拿完整 JSON 再返回”，不走 pipeUpstream；客户端超时/关闭时
  // 必须自己中止上游，否则 2B 模型会在后台把 1200 token 继续跑完，slot 一直被占。
  const onPageClose = () => {
    if (!res.writableEnded) {
      try { inflightUpstream?.dshAbort?.(); } catch { /* ignore */ }
    }
  };
  res.once('close', onPageClose);

  if (stream) {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
    // 先给 UI 一个立刻可见的状态，避免 0.8B 写代码时几十秒什么都没有。
    res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model: modelId, choices: [{ index: 0, delta: { role: 'assistant', content: '正在用本地模型编写网页代码，完成后会返回网页链接…\n\n' }, finish_reason: null }] }) + '\n\n');
    keepAlive = setInterval(() => {
      try { res.write(': webpage-generation-running\n\n'); } catch { /* client closed */ }
    }, 8000);
  }

  try {
    const makePayload = (system, maxTokens) => ({
      model: modelId,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: '主题：' + prompt },
      ],
      max_tokens: maxTokens,
      temperature: 0.28,
      repeat_penalty: 1.06,
      stream: false,
      cache_prompt: false,
      reasoning_effort: 'none',
      chat_template_kwargs: { enable_thinking: false },
      stop: ['</html>'],
    });
    const callModel = async (system, maxTokens) => {
      let upstream = await requestUpstreamRecovering(cfg, st, makePayload(system, maxTokens));
      inflightUpstream = upstream;
      if (upstream.status === 400) {
        try { await upstream.body?.cancel(); } catch { /* ignore */ }
        const payload = makePayload(system, maxTokens);
        delete payload.reasoning_effort;
        delete payload.chat_template_kwargs;
        upstream = await requestUpstream(cfg, st, payload);
        inflightUpstream = upstream;
      }
      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => '');
        throw new Error('本地模型返回 ' + upstream.status + (errText ? '：' + errText.slice(0, 160) : ''));
      }
      const data = await upstream.json();
      inflightUpstream = null;
      return {
        raw: data?.choices?.[0]?.message?.content || '',
        finish: data?.choices?.[0]?.finish_reason || '',
        promptTokens: Number(data?.usage?.prompt_tokens) || 0,
        completionTokens: Number(data?.usage?.completion_tokens) || 0,
      };
    };

    // 先让模型只写 body 片段：0.8B 写整页 CSS 很容易 2500+ token、接近 90 秒，
    // 用户会以为“模型无响应”。body-only 通常 800–1200 token，外壳由插件补，
    // 页面内容仍然全部由模型编写。只有 body-only 完全不可用时才尝试整页。
    let result = await callModel(PAGE_CODE_BODY_SYSTEM, 700);
    let parsed = extractModelHtml(result.raw);
    if (parsed && isPlaceholderCode(parsed.code)) parsed = null;
    if (process.env.DSH_DEBUG_PAGE) console.log('[page-body-raw]', result.raw.slice(0, 2000));
    if (!parsed) {
      // 不能用另一套 system prompt 再要整页：Stratum 单槽在换短 prompt 时会因为
      // 上一轮 KV 仍停在更长位置而报 inconsistent sequence positions / decode 失败。
      // 这里保持同一套 body prompt，只放大输出上限，前缀完全一致才能安全复用。
      const retry = await callModel(PAGE_CODE_BODY_SYSTEM, 900);
      if (retry.raw) {
        result = {
          raw: retry.raw,
          finish: retry.finish,
          promptTokens: result.promptTokens + retry.promptTokens,
          completionTokens: result.completionTokens + retry.completionTokens,
        };
        parsed = extractModelHtml(retry.raw);
        if (parsed && isPlaceholderCode(parsed.code)) parsed = null;
        if (process.env.DSH_DEBUG_PAGE) console.log('[page-body-retry]', retry.raw.slice(0, 2000));
      }
    }
    if (!parsed && result.finish === 'length') {
      const retry = await callModel(PAGE_CODE_BODY_SYSTEM, 600);
      if (retry.raw) {
        result = {
          raw: retry.raw,
          finish: retry.finish,
          promptTokens: result.promptTokens + retry.promptTokens,
          completionTokens: result.completionTokens + retry.completionTokens,
        };
        parsed = extractModelHtml(retry.raw);
        if (parsed && isPlaceholderCode(parsed.code)) parsed = null;
        if (process.env.DSH_DEBUG_PAGE) console.log('[page-body-retry]', retry.raw.slice(0, 2000));
      }
    }
    if (!parsed) {
      throw new Error(result.finish === 'length'
        ? '模型在输出上限内没有写完可用的 HTML 代码，请换更大的本地模型或简化主题。'
        : '模型没有返回可用的 HTML 代码。');
    }
    promptTokens = result.promptTokens;
    completionTokens = result.completionTokens || approxTokens(result.raw);
    const html = modelPageDocument(parsed, prompt);
    if (html.length > 128 * 1024) throw new Error('模型生成的网页代码过大，已拒绝写入');
    const outputDir = mediaEngineStatus(cfg).outputDir;
    fs.mkdirSync(outputDir, { recursive: true });
    const name = 'page-' + Date.now().toString(36) + '.html';
    fs.writeFileSync(path.join(outputDir, name), html, 'utf8');
    const url = origin + '/page/' + encodeURIComponent(name);
    const secs = Math.max(1, Math.round((Date.now() - (created * 1000)) / 1000));
    const time = secs >= 60 ? Math.floor(secs / 60) + ' 分 ' + (secs % 60) + ' 秒' : secs + ' 秒';
    text = '本地网页已生成（模型编写 HTML 代码 · 用时 ' + time + '）。\n\n' +
      '[打开或下载网页](' + url + ')\n\n' +
      '生成模型：' + display + '（本地推理）。';
    pageOk = true;
  } catch (e) {
    text = '本地网页生成失败：' + (e && e.message ? e.message : String(e));
    pageErrorCode = classifyUpstream(e).error.code;
  } finally {
    res.off('close', onPageClose);
    if (!res.writableEnded) {
      try { inflightUpstream?.dshAbort?.(); } catch { /* ignore */ }
    }
    if (keepAlive) clearInterval(keepAlive);
    if (metricId) {
      metrics.finishRequest(metricId, {
        status: pageOk ? 'ok' : 'error',
        errorCode: pageErrorCode,
        promptTokens,
        completionTokens,
      });
    }
  }

  if (stream) {
    res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model: modelId, choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }) + '\n\n');
    res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model: modelId, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
    res.write('data: [DONE]\n\n');
    return res.end();
  }
  return json(res, 200, {
    id, object: 'chat.completion', created, model: modelId,
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
  });
}

async function codeCompletion(req, res, cfg, body, st, hit, prompt, metricId = null) {
  const stream = Boolean(body.stream);
  const id = 'chatcmpl-code-' + Date.now().toString(36);
  const created = Math.floor(Date.now() / 1000);
  const origin = 'http://' + (req.headers.host || '127.0.0.1:18081');
  const modelId = st.modelName || st.modelId || 'local';
  const display = [hit?.familyName, hit?.label].filter(Boolean).join(' ') || modelId;
  const lang = detectLanguage(prompt);
  let text = '';
  let promptTokens = 0;
  let completionTokens = 0;
  let codeOk = false;
  let errorCode = '';
  let keepAlive = null;

  if (stream) {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model: modelId, choices: [{ index: 0, delta: { role: 'assistant', content: '正在用本地模型编写代码，完成后会返回源码文件…\n\n' }, finish_reason: null }] }) + '\n\n');
    keepAlive = setInterval(() => {
      try { res.write(': code-generation-running\n\n'); } catch { /* client closed */ }
    }, 8000);
  }

  try {
    const makePayload = (maxTokens) => ({
      model: modelId,
      messages: [
        { role: 'system', content: CODE_SYSTEM + ' 目标语言：' + lang.label + '。' },
        { role: 'user', content: prompt },
      ],
      max_tokens: maxTokens,
      temperature: 0.18,
      repeat_penalty: 1.05,
      stream: false,
      cache_prompt: false,
      reasoning_effort: 'none',
      chat_template_kwargs: { enable_thinking: false },
    });
    let upstream = await requestUpstreamRecovering(cfg, st, makePayload(2400));
    if (upstream.status === 400) {
      try { await upstream.body?.cancel(); } catch { /* ignore */ }
      const p = makePayload(2400);
      delete p.reasoning_effort;
      delete p.chat_template_kwargs;
      upstream = await requestUpstream(cfg, st, p);
    }
    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => '');
      throw new Error('本地模型返回 ' + upstream.status + (errText ? '：' + errText.slice(0, 160) : ''));
    }
    const data = await upstream.json();
    promptTokens = Number(data?.usage?.prompt_tokens) || 0;
    completionTokens = Number(data?.usage?.completion_tokens) || 0;
    const finish = data?.choices?.[0]?.finish_reason || '';
    let code = extractCode(data?.choices?.[0]?.message?.content || '');
    if (!code || code.length < 8) {
      // 只从模型再要一次纯代码，不再让插件伪造代码。
      const retry = await requestUpstream(cfg, st, makePayload(1400));
      if (retry.ok) {
        const data2 = await retry.json();
        promptTokens += Number(data2?.usage?.prompt_tokens) || 0;
        completionTokens += Number(data2?.usage?.completion_tokens) || 0;
        code = extractCode(data2?.choices?.[0]?.message?.content || '');
      }
    }
    if (!code || code.length < 8) throw new Error('模型没有返回可用代码');
    const name = codeFileName(Date.now(), lang);
    const outputDir = mediaEngineStatus(cfg).outputDir;
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(path.join(outputDir, name), code + '\n', 'utf8');
    const url = origin + '/page/' + encodeURIComponent(name);
    const secs = Math.max(1, Math.round((Date.now() - (created * 1000)) / 1000));
    const time = secs >= 60 ? Math.floor(secs / 60) + ' 分 ' + (secs % 60) + ' 秒' : secs + ' 秒';
    text = '本地代码已生成（' + lang.label + ' · 用时 ' + time + '）。\n\n' +
      '```' + lang.fence + '\n' + codePreview(code, 5000, lang) + '\n```\n\n' +
      '[下载代码文件](' + url + ')\n\n' +
      '生成模型：' + display + '（本地推理）。' +
      (finish === 'length' ? '\n\n提示：模型输出达到上限，代码可能不完整；建议切换到更大的本地模型重新生成。' : '');
    codeOk = true;
  } catch (e) {
    text = '本地代码生成失败：' + (e && e.message ? e.message : String(e));
    errorCode = classifyUpstream(e).error.code;
  } finally {
    if (keepAlive) clearInterval(keepAlive);
    if (metricId) {
      metrics.finishRequest(metricId, {
        status: codeOk ? 'ok' : 'error',
        errorCode,
        promptTokens,
        completionTokens,
      });
    }
  }

  if (stream) {
    res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model: modelId, choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }) + '\n\n');
    res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model: modelId, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
    res.write('data: [DONE]\n\n');
    return res.end();
  }
  return json(res, 200, {
    id, object: 'chat.completion', created, model: modelId,
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
  });
}

function augmentContext(cfg, body) {
  const meta = { ragHits: 0, repoFiles: 0 };
  try {
    if (Array.isArray(body?.messages) && cfg.rag?.autoInject !== false && cfg.rag?.dir) {
      const lastUser = body.messages.slice().reverse().find((m) => m && m.role === 'user');
      const query = contentText(lastUser?.content).slice(0, 800);
      if (query && !query.startsWith('[RAG]')) {
        const rag = ragPrompt(query, cfg.rag.k || 4, cfg.rag.maxChars || 2400);
        if (rag.text) {
          const firstSystem = body.messages.findIndex((m) => m && m.role === 'system');
          if (firstSystem >= 0) body.messages[firstSystem] = { ...body.messages[firstSystem], content: contentText(body.messages[firstSystem].content) + '\n\n' + rag.text };
          else body.messages.unshift({ role: 'system', content: rag.text });
          meta.ragHits = rag.hits.length;
        }
      }
    }
    if (cfg.repomap?.enabled && cfg.repomap?.dir) {
      const lastUser = body.messages.slice().reverse().find((m) => m && m.role === 'user');
      const text = contentText(lastUser?.content);
      if (isCodeRequest(text || '')) {
        const repo = repoMapPrompt(cfg.repomap.dir, cfg.repomap.maxChars || 1800);
        if (repo.text) {
          body.messages.unshift({ role: 'system', content: repo.text });
          meta.repoFiles = repo.map.files;
        }
      }
    }
  } catch { /* 检索失败不影响主请求 */ }
  // P2：这些是插件内部统计字段，绝不能留在 body 里随请求发给 llama-server。
  delete body._dshRagHits;
  delete body._dshRepoMap;
  return meta;
}

async function proxyChat(req, res, cfg) {
  const body = await readBody(req);
  const contextMeta = augmentContext(cfg, body);
  const wanted = body.model || body.model_id || '';
  const media = findMediaModel(cfg, wanted);
  if (media) return mediaCompletion(req, res, cfg, body, media);
  const { hit, records } = findModel(cfg, wanted);
  if (!hit) {
    const message = records.length
      ? `本地模型「${wanted || '(空)'}」不在已下载列表里。请先在「本地模型」设置页下载或导入模型。`
      : '本地还没有下载或导入任何模型。请先在「本地模型」设置页下载或导入模型。';
    return json(res, 404, { error: localError('MODEL_NOT_FOUND', message).error });
  }
  let payload = null;
  let specBefore = null;
  let activeSt = null;
  const baseCapabilities = hit.capabilities || capabilitiesFor({}, {}, hit);
  let capabilities = baseCapabilities;
  const metricId = metrics.startRequest({
    reqId: req.reqId || '',
    model: hit.modelId,
    route: capabilities.tier || 'direct',
    stream: Boolean(body.stream),
    promptChars: JSON.stringify(body.messages || []).length,
    tools: Array.isArray(body.tools) ? body.tools.length : 0,
  });
  try {
    // BUG-07：敏感词/未成年人模式在模型启动前拦截，命中就不占内存、不跑 prefill。
    const guard = sensitiveGuard(cfg, body.messages);
    if (guard.blocked) {
      metrics.finishRequest(metricId, { status: 'error', errorCode: 'SENSITIVE_BLOCKED' });
      audit('privacy.sensitive_block', { count: guard.count, model: hit.modelId || '' });
      return json(res, 400, {
        error: { message: guard.reason, type: 'invalid_request_error', code: 'sensitive_blocked' },
      });
    }
    const st = await ensureModel(cfg, hit);
    if (!st || st.status !== 'running' || !st.port) {
      metrics.finishRequest(metricId, { status: 'error', errorCode: 'ENGINE_UNAVAILABLE' });
      return json(res, 503, { error: localError('ENGINE_UNAVAILABLE', '本地模型启动失败：' + (st?.error || '未知错误')).error });
    }
    activeSt = st;
    // W2-D4：先记下投机计数器起点，结束后再取一次；普通对话差值应为 0。
    specBefore = await readSpecCounters(st.port, cfg.apiKey || 'llm-local');
    // GGUF 声明的能力不等于当前 llama-server 的能力：以 /props 的
    // supports_tools 和真实 n_ctx 覆盖，否则 R1 会继续被原生工具支路接住。
    capabilities = effectiveCapabilities(baseCapabilities, st);
    // D2：带 tools 或超长输入时先问一次运行时真实 token；失败由 resolveTokenCount 内部回退估算。
    // 明确会触发精简的超长请求跳过预探测：原消息马上会被裁掉，白渲染一次模板没有意义，
    // 精简后的真实输入由下面的 applyPreciseTokens 复核。
    const preEstimate = estimateTokens({ messages: body.messages || [], tools: body.tools || [] });
    const preCtx = Math.max(512, Number(st.ctx) || 8192);
    const preRatio = Math.max(0.3, Math.min(0.95, Number(cfg.gateway.leanPromptRatio) || 0.65));
    const probeRatio = Math.max(0.2, Math.min(0.9, Number(cfg.gateway.tokenProbeRatio) || 0.5));
    const mustCompact = cfg.gateway.autoCompact !== false && preEstimate > Math.floor(preCtx * 0.8);
    const willCompact = mustCompact
      || (cfg.gateway.leanPrompt !== false && preEstimate > Math.floor(preCtx * preRatio));
    // 大众档常见请求（31 工具、8K 左右 prompt、64K 窗口）离上限还很远；
    // 这时每轮再发一次 input_tokens 只是白白多一轮模板渲染（实测 45–60ms）。
    const needsProbe = !willCompact && shouldProbeForContext({ ctx: preCtx, estimate: preEstimate, ratio: probeRatio, modelId: st.modelId || hit.modelId });
    const tokenProbe = !needsProbe ? null : await resolveTokenCount({
      port: st.port,
      apiKey: cfg.apiKey,
      modelId: st.modelId || hit.modelId,
      messages: Array.isArray(body.messages) ? body.messages : [],
      tools: Array.isArray(body.tools) ? body.tools : [],
      timeoutMs: cfg.gateway?.tokenProbeTimeoutMs,
    }).catch(() => null);
    const prepared = preparePayload(body, cfg, { ...st, capabilities, tokenProbe });
    // BUG-12：硬压后仍然超窗，直接返回 413，不再把必然溢出的请求发给 llama-server。
    if (prepared.stats.hardClampStillOver && cfg.gateway?.allowOverflowSend !== true) {
      metrics.finishRequest(metricId, { status: 'error', errorCode: 'CTX_OVERFLOW' });
      return json(res, 413, {
        error: localError('CTX_OVERFLOW', `输入约 ${prepared.stats.estimatedTokens || '?'} token，硬压后仍超过 ${prepared.stats.ctx || '?'} 窗口；请新建会话、降低上下文或换更大模型。`).error,
      });
    }
    // 精简/剥离工具后输入已经变了，按真正发出去的 messages 复核一次；命中 30 秒缓存时不发请求。
    await applyPreciseTokens(prepared, {
      port: st.port,
      apiKey: cfg.apiKey,
      modelId: st.modelId || hit.modelId,
      cfg,
    }).catch(() => {});
    logRequestStats(prepared.stats);
    lastCompaction = prepared.stats.compacted || null;
    // D5：预算面板的数据源。estimatedTokens 是最终发出前的值（含精确计数复核），
    // maxTokens 是本次真正给 llama-server 的输出上限；两者都直接抄，不再重算。
    lastRequest = {
      at: prepared.stats.at,
      reqId: req.reqId || '',
      metricId,
      modelId: hit.modelId,
      modelName: st.modelName || hit.modelId,
      estimatedTokens: Number(prepared.stats.estimatedTokens) || 0,
      maxTokens: Number(prepared.stats.maxTokens) || 0,
      ctx: Number(prepared.stats.ctx) || Number(st.ctx) || 0,
      tokenSource: prepared.stats.tokenSource || 'estimate',
      sections: prepared.stats.sections || null,
      toolBridgeTools: Number(prepared.stats.toolBridgeTools) || 0,
      toolBridgeTotal: Number(prepared.stats.toolBridgeTotal) || 0,
      toolBridgeDropped: Number(prepared.stats.toolBridgeDropped) || 0,
      // W2-D4：只做建议，不自动改配置；面板据此提示“可试用 ngram-mod”。
      specAdvice: ngramAdvice({
        paramsB: Number(st.paramsB) || hit,
        messages: body.messages || [],
        specType: st.specType || cfg.runtime.specType || 'auto',
        config: cfg.runtime,
      }),
    };
    payload = prepared.payload;
    if (body.stream) resetWriteStatus({
      requestId: metricId,
      model: hit.modelId,
      maxTokens: payload.max_tokens,
    });
    if (cfg.lab?.replay !== false) {
      const replayId = saveReplay(payload, {
        modelId: hit.modelId,
        estimatedTokens: prepared.stats.estimatedTokens,
        ctx: prepared.stats.ctx,
        lean: prepared.stats.lean,
        toolBridge: prepared.stats.toolBridge,
      });
      if (replayId) lastRequest.replayId = replayId;
    }
    const structuredSchema = responseSchema(body.response_format);
    const structuredJsonMode = Boolean(body.response_format) && ['json_object', 'json_schema'].includes(String(body.response_format.type || ''));
    const bridgeActive = prepared.stats.toolBridge === true;
    // 本地模型一旦按要求直接吐 HTML，很容易把 CSS 写超长后截断；网页请求统一走
    // 真正的单文件 HTML 生成通道，不再让小模型自由发挥或复述历史媒体链接。
    const pagePrompt = webpagePromptFromMessages(body.messages || []);
    if (isWebpageRequest(pagePrompt)) {
      logRequestStats({ ...prepared.stats, webpage: true, promptChars: pagePrompt.length, lean: prepared.stats.lean });
      return webpageCompletion(req, res, cfg, body, st, hit, pagePrompt, metricId);
    }
    // 通用代码生成走独立通道；网页请求先被上面截走，不会把 HTML 页面降级成源码文件。
    const codePrompt = codePromptFromMessages(body.messages || []);
    if (isCodeRequest(codePrompt)) {
      logRequestStats({ ...prepared.stats, code: true, codeLang: detectLanguage(codePrompt).id, promptChars: codePrompt.length });
      return codeCompletion(req, res, cfg, body, st, hit, codePrompt, metricId);
    }
    // 有些模型模板不接受 reasoning_effort，但支持 chat_template_kwargs.enable_thinking。
    // 先只去掉 reasoning_effort 重试，保住“思考”；仍 400 再退到完全不带思考参数。
    let upstream = await requestUpstreamRecovering(cfg, st, payload);
    if (upstream.status === 400 && 'reasoning_effort' in payload) {
      try { await upstream.body?.cancel(); } catch { /* ignore */ }
      const copy = { ...payload };
      delete copy.reasoning_effort;
      delete copy.reasoning_budget_tokens;
      upstream = await requestUpstream(cfg, st, copy);
    }
    if (upstream.status === 400 && payload.chat_template_kwargs) {
      try { await upstream.body?.cancel(); } catch { /* ignore */ }
      const copy = { ...payload };
      delete copy.reasoning_effort;
      delete copy.reasoning_budget_tokens;
      const kwargs = { ...copy.chat_template_kwargs };
      delete kwargs.enable_thinking;
      if (Object.keys(kwargs).length) copy.chat_template_kwargs = kwargs;
      else delete copy.chat_template_kwargs;
      upstream = await requestUpstream(cfg, st, copy);
    }
    // 部分 llama.cpp 版本/模板不接受 tool_choice / parallel_tool_calls；
    // 去掉这两个可选字段重试一次，工具定义本身保留，不降级成纯文本。
    if (upstream.status === 400 && ('tool_choice' in payload || 'parallel_tool_calls' in payload)) {
      try { await upstream.body?.cancel(); } catch { /* ignore */ }
      const copy = { ...payload };
      delete copy.tool_choice;
      delete copy.parallel_tool_calls;
      upstream = await requestUpstream(cfg, st, copy);
    }
    // N4 降级阶梯：400/413 且还有多轮历史时，按 60% 再硬压一次；只降历史，不动工具与 system。
    if ([400, 413].includes(upstream.status) && Array.isArray(payload.messages) && payload.messages.length > 4 && cfg.lab?.degradation !== 'off') {
      try { await upstream.body?.cancel(); } catch { /* ignore */ }
      const text = JSON.stringify(payload.messages);
      const maxChars = Math.floor(text.length * 0.6);
      const copy = { ...payload, messages: hardClampMessages(payload.messages, maxChars, '[网关按降级阶梯压缩了较早历史]') };
      upstream = await requestUpstream(cfg, st, copy);
    }
    // llama-server 在刚启动、正在换模型或显存抖动时会短暂回 502/503/504。
    // 先在同一实例上退避重试两次；仍失败才重建，避免一次抖动就付 8–10 秒的模型重载代价。
    if ([502, 503, 504].includes(upstream.status)) {
      try { await upstream.body?.cancel(); } catch { /* ignore */ }
      upstream = await retryOnSameServer(cfg, st, payload, 2);
      if ([502, 503, 504].includes(upstream.status)) {
        try {
          await stopServer();
          const st2 = await ensureModel(cfg, hit);
          if (st2 && st2.status === 'running') upstream = await requestUpstream(cfg, st2, payload);
        } catch { /* 保留原始 upstream 状态，下面照常转发错误 */ }
      }
    }
    if (bridgeActive || structuredJsonMode) {
      return finishBufferedCompletion(cfg, st, payload, upstream, res, {
        metricId,
        schema: structuredSchema,
        jsonMode: structuredJsonMode,
        bridge: bridgeActive,
        stream: Boolean(body.stream),
        retry: Boolean(cfg.gateway.structuredRetry) && (structuredJsonMode || Boolean(structuredSchema)),
      });
    }
    await pipeUpstream(upstream, res, {
      metricId,
      requestId: metricId,
      model: hit.modelId,
      maxTokens: payload && payload.max_tokens,
      writeMonitor: true,
      payload,
      port: st.port,
      apiKey: cfg.apiKey || 'llm-local',
      specBefore,
    });
  } catch (e) {
    // 停止服务/切模型后的第一个请求偶尔会碰到还在退出的旧端口：先同实例退避重试，再考虑重启。
    if (!res.headersSent && payload && /fetch failed|ECONN|socket|connect|aborted|terminated/i.test(String(e.message || ''))) {
      try {
        if (activeSt && activeSt.status === 'running' && activeSt.port) {
          const upstream2 = await retryOnSameServer(cfg, activeSt, payload, 2);
          if (upstream2 && ![502, 503, 504].includes(upstream2.status)) {
            await pipeUpstream(upstream2, res, {
              metricId,
              requestId: metricId,
              model: hit.modelId,
              maxTokens: payload && payload.max_tokens,
              writeMonitor: true,
              port: activeSt.port,
              apiKey: cfg.apiKey || 'llm-local',
              specBefore,
            });
            return;
          }
        }
        await stopServer();
        const st2 = await ensureModel(cfg, hit);
        const upstream3 = await requestUpstream(cfg, st2, payload);
        await pipeUpstream(upstream3, res, {
          metricId,
          requestId: metricId,
          model: hit.modelId,
          maxTokens: payload && payload.max_tokens,
          writeMonitor: true,
          port: st2.port,
          apiKey: cfg.apiKey || 'llm-local',
          specBefore,
        });
        return;
      } catch (retryError) {
        const classified = classifyUpstream(retryError, {
          stage: 'generation',
          haveGB: activeSt?.memory?.gb || activeSt?.tierPlan?.vramGB,
          vramGB: activeSt?.tierPlan?.vramGB,
        });
        metrics.finishRequest(metricId, { status: 'error', errorCode: classified.error.code });
        if (!res.headersSent) json(res, classified.http, { error: classified.error });
        else { try { res.destroy(); } catch { /* ignore */ } }
        return;
      }
    }
    const classified = classifyUpstream(e, {
      stage: 'generation',
      haveGB: activeSt?.memory?.gb || activeSt?.tierPlan?.vramGB,
      vramGB: activeSt?.tierPlan?.vramGB,
    });
    metrics.finishRequest(metricId, { status: 'error', errorCode: classified.error.code });
    if (!res.headersSent) json(res, classified.http, { error: classified.error });
    // 流已开始后超时/中断：必须主动断开，不能让 Harness 一直等一个永远不结束的响应。
    else { try { res.destroy(); } catch { /* ignore */ } }
  }
}

async function handle(req, res) {
  const cfg = loadConfig();
  const reqId = requestIdFrom(req);
  req.reqId = reqId;
  res.setHeader('X-Request-Id', reqId);
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': 'authorization,content-type',
      'access-control-max-age': '86400',
    });
    return res.end();
  }
  if (req.method === 'GET' && (pathname === '/' || pathname === '/health')) {
    return json(res, 200, {
      status: 'ok',
      service: 'dsh-plugin-local-llm gateway',
      models: modelRecords(cfg).length + mediaModelRecords(cfg).length,
      llama: serverStatus(),
      queue: gatewayQueueInfo(),
      metrics: metrics.metricsSnapshot(),
    });
  }
  if (req.method === 'GET' && (pathname === '/stats' || pathname === '/stats.json' || pathname === '/metrics.json')) {
    return json(res, 200, {
      ok: true,
      gateway: gatewayQueueInfo(),
      ...metrics.metricsSnapshot(),
    });
  }
  if (req.method === 'GET' && pathname === '/write-status') {
    res.setHeader('cache-control', 'no-store');
    return json(res, 200, { ok: true, ...writeStatusSnapshot() });
  }
  if (req.method === 'GET' && pathname === '/metrics') {
    const text = await prometheusText();
    res.writeHead(200, {
      'content-type': 'text/plain; version=0.0.4; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
    });
    return res.end(text);
  }
  if (req.method === 'GET' && (pathname.startsWith('/media/') || pathname.startsWith('/page/'))) {
    const prefix = pathname.startsWith('/page/') ? '/page/' : '/media/';
    const name = decodeURIComponent(pathname.slice(prefix.length));
    const file = mediaOutputPath(name);
    if (!file) return json(res, 404, { error: { message: 'media not found' } });
    try {
      const st = fs.statSync(file);
      res.writeHead(200, {
        'content-type': mediaOutputMime(file),
        'content-length': st.size,
        'cache-control': 'public, max-age=31536000, immutable',
        'access-control-allow-origin': '*',
      });
      fs.createReadStream(file).pipe(res);
    } catch {
      return json(res, 404, { error: { message: 'media not found' } });
    }
    return;
  }
  if (req.method === 'GET' && pathname === '/v1/models') {
    const records = modelRecords(cfg);
    const media = mediaModelRecords(cfg);
    const live = serverStatus();
    const capsFor = (r) => {
      const same = live.status === 'running' && (
        (live.modelId && r.modelId && live.modelId === r.modelId)
        || (live.modelPath && r.firstGguf && live.modelPath.toLowerCase() === String(r.firstGguf).toLowerCase())
      );
      return same ? effectiveCapabilities(r.capabilities, live) : r.capabilities;
    };
    return json(res, 200, {
      object: 'list',
      data: [
        ...records.map((r) => {
          const caps = capsFor(r);
          return {
            id: r.modelId,
            object: 'model',
            created: Math.floor(Date.now() / 1000),
            owned_by: 'local-llm',
            name: `${r.familyName} ${r.label}`.trim(),
            context_length: Number(caps?.contextLength) || 0,
            capabilities: caps,
          };
        }),
        ...media.map((m) => ({
          id: m.id,
          object: 'model',
          created: Math.floor(Date.now() / 1000),
          owned_by: 'local-llm',
          name: m.name,
        })),
      ],
    });
  }
  if (req.method === 'GET' && pathname.startsWith('/v1/models/')) {
    const id = decodeURIComponent(pathname.slice('/v1/models/'.length));
    const media = findMediaModel(cfg, id);
    if (media) return json(res, 200, { id: media.id, object: 'model', owned_by: 'local-llm', name: media.name });
    const { hit } = findModel(cfg, id);
    if (!hit) return json(res, 404, { error: { message: 'model not found', type: 'invalid_request_error' } });
    const live = serverStatus();
    const same = live.status === 'running' && (live.modelId === hit.modelId || (live.modelPath && hit.firstGguf && live.modelPath.toLowerCase() === String(hit.firstGguf).toLowerCase()));
    const caps = same ? effectiveCapabilities(hit.capabilities, live) : hit.capabilities;
    return json(res, 200, { id: hit.modelId, object: 'model', owned_by: 'local-llm', name: `${hit.familyName} ${hit.label}`.trim(), context_length: Number(caps?.contextLength) || 0, capabilities: caps });
  }
  if (req.method === 'POST' && (pathname === '/v1/chat/completions' || pathname === '/chat/completions')) {
    if (maintenance) await maintenance;
    const slot = await acquireQueueSlot(cfg, String(req.headers['x-dsh-session'] || req.headers['x-session-id'] || req.headers['x-conversation-id'] || '').slice(0, 80));
    if (!slot) {
      return json(res, 503, { error: localError('GATEWAY_BUSY', '本地模型排队超时，请稍后再试。').error });
    }
    const ticket = ++activeSeq;
    activeSince.set(ticket, Date.now());
    activeRequests += 1;
    try {
      return await proxyChat(req, res, cfg);
    } catch (e) {
      const classified = classifyUpstream(e);
      if (!res.headersSent) return json(res, classified.http, { error: classified.error });
      try { res.end(); } catch { /* ignore */ }
      return;
    } finally {
      activeSince.delete(ticket);
      activeRequests = Math.max(0, activeRequests - 1);
      releaseQueueSlot();
    }
  }
  if (req.method === 'POST' && pathname === '/v1/completions') {
    // 少数客户端走旧 completions 协议；直接转发给当前模型。
    const body = await readBody(req);
    const { hit } = findModel(cfg, body.model || '');
    if (!hit) return json(res, 404, { error: { message: 'model not found' } });
    const st = await ensureModel(cfg, hit);
    if (!st || st.status !== 'running') return json(res, 503, { error: { message: st?.error || 'start failed' } });
    const upstream = await fetch(`${apiBase(st.port)}/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey || 'llm-local'}` },
      body: JSON.stringify({ ...body, model: st.modelName }),
    });
    res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || 'application/json' });
    if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res);
    else res.end();
    return;
  }
  json(res, 404, { error: { message: 'not found', type: 'invalid_request_url' } });
}

function listen(port) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      handle(req, res).catch((e) => {
        try { if (!res.headersSent) json(res, 500, { error: { message: e.message } }); } catch { /* ignore */ }
      });
    });
    srv.once('error', reject);
    srv.listen(port, '127.0.0.1', () => resolve(srv));
  });
}

export async function startGateway(cfg) {
  if (gateway && gateway.listening) return gatewayStatus();
  gatewayError = null;
  const preferred = Number(cfg.gateway?.port) || 18081;
  let lastErr = null;
  for (let i = 0; i < 12; i++) {
    try {
      const srv = await listen(preferred + i);
      gateway = srv;
      patchConfig({ gateway: { actualPort: preferred + i } });
      return gatewayStatus();
    } catch (e) {
      lastErr = e;
    }
  }
  gatewayError = lastErr ? lastErr.message : 'no free port';
  return gatewayStatus();
  }

export function stopGateway() {
  if (!gateway) return gatewayStatus();
  try {
    gateway.close();
  } catch {
    /* ignore */
  }
  gateway = null;
  return gatewayStatus();
}

export async function restartGateway(cfg) {
  stopGateway();
  return startGateway(cfg);
}

export function gatewayStatus() {
  const cfg = loadConfig();
  const st = serverStatus();
  const actual = gateway && gateway.listening ? gateway.address()?.port : null;
  const port = actual || Number(cfg.gateway?.actualPort) || 0;
  const concurrent = effectiveMaxConcurrent(cfg.gateway || {}, Number(st.parallel) || 0);
  return {
    running: Boolean(gateway && gateway.listening),
    port: actual || null,
    baseURL: actual ? `http://127.0.0.1:${actual}/v1` : '',
    configuredPort: Number(cfg.gateway?.port) || 18081,
    error: gatewayError,
    requests: requestCount,
    models: actual ? modelRecords(cfg).length + mediaModelRecords(cfg).length : 0,
    maxConcurrent: concurrent.value,
    maxConcurrentSource: concurrent.source,
    maxConcurrentReason: concurrent.reason,
    serverSlots: Number(st.totalSlots || st.parallel) || null,
    queue: gatewayQueueInfo(),
    metrics: metrics.metricsSnapshot(),
    // D4：最近一次请求的 system/history/tool 三段占用，供面板画占用条。
    lastCompaction,
    // D5：最近一次请求的输入 token / 输出预算 / 实际上下文，供「上下文预算」区使用。
    lastRequest,
    // W2-D1：当前 fit 方案来自 auto / 手工 --fit / 显式 ngl-ctx，面板与 stats 共用。
    fit: st.fit || null,
    fitSource: st.fit?.source || '',
  };
}

/** 给 Harness provider 用：网关实际监听地址。 */
export function gatewayBaseURL() {
  const s = gatewayStatus();
  return s.baseURL;
}

export const __testGateway = {
  isDecodeFailureText,
  resetUpstreamSlot,
  firstTokenBudgetSec,
  hasFirstTokenSignal,
  sensitiveGuard,
  shouldBypassCache,
  markCacheDegrade,
  cacheDegraded,
  clearCacheDegrade: () => { cacheDegrade = { until: 0, key: '' }; },
};