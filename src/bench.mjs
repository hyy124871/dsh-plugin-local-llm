// N2/N12/N14/N15/N16：本地基准、实测卡、体检与成本换算。
// 所有数字都来自真实请求或真实文件/内存操作；没有数据时返回 unavailable，不编造。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DATA_DIR, ensureDir, loadConfig, writeJsonAtomicSync } from './settings.mjs';
import { chat, serverStatus } from './runtime.mjs';
import { detect } from './hardware.mjs';
import { metricsSnapshot } from './metrics.mjs';

const BENCH_DIR = path.join(DATA_DIR, 'bench');
const SPEC_FILE = path.join(DATA_DIR, 'spec-bench.json');
const CARD_DIR = path.join(DATA_DIR, 'cards');

export const DEFAULT_BENCH_PROMPTS = [
  '用一句话解释什么是本地大模型。',
  '写一个 Python 函数，判断字符串是否为回文。',
  '把“今天天气不错，适合出门散步”翻译成英文。',
];

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function benchHistory(limit = 20) {
  try {
    return fs.readdirSync(BENCH_DIR)
      .filter((n) => /^bench-.*\.json$/.test(n))
      .map((n) => {
        const file = path.join(BENCH_DIR, n);
        const data = readJson(file, null);
        let st = null;
        try { st = fs.statSync(file); } catch { /* ignore */ }
        return data ? { ...data, file, bytes: st?.size || 0 } : null;
      })
      .filter(Boolean)
      .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
      .slice(0, limit);
  } catch {
    return [];
  }
}

/** 同一模型、同一组 prompt 串行跑；输出真实总时长与 usage，不估算 TTFT。 */
export async function runBench(cfg = loadConfig(), opts = {}) {
  const st = serverStatus();
  if (st.status !== 'running') throw new Error('本地模型未运行：先启动模型再跑分');
  const prompts = (Array.isArray(opts.prompts) && opts.prompts.length ? opts.prompts : DEFAULT_BENCH_PROMPTS)
    .map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8);
  if (!prompts.length) throw new Error('没有可用的 benchmark prompt');
  const maxTokens = Math.max(32, Math.min(1024, Number(opts.maxTokens) || 256));
  const rows = [];
  for (const prompt of prompts) {
    const startedAt = Date.now();
    let ok = false;
    let error = '';
    let result = null;
    try {
      result = await chat(cfg, [{ role: 'user', content: prompt }], { maxTokens, timeoutMs: 300000 });
      ok = true;
    } catch (e) {
      error = String(e?.message || e);
    }
    const elapsedMs = Date.now() - startedAt;
    const completion = Number(result?.usage?.completion_tokens) || 0;
    const promptTokens = Number(result?.usage?.prompt_tokens) || 0;
    rows.push({
      prompt,
      ok,
      error,
      elapsedMs,
      promptTokens,
      completionTokens: completion,
      tokensPerSec: completion > 0 && elapsedMs > 0 ? Math.round((completion / elapsedMs) * 1000 * 10) / 10 : 0,
      chars: String(result?.text || '').length,
    });
  }
  const totalMs = rows.reduce((s, r) => s + r.elapsedMs, 0);
  const totalCompletion = rows.reduce((s, r) => s + r.completionTokens, 0);
  const summary = {
    at: new Date().toISOString(),
    modelId: st.modelId || '',
    modelName: st.modelName || '',
    backend: st.backend || st.engine || '',
    ctx: st.ctx || 0,
    prompts: rows.length,
    ok: rows.filter((r) => r.ok).length,
    failed: rows.filter((r) => !r.ok).length,
    totalMs,
    totalCompletionTokens: totalCompletion,
    avgTokensPerSec: totalCompletion > 0 && totalMs > 0 ? Math.round((totalCompletion / totalMs) * 1000 * 10) / 10 : 0,
    avgLatencyMs: rows.length ? Math.round(totalMs / rows.length) : 0,
    rows,
  };
  ensureDir(BENCH_DIR);
  const file = path.join(BENCH_DIR, `bench-${Date.now()}.json`);
  writeJsonAtomicSync(file, summary);
  return { ...summary, file };
}

export function specBenchStatus() {
  const data = readJson(SPEC_FILE, null);
  if (!data) return { available: false, label: '还没有推测解码实测结论', rows: [] };
  return { available: true, ...data };
}

export function saveSpecBench(row) {
  const old = readJson(SPEC_FILE, { rows: [] });
  const rows = Array.isArray(old.rows) ? old.rows : [];
  const key = String(row?.key || '');
  const idx = rows.findIndex((x) => x && x.key === key);
  if (idx >= 0) rows[idx] = row;
  else rows.unshift(row);
  const next = { updatedAt: new Date().toISOString(), rows: rows.slice(0, 64) };
  writeJsonAtomicSync(SPEC_FILE, next);
  return next;
}

/** 参考 TDP 只是量级估算；面板必须显示公式与假设。 */
function tdpFor(hw) {
  const cpu = String(hw?.cpu?.name || '').toLowerCase();
  if (/ultra|i9|ryzen 9/.test(cpu)) return 125;
  if (/i7|ryzen 7/.test(cpu)) return 95;
  if (/i5|ryzen 5/.test(cpu)) return 65;
  if (/celeron|atom|n100/.test(cpu)) return 15;
  return 65;
}

export function costEstimate(opts = {}) {
  const cfg = loadConfig();
  const metrics = metricsSnapshot();
  const hw = opts.hardware || {};
  const tdp = Math.max(5, Number(cfg.lab?.cpuTdpW) || tdpFor(hw));
  const gpuW = hw?.primaryGpu ? 25 : 0;
  // P1：成本只能按真实生成/预填时间算；把空闲 uptime 算进去会把电费虚高几十倍。
  const generationHours = Math.max(0, Number(metrics.totalGenerationMs) || 0) / 3600000;
  const idleHours = Math.max(0, (Number(metrics.uptimeSec) || 0) / 3600 - generationHours);
  const prefillRatio = Math.max(0, Number(cfg.lab?.prefillCostRatio) || 0.2);
  const activeHours = generationHours * (1 + prefillRatio);
  const hours = Number(opts.hours) > 0 ? Number(opts.hours) : activeHours;
  const kwh = (tdp + gpuW) / 1000 * hours;
  const price = Math.max(0, Number(cfg.lab?.electricityPrice) || 0.55);
  const localCost = kwh * price;
  // 云端只做量级对比：默认 0.002 元/1K completion token，可配置。
  const cloudPer1k = Math.max(0, Number(cfg.lab?.cloudPricePer1k) || 0.002);
  const cloudCost = metrics.completionTokens / 1000 * cloudPer1k;
  return {
    estimated: true,
    formula: '度电 = (CPU TDP + GPU 估算功耗) × 实际生成小时（含 20% 预填）/ 1000；电费 = 度电 × 电价',
    assumptions: { cpuTdpW: tdp, gpuW, electricityPrice: price, cloudPricePer1k: cloudPer1k, prefillCostRatio: prefillRatio },
    hours: Math.round(hours * 100) / 100,
    generationHours: Math.round(generationHours * 1000) / 1000,
    idleHours: Math.round(idleHours * 100) / 100,
    kwh: Math.round(kwh * 1000) / 1000,
    localCost: Math.round(localCost * 10000) / 10000,
    cloudCost: Math.round(cloudCost * 10000) / 10000,
    completionTokens: metrics.completionTokens,
    note: '云端价格是配置里的量级假设，不是实时报价；仅用于同一 token 量的对比。空闲 uptime 单列，不计入电费。',
  };
}

function memoryBandwidthMBps() {
  const size = 64 * 1024 * 1024 / 4;
  const a = new Float32Array(size);
  const b = new Float32Array(size);
  for (let i = 0; i < size; i += 1) { a[i] = i % 97; b[i] = i % 89; }
  const started = process.hrtime.bigint();
  let sum = 0;
  for (let round = 0; round < 2; round += 1) {
    for (let i = 0; i < size; i += 1) sum += a[i] * b[i];
  }
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  if (ms <= 0) return { mbps: 0, ms: 0, note: String(sum).slice(0, 8) };
  return { mbps: Math.round((size * 4 * 2 * 2 / (ms / 1000)) / (1024 * 1024)), ms: Math.round(ms) };
}

function diskReadMBps(cfg) {
  const dir = cfg.modelsDir || DATA_DIR;
  const file = path.join(dir, '.dsl-disk-bench.tmp');
  try {
    const buf = Buffer.alloc(32 * 1024 * 1024, 7);
    fs.writeFileSync(file, buf);
    const started = performance.now();
    const rfd = fs.openSync(file, 'r');
    const read = Buffer.alloc(4 * 1024 * 1024);
    let total = 0;
    for (let i = 0; i < 8; i += 1) total += fs.readSync(rfd, read, 0, read.length, i * read.length);
    fs.closeSync(rfd);
    const ms = performance.now() - started;
    return { mbps: ms > 0 ? Math.round((total / (ms / 1000)) / (1024 * 1024)) : 0, ms: Math.round(ms), bytes: total };
  } catch (e) {
    return { mbps: 0, ms: 0, error: e.message };
  } finally {
    try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
  }
}

export async function healthReport(cfg = loadConfig(), opts = {}) {
  const hw = await detect({ force: Boolean(opts.force), modelsDir: cfg.modelsDir });
  const mem = opts.skipBench ? { mbps: 0, ms: 0 } : memoryBandwidthMBps();
  const disk = opts.skipBench ? { mbps: 0, ms: 0 } : diskReadMBps(cfg);
  let plan = null;
  try {
    const { evaluate } = await import('./catalog.mjs');
    const { readCatalogCache } = await import('./settings.mjs');
    const { allFamilies } = await import('./catalog.mjs');
    plan = evaluate(hw, hw?.disk?.freeGB ?? 0, cfg.customModels, readCatalogCache().families);
  } catch { /* ignore */ }
  const recommended = plan?.recommended || null;
  return {
    at: new Date().toISOString(),
    hardware: hw,
    memoryBandwidthMBps: mem.mbps,
    memoryBenchMs: mem.ms,
    diskReadMBps: disk.mbps,
    diskBenchMs: disk.ms,
    diskBenchError: disk.error || '',
    recommended,
    conclusion: recommended
      ? `建议 ${recommended.name} · ${recommended.label}（约 ${recommended.gb}GB）；内存带宽 ${mem.mbps}MB/s，顺序读 ${disk.mbps}MB/s。`
      : '这台机器的内存/显存不足以跑目录内模型。',
  };
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** N14：纯 SVG 实测卡，数据全部来自 runBench/healthReport。 */
export function buildCardSvg(bench, hw, version = '1.0.5') {
  const model = bench?.modelName || '本地模型';
  const quant = bench?.modelName || '';
  const backend = bench?.backend || '';
  const tok = bench?.avgTokensPerSec || 0;
  const rows = [
    ['模型', model],
    ['后端', backend || '未知'],
    ['上下文', String(bench?.ctx || 0)],
    ['平均速度', tok ? tok + ' tok/s' : '无数据'],
    ['平均延迟', bench?.avgLatencyMs ? bench.avgLatencyMs + ' ms' : '无数据'],
    ['硬件', hw?.cpu?.name ? `${hw.cpu.name} · ${hw.ramGB}GB · ${hw.primaryGpu ? hw.primaryGpu.name + ' ' + hw.vramGB + 'GB' : '无独显'}` : '未知'],
    ['结论', tok >= 10 ? '可日常对话' : tok > 0 ? '可用，但偏慢' : '样本不足'],
  ];
  const lines = rows.map(([k, v], i) => `<text x="48" y="${210 + i * 46}" fill="#9fb3c8" font-size="18">${esc(k)}</text><text x="250" y="${210 + i * 46}" fill="#eaf4ff" font-size="18" font-weight="600">${esc(v)}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="620" viewBox="0 0 720 620">
<rect width="720" height="620" fill="#0d1722"/>
<rect x="0" y="0" width="720" height="6" fill="#4d6bfe"/>
<text x="48" y="70" fill="#8fb6ff" font-size="16" letter-spacing="2">DSH LOCAL LLM · 实测卡</text>
<text x="48" y="118" fill="#ffffff" font-size="34" font-weight="700">${esc(model.slice(0, 26))}</text>
<text x="48" y="152" fill="#7f97ad" font-size="16">${esc(quant.slice(0, 52))}</text>
${lines}
<text x="48" y="566" fill="#526b80" font-size="14">v${esc(version)} · commit/build 见 BUILD.json · 数据来自真实请求</text>
</svg>`;
}

export function writeCardFile(bench, hw, version = '1.0.5') {
  ensureDir(CARD_DIR);
  const svg = buildCardSvg(bench, hw, version);
  const file = path.join(CARD_DIR, `card-${Date.now()}.svg`);
  fs.writeFileSync(file, svg, 'utf8');
  return { file, svg, name: path.basename(file) };
}

