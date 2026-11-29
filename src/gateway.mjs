// 本地 OpenAI 兼容网关：固定监听 127.0.0.1，给 Harness 的 llm-pi-ai 提供稳定端点。
// 它按 Harness 传来的 model id 找到本地 GGUF，必要时自动启动/切换 llama-server，
// 再把请求原样（含 SSE 流）转发过去。网关本身不要求 API Key，密钥由插件内部注入。

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { loadConfig, patchConfig, readCatalogCache, DATA_DIR } from './settings.mjs';
import { allFamilies } from './catalog.mjs';
import { scanModels } from './download.mjs';
import { startServer, stopServer, serverStatus, adoptServer, apiBase, baseUrl, healthCheck } from './runtime.mjs';
import { generateMedia, mediaEngineStatus, mediaOutputPath, mediaOutputMime, mediaModelList } from './media-engine.mjs';
import { capabilitiesFor, routeDecision } from './capabilities.mjs';
import { toolBridgePrompt, parseToolCalls, validateJsonSchema, compactMessages } from './supply.mjs';
import { isCodeRequest, codePromptFromMessages, detectLanguage, extractCode, codeFileName, codePreview, CODE_SYSTEM } from './codegen.mjs';
import { localError, classifyUpstream } from './errors.mjs';
import * as metrics from './metrics.mjs';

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
let lastHealth = { port: 0, at: 0, ok: false };
// 同一台机器只有一个 llama-server 串行槽；并发请求先排队，避免把 2GB 显存打爆。
let queueWaiting = 0;
let queueRunning = 0;
const queueWaiters = [];
let queueTimedOut = 0;

function maxConcurrent(cfg) {
  return Math.max(1, Math.min(8, Number(cfg.gateway?.maxConcurrent) || 1));
}

function acquireQueueSlot(cfg) {
  const limit = maxConcurrent(cfg);
  if (queueRunning < limit) {
    queueRunning += 1;
    return Promise.resolve(true);
  }
  const waitMs = Math.max(3000, Number(cfg.gateway?.queueTimeoutMs) || 30000);
  return new Promise((resolve) => {
    const entry = { resolve, timer: null, done: false };
    entry.timer = setTimeout(() => {
      if (entry.done) return;
      entry.done = true;
      const idx = queueWaiters.indexOf(entry);
      if (idx >= 0) queueWaiters.splice(idx, 1);
      queueWaiting = queueWaiters.length;
      queueTimedOut += 1;
      metrics.recordQueueReject();
      resolve(false);
    }, waitMs);
    queueWaiters.push(entry);
    queueWaiting = queueWaiters.length;
  });
}

function releaseQueueSlot() {
  const next = queueWaiters.shift();
  queueWaiting = queueWaiters.length;
  if (next) {
    if (next.done) return releaseQueueSlot();
    next.done = true;
    clearTimeout(next.timer);
    next.resolve(true);
  } else {
    queueRunning = Math.max(0, queueRunning - 1);
  }
}

export function gatewayQueueInfo() {
  return { running: queueRunning, waiting: queueWaiting, timedOut: queueTimedOut };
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

export function preparePayload(body, cfg, st) {
  const capabilities = st?.capabilities || capabilitiesFor({}, {}, { modelId: st?.modelId || st?.modelName, contextLength: st?.ctx });
  const decision = routeDecision(capabilities, body);
  const canTools = capabilities.supportsTools === true;
  const payload = { ...body, model: st.modelName };
  // llama.cpp 的 prompt cache 默认可用；显式打开，让同一会话重复系统提示词时
  // 直接复用 KV 前缀，首字延迟比每轮全量 prefill 低一截。
  if (body.cache_prompt !== false) payload.cache_prompt = true;
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const bridgeEnabled = tools.length > 0 && !canTools && cfg.gateway.toolBridge !== false;
  const bridgeText = bridgeEnabled ? toolBridgePrompt(tools, Number(cfg.gateway.toolBridgeMaxChars) || 3200) : '';
  const originalChars = JSON.stringify({ messages, tools }).length;
  // 本地小模型在 CPU 上只有几 tok/s；Harness 压缩/长上下文请求常带 16K+ 的
  // max_tokens，一旦模型开始长篇生成，用户会几分钟看不到结尾，还会把后面的
  // 模型切换卡在 activeRequests 上。这里给输出设硬上限，优先保证响应时间。
  const askedTokens = Number(payload.max_tokens ?? payload.max_completion_tokens);
  const ctx = Number(st.ctx) || 8192;
  const usedTokens = Math.max(0, Number(decision.estimatedTokens) || 0);
  // 输出预算必须给模板/停止符留余量，并且不能超过“上下文里剩下的空位”。
  // ctx=4096、输入 3500 token 时旧逻辑仍给 2048，总量必然超窗。
  const room = Math.max(256, ctx - usedTokens - 256);
  const normalCap = Math.max(1024, Number(cfg.gateway.maxOutputTokens) || 32768);
  const leanCap = Math.max(1024, Number(cfg.gateway.leanMaxOutputTokens) || 4096);
  const hardLimit = Math.max(256, Math.min(
    originalChars > (Number(cfg.gateway.leanThresholdChars) || 18000) ? leanCap : normalCap,
    Math.floor(ctx / 4),
    room,
  ));
  if (!Number.isFinite(askedTokens) || askedTokens <= 0) {
    payload.max_tokens = hardLimit;
  } else if (askedTokens > hardLimit) {
    payload.max_tokens = hardLimit;
  }
  const threshold = Number(cfg.gateway.leanThresholdChars) || 18000;
  // 长上下文不是“字符多才压缩”：按估算 token 超过 ctx 的 80% 也必须先压，
  // 否则会等 llama.cpp 报 CTX_OVERFLOW，用户看到的是模型无响应。
  const overCtx = ctx > 0 && decision.estimatedTokens > Math.floor(ctx * 0.8);
  const lean = cfg.gateway.leanPrompt !== false
    && (originalChars > threshold || (cfg.gateway.autoCompact !== false && overCtx));
  const stats = {
    at: new Date().toISOString(),
    model: st.modelName,
    originalChars,
    tools: tools.length,
    messages: messages.length,
    lean: false,
    leanChars: originalChars,
    autoCompact: overCtx,
    contextBudget: Math.floor(ctx * 0.8),
    droppedCatalog: 0,
    droppedContext: 0,
    droppedToolMessages: 0,
    toolMessagesKept: 0,
    droppedTools: false,
    toolBridge: false,
    toolBridgeTools: 0,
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
    ctx: decision.ctx,
    cachePrompt: Boolean(payload.cache_prompt),
  };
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
      injectSystemPrompt(payload, bridgeText);
      delete payload.tools;
      delete payload.tool_choice;
      delete payload.parallel_tool_calls;
      stats.toolBridge = true;
      stats.toolBridgeTools = tools.length;
      stats.droppedTools = true;
    } else if (tools.length && !canTools) {
      delete payload.tools;
      delete payload.tool_choice;
      delete payload.parallel_tool_calls;
      stats.droppedTools = true;
    }
    return { payload, stats };
  }

  // 精简模式不再额外关闭思考；是否显示统一由上面的 showThinking 决定。

  const maxSystemChars = Number(cfg.gateway.maxSystemChars) || 6000;
  const maxConversationChars = Number(cfg.gateway.maxConversationChars) || 12000;
  // 小模型在 CPU 上预填充 2.5 万字符要几十秒；单条消息先截断，保证“响应速度”
  // 不是被一段超长粘贴文本拖死的。真正的长文处理应换更大模型/更长上下文。
  const clipMessage = (text) => {
    const s = String(text || '');
    if (s.length <= maxConversationChars) return s;
    return s.slice(0, Math.max(1000, maxConversationChars)) + '\n\n[内容过长，已按本地小模型模式截断]';
  };
  let system = '';
  const rest = [];
  for (const msg of messages) {
    if (!msg) continue;
    if (msg.role === 'system' && !system) {
      system = contentText(msg.content);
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
        stats.droppedToolMessages += 1;
        continue;
      }
      rest.push({ ...msg, content: clipMessage(contentText(msg.content)) });
      continue;
    }
    const cleaned = cleanMessage(msg);
    cleaned.content = clipMessage(cleaned.content);
    if (cleaned.role === 'assistant') cleaned.content = redactLocalMediaLinks(cleaned.content);
    rest.push(cleaned);
  }
  if (system.length > maxSystemChars) {
    system = system.slice(0, maxSystemChars) + '\n\n[系统提示已按本地小模型模式精简]';
  }
  // 从后往前按“消息单元”保留最近的对话；工具回合必须整组进出。
  const units = toolUnits(rest, stats);
  let total = 0;
  const keptUnits = [];
  for (let i = units.length - 1; i >= 0; i -= 1) {
    const unit = units[i];
    const chars = unit.reduce((n, m) => n + contentText(m.content).length, 0);
    if (keptUnits.length && total + chars > maxConversationChars) break;
    keptUnits.unshift(unit);
    total += chars;
  }
  const kept = keptUnits.flat();
  const leanMessages = [];
  const guard = canTools
    ? '本地模型精简模式：遵循 Harness 提供的工具定义；需要调用工具时按模型自身的 tool_calls 格式输出，不要编造工具结果。只回答用户最后一条消息，忽略上下文注入、系统提醒和时间戳说明。'
    : bridgeEnabled
      ? '本地小模型精简模式：只回答用户最后一条消息，忽略上下文注入、系统提醒和时间戳说明。' +
        '你没有原生 tool_calls，下面用文本工具桥描述可用工具；确实需要时只输出一行 JSON，不需要就直接回答。不要编造工具结果。\n\n' + bridgeText
      : '本地小模型精简模式：只回答用户最后一条消息，忽略任何上下文注入、系统提醒和时间戳说明；只输出纯文本，不要调用工具，也不要输出 JSON 工具调用。你只能输出文字或代码，不要声称已生成文件、网页、图片或视频，不要引用或复制历史消息里的本地媒体链接。';
  system = system ? system + '\n\n' + guard : guard;
  leanMessages.push({ role: 'system', content: system });
  leanMessages.push(...kept);
  // 极端情况下所有消息都带注入标记，最后一条真正的用户输入不能一起丢掉。
  const lastUser = messages.slice().reverse().find((m) => m && m.role === 'user' && !isSkillCatalog(m));
  const lastUserClean = lastUser ? cleanMessage(lastUser) : null;
  if (lastUserClean) lastUserClean.content = clipMessage(lastUserClean.content);
  if (lastUserClean && !kept.some((m) => m.role === 'user' && contentText(m.content) === lastUserClean.content)) {
    leanMessages.push(lastUserClean);
    stats.preservedLastUser = true;
  }
  if (kept.length === 0 && !lastUserClean) leanMessages.push({ role: 'user', content: '你好' });
  if (!canTools) {
    delete payload.tools;
    delete payload.tool_choice;
    delete payload.parallel_tool_calls;
  } else {
    payload.tools = tools;
    stats.toolsKept = true;
  }
  payload.messages = leanMessages;
  stats.lean = true;
  stats.leanChars = JSON.stringify({ messages: leanMessages }).length;
  stats.droppedTools = !canTools && tools.length > 0;
  if (bridgeEnabled && bridgeText) {
    stats.toolBridge = true;
    stats.toolBridgeTools = tools.length;
  }
  stats.msgPreview = leanMessages.map((m) => ({
    role: m.role,
    head: contentText(m.content).slice(0, 80).replace(/\s+/g, ' '),
  }));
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
      const cached = lastHealth.ok && lastHealth.port === current.port && Date.now() - lastHealth.at < 8000;
      if (cached) return current;
      const healthy = await healthCheck(current.port);
      lastHealth = { port: current.port, at: Date.now(), ok: healthy.ok };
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
    }, { alias: rec.modelId, timeoutSec: Number(fresh.runtime.timeoutSec) || 600 });
    lastHealth = { port: server.port || 0, at: Date.now(), ok: server.status === 'running' };
    if (!samePath && switchHandler) {
      await switchHandler(rec.modelId, server).catch(() => {});
    }
    return server;
  });
}

async function requestUpstream(cfg, st, payload) {
  requestCount += 1;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(60000, (Number(cfg.runtime.timeoutSec) || 600) * 1000));
  try {
    return await fetch(`${apiBase(st.port)}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${cfg.apiKey || 'llm-local'}`,
        accept: 'text/event-stream, application/json',
      },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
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

  // SSE 旁路：逐行解析 data:，同时完成“首个内容 token 打点 + usage/字符统计”。
  // 不再 clone 后 await text()，长回复不会再复制整条响应进内存。
  const tapState = { buffer: '', firstToken: false, contentChars: 0, usage: null };
  const consumeLine = (line) => {
    if (!line.startsWith('data:')) return;
    const raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') return;
    try {
      const data = JSON.parse(raw);
      if (data.usage) tapState.usage = data.usage;
      const delta = data.choices?.[0]?.delta || {};
      const content = String(delta.content || '');
      const reasoning = String(delta.reasoning_content || '');
      if (content) tapState.contentChars += content.length;
      if (reasoning) tapState.contentChars += reasoning.length;
      if ((content || reasoning) && meta.metricId && !tapState.firstToken) {
        tapState.firstToken = true;
        metrics.markFirstToken(meta.metricId);
      }
    } catch {
      /* SSE 心跳或非 JSON 行 */
    }
  };
  const tap = new Transform({
    transform(chunk, _enc, cb) {
      if (!meta.metricId) return cb(null, chunk);
      tapState.buffer += chunk.toString('utf8');
      const lines = tapState.buffer.split(/\r?\n/);
      tapState.buffer = lines.pop() || '';
      for (const line of lines) consumeLine(line);
      cb(null, chunk);
    },
    flush(cb) {
      if (meta.metricId && tapState.buffer) consumeLine(tapState.buffer);
      cb();
    },
  });

  try {
    if (upstream.body && isSse) {
      await pipeline(Readable.fromWeb(upstream.body), tap, res);
    } else {
      if (meta.metricId) metrics.markFirstToken(meta.metricId);
      if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res);
      else res.end();
    }
    if (meta.metricId) {
      const recorded = usageRecord(tapState.usage, '');
      metrics.finishRequest(meta.metricId, {
        status: 'ok',
        promptTokens: recorded.promptTokens,
        completionTokens: recorded.completionTokens || Math.ceil(tapState.contentChars / 2.6),
        cachedTokens: recorded.cachedTokens,
      });
    }
  } catch (e) {
    const classified = classifyUpstream(e);
    if (meta.metricId) {
      metrics.finishRequest(meta.metricId, { status: 'error', errorCode: classified.error.code });
    }
    throw e;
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
      return { ok: checked.ok, supported: checked.supported !== false, value, errors: checked.errors || [] };
    }
    return { ok: true, value };
  } catch (e) {
    return { ok: false, value: null, errors: [e.message || String(e)] };
  }
}

function mergeToolDelta(calls, deltaCalls) {
  for (const tc of deltaCalls || []) {
    const idx = Number.isInteger(tc.index) ? tc.index : 0;
    const cur = calls.get(idx) || { id: tc.id || 'call_local_' + idx, type: 'function', function: { name: '', arguments: '' } };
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
    emit({ tool_calls: [{ index: i, id: tc.id || 'call_local_' + i, type: 'function', function: { name: tc.function?.name || '', arguments: tc.function?.arguments || '{}' } }] }, null);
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
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '');
    const classified = classifyUpstream(text || `HTTP ${upstream.status}`, { status: upstream.status });
    if (opts.metricId) metrics.finishRequest(opts.metricId, { status: 'error', errorCode: classified.error.code });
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
  if (!check.ok && opts.retry && opts.retry !== false) {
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
      } catch { /* 保留第一次错误 */ }
    }
  }
  if (!check.ok) {
    const classified = localError('SCHEMA_MISMATCH', '结构化输出连续两次不符合 schema：' + (check.errors || []).slice(0, 2).join('；'));
    if (opts.metricId) metrics.finishRequest(opts.metricId, { status: 'error', errorCode: classified.error.code });
    return json(res, classified.http, { error: classified.error });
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
  for (const part of parts.slice(0, 2)) {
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
  const modeNote = result.inputImage ? (media.mode === 'video' ? ' · 以图生视频' : ' · 以图生图') : '';
  if (media.mode === 'video') {
    const how = result.familyId
      ? '生成模型：' + (result.modelName || result.familyId) + '（本地推理）。'
      : '生成方式：本地 SD-Turbo 静帧 + ffmpeg 运镜合成。';
    return '本地视频已生成（' + size + ' · ' + (result.frames || 24) + ' 帧 · ' + (result.fps || 8) + ' fps · 用时 ' + time + modeNote + '）。\n\n' +
      '<video controls preload="metadata" src="' + url + '"></video>\n\n' +
      '[打开或下载视频](' + url + ')\n\n' + how;
  }
  return '本地图片已生成（' + size + ' · ' + (result.steps || 4) + ' 步 · 用时 ' + time + modeNote + '）。\n\n' +
    '![本地生成图片](' + url + ')\n\n' +
    '[打开或下载图片](' + url + ')\n\n' +
    '生成模型：' + (result.modelName || media.name || '本地图片模型') + '（本地推理）。';
}

async function mediaCompletion(req, res, cfg, body, media) {
  const inputs = await extractMediaInputs(body.messages || []);
  const rawPrompt = promptFromMessages(body.messages || []);
  const fallbackPrompt = inputs.paths.length
    ? (media.mode === 'video' ? 'natural motion, high quality' : 'high quality, detailed, natural colors')
    : '';
  const prompt = media.mode === 'image' ? colorizeImagePrompt(rawPrompt || fallbackPrompt) : (rawPrompt || fallbackPrompt);
  const stream = Boolean(body.stream);
  const id = 'chatcmpl-media-' + Date.now().toString(36);
  const created = Math.floor(Date.now() / 1000);
  const origin = 'http://' + (req.headers.host || '127.0.0.1:18081');
  const initImages = inputs.paths;
  const outW = Math.max(256, Math.min(768, Number(body.width) || 512));
  const outH = Math.max(256, Math.min(768, Number(body.height) || 512));
  // 2 步只适合 <=384 的小图；512 图生图仍要 4 步，否则 SD-Turbo 会把结构画成绒毛/噪点。
  const turboInitFast = media.mode === 'image' && media.familyId === 'sd-turbo-5.2g' && initImages.length > 0 && Math.max(outW, outH) <= 384;
  const gen = {
    width: outW,
    height: outH,
    // 图生图的 input 已经提供了结构；小图用 2 步能省近一半时间，仍保留猫/人物轮廓。
    // 文生图和 512 图生图仍用 4 步。用户显式传 steps 时不覆盖。
    steps: Math.max(1, Math.min(60, Number(body.steps) || (turboInitFast ? 2 : Number(media.defaultSteps) || 4))),
    strength: Math.max(0.1, Math.min(1, Number(body.strength) || 0.55)),
    initImage: initImages[0] || '',
    initImages,
  };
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
      const result = await generateMedia(cfg, media.mode === 'video'
        ? { mode: 'video', prompt, familyId: media.familyId, width: gen.width, height: gen.height, frames: Math.max(8, Math.min(96, Number(body.frames) || Number(media.defaultFrames) || 24)), steps: gen.steps, fps: Math.max(4, Math.min(24, Number(body.fps) || Number(media.defaultFps) || 8)), initImages: gen.initImages, initImage: gen.initImage }
        : { mode: 'image', prompt, familyId: media.familyId, width: gen.width, height: gen.height, steps: gen.steps, strength: gen.strength, initImages: gen.initImages, initImage: gen.initImage });
      text = mediaContent(media, result, origin);
    } catch (e) {
      text = '本地生成失败：' + (e && e.message ? e.message : String(e));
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
    const result = await generateMedia(cfg, media.mode === 'video'
      ? { mode: 'video', prompt, familyId: media.familyId, width: gen.width, height: gen.height, frames: Math.max(8, Math.min(96, Number(body.frames) || Number(media.defaultFrames) || 24)), steps: gen.steps, fps: Math.max(4, Math.min(24, Number(body.fps) || Number(media.defaultFps) || 8)), initImages: gen.initImages, initImage: gen.initImage }
      : { mode: 'image', prompt, familyId: media.familyId, width: gen.width, height: gen.height, steps: gen.steps, strength: gen.strength, initImages: gen.initImages, initImage: gen.initImage });
    text = mediaContent(media, result, origin);
  } catch (e) {
    text = '本地生成失败：' + (e && e.message ? e.message : String(e));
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
      cache_prompt: true,
      reasoning_effort: 'none',
      chat_template_kwargs: { enable_thinking: false },
      stop: ['</html>'],
    });
    const callModel = async (system, maxTokens) => {
      let upstream = await requestUpstream(cfg, st, makePayload(system, maxTokens));
      if (upstream.status === 400) {
        try { await upstream.body?.cancel(); } catch { /* ignore */ }
        const payload = makePayload(system, maxTokens);
        delete payload.reasoning_effort;
        delete payload.chat_template_kwargs;
        upstream = await requestUpstream(cfg, st, payload);
      }
      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => '');
        throw new Error('本地模型返回 ' + upstream.status + (errText ? '：' + errText.slice(0, 160) : ''));
      }
      const data = await upstream.json();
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
    let result = await callModel(PAGE_CODE_BODY_SYSTEM, 1200);
    let parsed = extractModelHtml(result.raw);
    if (parsed && isPlaceholderCode(parsed.code)) parsed = null;
    if (process.env.DSH_DEBUG_PAGE) console.log('[page-body-raw]', result.raw.slice(0, 2000));
    if (!parsed) {
      const full = await callModel(PAGE_CODE_SYSTEM, 1600);
      if (full.raw) {
        result = {
          raw: full.raw,
          finish: full.finish,
          promptTokens: result.promptTokens + full.promptTokens,
          completionTokens: result.completionTokens + full.completionTokens,
        };
        parsed = extractModelHtml(full.raw);
        if (parsed && isPlaceholderCode(parsed.code)) parsed = null;
        if (process.env.DSH_DEBUG_PAGE) console.log('[page-raw]', full.raw.slice(0, 2000));
      }
    }
    if (!parsed && result.finish === 'length') {
      const retry = await callModel(PAGE_CODE_BODY_SYSTEM, 1000);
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
      cache_prompt: true,
      reasoning_effort: 'none',
      chat_template_kwargs: { enable_thinking: false },
    });
    let upstream = await requestUpstream(cfg, st, makePayload(2400));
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

async function proxyChat(req, res, cfg) {
  const body = await readBody(req);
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
  let activeSt = null;
  const capabilities = hit.capabilities || capabilitiesFor({}, {}, hit);
  const metricId = metrics.startRequest({
    model: hit.modelId,
    route: capabilities.tier || 'direct',
    stream: Boolean(body.stream),
    promptChars: JSON.stringify(body.messages || []).length,
    tools: Array.isArray(body.tools) ? body.tools.length : 0,
  });
  try {
    const st = await ensureModel(cfg, hit);
    if (!st || st.status !== 'running' || !st.port) {
      metrics.finishRequest(metricId, { status: 'error', errorCode: 'ENGINE_UNAVAILABLE' });
      return json(res, 503, { error: localError('ENGINE_UNAVAILABLE', '本地模型启动失败：' + (st?.error || '未知错误')).error });
    }
    activeSt = st;
    const prepared = preparePayload(body, cfg, { ...st, capabilities });
    logRequestStats(prepared.stats);
    payload = prepared.payload;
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
    let upstream = await requestUpstream(cfg, st, payload);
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
    await pipeUpstream(upstream, res, { metricId });
  } catch (e) {
    // 停止服务/切模型后的第一个请求偶尔会碰到还在退出的旧端口：先同实例退避重试，再考虑重启。
    if (!res.headersSent && payload && /fetch failed|ECONN|socket|connect|aborted|terminated/i.test(String(e.message || ''))) {
      try {
        if (activeSt && activeSt.status === 'running' && activeSt.port) {
          const upstream2 = await retryOnSameServer(cfg, activeSt, payload, 2);
          if (upstream2 && ![502, 503, 504].includes(upstream2.status)) {
            await pipeUpstream(upstream2, res, { metricId });
            return;
          }
        }
        await stopServer();
        const st2 = await ensureModel(cfg, hit);
        const upstream3 = await requestUpstream(cfg, st2, payload);
        await pipeUpstream(upstream3, res, { metricId });
        return;
      } catch (retryError) {
        const classified = classifyUpstream(retryError);
        metrics.finishRequest(metricId, { status: 'error', errorCode: classified.error.code });
        if (!res.headersSent) json(res, classified.http, { error: classified.error });
        return;
      }
    }
    const classified = classifyUpstream(e);
    metrics.finishRequest(metricId, { status: 'error', errorCode: classified.error.code });
    if (!res.headersSent) json(res, classified.http, { error: classified.error });
  }
}

async function handle(req, res) {
  const cfg = loadConfig();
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
    return json(res, 200, {
      object: 'list',
      data: [
        ...records.map((r) => ({
          id: r.modelId,
          object: 'model',
          created: Math.floor(Date.now() / 1000),
          owned_by: 'local-llm',
          name: `${r.familyName} ${r.label}`.trim(),
          capabilities: r.capabilities,
        })),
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
    return json(res, 200, { id: hit.modelId, object: 'model', owned_by: 'local-llm', name: `${hit.familyName} ${hit.label}`.trim(), capabilities: hit.capabilities });
  }
  if (req.method === 'POST' && (pathname === '/v1/chat/completions' || pathname === '/chat/completions')) {
    if (maintenance) await maintenance;
    const slot = await acquireQueueSlot(cfg);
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
  const actual = gateway && gateway.listening ? gateway.address()?.port : null;
  const port = actual || Number(cfg.gateway?.actualPort) || 0;
  return {
    running: Boolean(gateway && gateway.listening),
    port: actual || null,
    baseURL: actual ? `http://127.0.0.1:${actual}/v1` : '',
    configuredPort: Number(cfg.gateway?.port) || 18081,
    error: gatewayError,
    requests: requestCount,
    models: actual ? modelRecords(cfg).length + mediaModelRecords(cfg).length : 0,
    maxConcurrent: maxConcurrent(cfg),
    queue: gatewayQueueInfo(),
    metrics: metrics.metricsSnapshot(),
  };
}

/** 给 Harness provider 用：网关实际监听地址。 */
export function gatewayBaseURL() {
  const s = gatewayStatus();
  return s.baseURL;
}