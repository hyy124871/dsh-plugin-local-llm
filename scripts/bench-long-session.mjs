#!/usr/bin/env node
// W2-D3：同一会话连发 N 轮，记录每轮 TTFT，给 --ctx-checkpoints 的长会话回归用。
//
// 只连已经启动的 llama-server / 网关，不自己拉模型：
//   node scripts/bench-long-session.mjs --base-url http://127.0.0.1:18084 --api-key test --rounds 10 --out docs/ttft-2026-12-09.json
//
// 默认第 1 轮前先发一条短请求热身，热身不计入曲线；第 2 轮作为基线，
// 断言最后一轮 TTFT <= 第 2 轮 150%。失败时退出码 1。
import fs from 'node:fs';
import path from 'node:path';

function arg(name, fallback = '') {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return fallback;
  return process.argv[i + 1] ?? fallback;
}

const baseUrl = String(arg('base-url', process.env.TTFT_BASE_URL || 'http://127.0.0.1:18083')).replace(/\/+$/, '');
const apiKey = String(arg('api-key', process.env.TTFT_API_KEY || 'llm-local'));
const model = String(arg('model', process.env.TTFT_MODEL || 'local'));
const rounds = Math.max(2, Math.min(30, Number(arg('rounds', '10')) || 10));
const outFile = String(arg('out', ''));
const timeoutMs = Math.max(30000, Number(arg('timeout-ms', '180000')) || 180000);
const label = String(arg('label', 'long-session'));

function recordText(round) {
  // 每轮约 220 个中文字符，10 轮累计会滚过 Spark 的 512 窗口；
  // 内容保持低信息密度，只用来制造真实的上下文增长。
  return `第 ${round} 轮巡检记录：主控温度 42.3 摄氏度，冷却泵转速 3180 转每分钟，`
    + `入口压力 0.72 兆帕，出口压力 0.48 兆帕，流量 18.6 升每分钟，`
    + `电机电流 12.4 安培，振动值 2.1 毫米每秒，环境湿度 61%，`
    + `本次记录编号 R${String(round).padStart(2, '0')}，状态为正常。`
    + `请只回答本轮编号数字，不要解释，不要重复记录。`;
}

function parseSseBlock(block) {
  const data = block
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .join('');
  if (!data || data === '[DONE]') return null;
  try { return JSON.parse(data); } catch { return null; }
}

async function oneTurn(messages, round) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const started = performance.now();
  let firstTokenAt = 0;
  let text = '';
  let usage = null;
  try {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        stream_options: { include_usage: true },
        temperature: 0,
        max_tokens: 8,
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    if (!res.body) throw new Error('响应没有 body，无法测流式 TTFT');
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx = buffer.indexOf('\n\n');
      while (idx >= 0) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const json = parseSseBlock(block);
        if (json) {
          if (json.usage && typeof json.usage === 'object') usage = json.usage;
          const delta = json.choices?.[0]?.delta || {};
          const piece = String(delta.content || delta.reasoning_content || '');
          if (piece && !firstTokenAt) firstTokenAt = performance.now();
          text += piece;
        }
        idx = buffer.indexOf('\n\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const json = parseSseBlock(buffer);
      if (json) {
        if (json.usage && typeof json.usage === 'object') usage = json.usage;
        const delta = json.choices?.[0]?.delta || {};
        const piece = String(delta.content || delta.reasoning_content || '');
        if (piece && !firstTokenAt) firstTokenAt = performance.now();
        text += piece;
      }
    }
    const finished = performance.now();
    if (!firstTokenAt) throw new Error(`第 ${round} 轮没有收到任何 token`);
    return {
      round,
      ttftMs: Math.round(firstTokenAt - started),
      totalMs: Math.round(finished - started),
      promptTokens: Number(usage?.prompt_tokens) || null,
      completionTokens: Number(usage?.completion_tokens) || null,
      text: text.trim().slice(0, 80),
    };
  } finally {
    clearTimeout(timer);
  }
}

const system = { role: 'system', content: '你是设备巡检助手。只按用户要求回答，不展开解释。' };
const warm = await oneTurn([system, { role: 'user', content: '热身：只回答数字 1。' }], 0);
const messages = [system];
const records = [];
for (let round = 1; round <= rounds; round += 1) {
  messages.push({ role: 'user', content: recordText(round) });
  const row = await oneTurn(messages, round);
  records.push(row);
  messages.push({ role: 'assistant', content: row.text || String(round) });
  console.log(`round ${round}: TTFT ${row.ttftMs}ms, total ${row.totalMs}ms, prompt ${row.promptTokens ?? '?'} tok`);
}

const baseline = records[1]?.ttftMs || 0;
const last = records[records.length - 1]?.ttftMs || 0;
const ratioPct = baseline > 0 ? Math.round((last / baseline) * 1000) / 10 : null;
const pass = baseline > 0 && last <= baseline * 1.5;
const summary = {
  label,
  baseUrl,
  model,
  rounds,
  warmupMs: warm.ttftMs,
  records,
  baselineRound: 2,
  baselineTtftMs: baseline,
  lastRound: rounds,
  lastTtftMs: last,
  lastOverBaselinePct: ratioPct,
  assertion: { rule: 'last <= 150% of round 2 TTFT', pass },
  measuredAt: new Date().toISOString(),
};

if (outFile) {
  const full = path.resolve(outFile);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, JSON.stringify(summary, null, 2) + '\n', 'utf8');
  console.log(`saved ${full}`);
}
console.log(`summary: round2=${baseline}ms round${rounds}=${last}ms ratio=${ratioPct}% pass=${pass}`);
if (!pass) process.exitCode = 1;
