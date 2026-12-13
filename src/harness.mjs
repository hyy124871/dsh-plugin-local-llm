// 自动接入 Harness：把本地网关注册成官方 llm-pi-ai 的“自定义模型 API”。
// - provider 配置写进 profile 的 cordis.patch.yml（通过 configEditor，支持热加载）
// - API Key 自动生成并写进 Harness 凭据库，用户不需要手填
// - 模型列表随下载/导入变化自动同步；默认模型只在用户点「设为默认」时切换

import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, patchConfig, ensureDir, DATA_DIR } from './settings.mjs';
import { recommendedContext, selectedContext, serverStatus } from './runtime.mjs';
import { effectiveCapabilities, outputLimitFor } from './capabilities.mjs';
import { mediaModelList } from './media-engine.mjs';

export const PROVIDER_ID = 'local-llm';
export const CREDENTIAL_REF = 'LOCAL_LLM_API_KEY';

let host = null;

export function setHost(ctx) {
  host = ctx;
}

export function hasHost() {
  return Boolean(host && host.configEditor);
}

function editor() {
  if (!host || !host.configEditor) throw new Error('Harness 配置编辑服务还没就绪');
  return host.configEditor;
}

// Harness 的 configEditor 同一时刻只能有一个 HMR 事务。模型预热、切换默认模型、
// 网关切模型和下载完成后的自动同步都可能并发写配置，所以所有写入统一排队；
// 另外 Loader 自己正在应用补丁时也会返回 "HMR transactions cannot be nested"，
// 这里再做一次短退避重试，避免把错误直接暴露到模型菜单。
let configQueue = Promise.resolve();
function withConfigLock(fn) {
  const run = configQueue.then(fn, fn);
  configQueue = run.catch(() => {});
  return run;
}

async function editWithRetry(entry, fn, attempts = 4) {
  for (let i = 0; i < attempts; i++) {
    try {
      return await editor().edit(entry, fn);
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (/HMR transactions cannot be nested/i.test(msg) && i < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 900));
        continue;
      }
      if (/no longer available|changed during reload/i.test(msg) && i < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      throw e;
    }
  }
}

function credentialService() {
  return host ? host.credentials : null;
}

function findEntry(id) {
  const entries = editor().entries();
  const hit = entries.find((e) => e.options && e.options.id === id);
  if (!hit) throw new Error(`Harness 里没有找到 ${id} 这个配置项`);
  return hit;
}

export function providerEntry() {
  try {
    return editor().entries().find((e) => e.options && e.options.id === 'llm-pi-ai') || null;
  } catch {
    return null;
  }
}

export function currentProviderConfig() {
  return providerEntry()?.options?.config || {};
}

export function currentDefaultModel() {
  try {
    return findEntry('agent-default-model').options.config || {};
  } catch {
    return {};
  }
}

function logHarnessError(scope, error) {
  try {
    const file = path.join(DATA_DIR, 'harness-error.log');
    ensureDir(DATA_DIR);
    fs.appendFileSync(file, new Date().toISOString() + ' ' + scope + ': ' + (error && error.message || error) + '\n');
  } catch {
    /* ignore */
  }
}

function localLimits(cfg) {
  const ctx = Math.max(512, Number(cfg.runtime.ctx) || 4096);
  const maxTokens = outputLimitFor(ctx);
  const headroom = Math.max(64, Math.min(1024, Math.floor(ctx / 4), ctx - maxTokens - 64));
  const retain = Math.max(32, Math.min(512, Math.floor((ctx - maxTokens) * 0.16)));
  // 大窗口给 Harness 的系统提示和工具 schema 留足空间；小窗口维持 0.7 保护历史。
  const thresholdRatio = ctx >= 16384 ? 0.9 : 0.7;
  return { ctx, maxTokens, headroom, retain, thresholdRatio };
}

/**
 * 输出上限不能一刀切 1024：
 * 256K 窗口只给 1024 completion，用户写长文会立刻被“输出 token 上限”截断。
 * 这里按模型实际窗口分档，最大 32768：
 * - ≤8K：最多 1/4，给历史和 headroom 留空间；
 * - 16–32K：约 1/3；
 * - ≥64K：最多 1/2，并封顶 32768。
 * 网关还会按“当前输入实际占用的 token”再收紧，不会真的把总量塞爆。
 */
// 输出分档公式在 capabilities.mjs 统一维护；网关 / tokens / Harness 共用。

// 顶层 compaction 兜底取所有本地模型里最小的输出预算，避免 Q8 小窗口被
// 256K 模型的 32K completion 预留挤成负预算；每个模型自己的 policy 仍然用各自上限。
function modelOutputLimit(m, fallback = 1024) {
  const explicit = Number(m && m.maxTokens) || 0;
  if (explicit > 0) return Math.max(64, Math.min(32768, explicit));
  return outputLimitFor((m && (m.contextWindow || m.ctx)) || fallback);
}

function topOutputLimit(models, fallback = 1024) {
  if (!models || !models.length) return Math.min(4096, fallback);
  return Math.min(...models.map((m) => modelOutputLimit(m, fallback)));
}

/** 媒体模型也要有逐模型压缩策略，否则切到 local-media-image 会退回 Harness 的 65536 headroom 默认值。 */
function mediaCompactionModels(cfg) {
  return mediaProviderModels(cfg).map((m) => ({
    modelId: m.id,
    contextWindow: m.contextWindow || 32768,
    maxTokens: Number(m.maxTokens) || 512,
    media: true,
  }));
}

function compactionModels(models, cfg) {
  const text = (models || []).filter((m) => m && (m.modelId || m.id)).map((m) => ({
    ...m,
    modelId: m.modelId || m.id,
  }));
  return text.concat(mediaCompactionModels(cfg));
}

function mediaProviderModels(cfg) {
  const out = [];
  try {
    const list = mediaModelList(cfg);
    for (const m of list) {
      out.push({
        id: m.id,
        name: m.name,
        contextWindow: 32768,
        maxTokens: 512,
        // 图片模型走图生图；视频按架构区分：首帧/首尾帧/参考图才给 image 能力，
        // 纯 T2V 只给 text，避免 Harness 允许附图后引擎再报“不支持”。
        input: (m.inputMode && m.inputMode !== 'none' && m.inputMode !== 'reference-video') ? ['text', 'image'] : ['text'],
      });
    }
  } catch { /* 媒体目录读不到时不影响文本模型 */ }
  return out;
}

function providerModels(models, cfg) {
  const { ctx } = localLimits(cfg);
  return models
    .filter((m) => m && m.modelId)
    .map((m) => {
      const contextWindow = Math.max(4096, Number(m.contextWindow) || ctx);
      return {
        id: m.modelId,
        name: `${m.familyName || '本地'} ${m.label || m.quantId || ''}`.trim().slice(0, 80),
        contextWindow,
        maxTokens: outputLimitFor(contextWindow),
        input: ['text'],
        reasoningEfforts: {
          off: null,
          low: 'low',
          medium: 'medium',
          high: 'high',
        },
      };
    })
    .concat(mediaProviderModels(cfg));
}

function buildProvider(models, cfg, baseURL) {
  const { ctx, maxTokens } = localLimits(cfg);
  const maxCtx = models.reduce((n, m) => Math.max(n, Number(m.contextWindow) || 0), ctx);
  return {
    displayName: '本地模型',
    api: 'openai-completions',
    baseURL,
    apiKeyEnv: CREDENTIAL_REF,
    defaultContextWindow: maxCtx,
    defaultMaxTokens: maxTokens,
    models: providerModels(models, cfg),
    headers: { 'x-dsh-local-llm': '1' },
    timeoutMs: Math.max(1800000, (Number(cfg.runtime.timeoutSec) || 600) * 1000),
    streamIdleTimeoutMs: Math.max(1800000, (Number(cfg.runtime.timeoutSec) || 600) * 1000),
    retryPolicy: { mode: 'normal', maxRetries: 1 },
  };
}

export async function ensureCredential(cfg) {
  const cs = credentialService();
  if (!cs) return false;
  try {
    if (cs.describe) {
      const d = await cs.describe(CREDENTIAL_REF);
      if (d && d.configured) return true;
    }
    await cs.set(CREDENTIAL_REF, cfg.apiKey || 'llm-local');
    return true;
  } catch (e) {
    const file = path.join(DATA_DIR, 'harness-error.log');
    try { ensureDir(DATA_DIR); fs.appendFileSync(file, new Date().toISOString() + ' credential: ' + e.message + '\n'); } catch { /* ignore */ }
    return false;
  }
}

/** 生成 profile patch 里的 compaction-basic 条目；modelPolicies 只覆盖本地路由。 */
function compactionPatchBlock(models, policy) {
  const lines = [
    '- id: compaction-basic',
    '  config:',
    '    thresholdRatio: ' + policy.thresholdRatio,
    '    headroomTokens: ' + policy.headroom,
    '    maxTokens: ' + topOutputLimit(models, policy.maxTokens),
    '    retainTokens: ' + policy.retain,
    models.length ? '    modelPolicies:' : '    modelPolicies: []',
  ];
  for (const m of models) {
    lines.push(
      '      - provider: ' + PROVIDER_ID,
      '        model: ' + m.modelId,
      '        thresholdRatio: ' + policy.thresholdRatio,
      '        headroomTokens: ' + policy.headroom,
      '        maxTokens: ' + modelOutputLimit(m, policy.ctx),
      '        retainTokens: ' + policy.retain,
      '        summarizationProvider: ' + PROVIDER_ID,
      '        summarizationModel: ' + m.modelId,
    );
  }
  return lines.join('\n') + '\n';
}

function readCompactionPatch() {
  try {
    const text = fs.readFileSync(editor().documentPath, 'utf8');
    const start = text.search(/^- id: compaction-basic\s*$/m);
    if (start < 0) return { text, start: -1, end: -1, block: '' };
    const rest = text.slice(start + 1);
    const next = rest.search(/^- id:/m);
    const end = next < 0 ? text.length : start + 1 + next;
    return { text, start, end, block: text.slice(start, end) };
  } catch {
    return { text: '', start: -1, end: -1, block: '' };
  }
}

/** 已经由 profile patch 精确写下同一组本地模型策略时，不再重复触发 configEditor。 */
function hasCompactionPatch(models, policy) {
  if (!models.length) return false;
  const { block } = readCompactionPatch();
  if (!block.includes('provider: ' + PROVIDER_ID)) return false;
  if (!block.includes('headroomTokens: ' + policy.headroom)) return false;
  if (!block.includes('maxTokens: ' + topOutputLimit(models, policy.maxTokens))) return false;
  const modelLine = (id) => new RegExp('^[ \\t]+model: ' + String(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[ \\t]*$', 'm');
  return models.every((m) => modelLine(m.modelId).test(block)
    && block.includes('maxTokens: ' + modelOutputLimit(m, policy.ctx)));
}

/** BUG-5 fixture：独立测试按行精确匹配，避免 `local-qwen3.5-2b` 误命中 `local-qwen3.5`。 */
export function compactionModelLineMatches(block, modelId) {
  return new RegExp('^[ \\t]+model: ' + String(modelId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[ \\t]*$', 'm')
    .test(String(block || ''));
}

function stripCompactionBlock(text) {
  const { start, end } = readCompactionPatch();
  if (start < 0) return String(text || '');
  return String(text || '').slice(0, start) + String(text || '').slice(end);
}

function backupCompactionFile(file) {
  const stamp = Date.now();
  try { fs.copyFileSync(file, `${file}.bak-local-llm-${stamp}`); } catch { /* ignore */ }
  try {
    const dir = path.dirname(file);
    const base = path.basename(file) + '.bak-local-llm-';
    const olds = fs.readdirSync(dir)
      .filter((n) => n.startsWith(base))
      .map((n) => path.join(dir, n))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    for (const old of olds.slice(5)) { try { fs.rmSync(old, { force: true }); } catch { /* ignore */ } }
  } catch { /* ignore */ }
}

/** 兜底：configEditor 无法编辑 base insert 里的 compaction-basic 时，直接写 profile patch。 */
async function writeCompactionPatch(models, policy) {
  const { text, start, end } = readCompactionPatch();
  const block = compactionPatchBlock(models, policy);
  const next = start < 0 ? text.replace(/\s*$/, '\n') + block : text.slice(0, start) + block + text.slice(end).replace(/^\s*\n/, '\n');
  // 写前校验：除 compaction-basic 块外，原文件字节必须保持不变；写后重新解析再比一次。
  if (start >= 0 && stripCompactionBlock(next) !== stripCompactionBlock(text)) {
    throw new Error('拒绝写入：compaction-basic 块边界之外的内容发生了变化');
  }
  const file = editor().documentPath;
  backupCompactionFile(file);
  const tmp = file + '.tmp-local-llm';
  fs.writeFileSync(tmp, next, { encoding: 'utf8', mode: 0o600 });
  try {
    const fd = fs.openSync(tmp, 'r+');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } catch { /* Windows 上部分文件系统不支持 fsync，继续 rename */ }
  fs.renameSync(tmp, file);
  const reparsed = fs.readFileSync(file, 'utf8');
  if (stripCompactionBlock(reparsed) !== stripCompactionBlock(next)) {
    // 写坏时从最近的带时间戳备份恢复，避免用户回滚到上一次坏版本。
    try {
      const dir = path.dirname(file);
      const base = path.basename(file) + '.bak-local-llm-';
      const newest = fs.readdirSync(dir).filter((n) => n.startsWith(base))
        .map((n) => path.join(dir, n))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
      if (newest) fs.copyFileSync(newest, file);
    } catch { /* ignore */ }
    throw new Error('写入后重新解析失败：profile patch 结构已变化，已尝试恢复备份');
  }
  // 写 patch 后触发一次普通 configEditor 编辑，让 Loader 读到新增的 compaction 条目并热加载。
  try {
    const entry = providerEntry() || findEntry('agent-default-model');
    if (entry) await editWithRetry(entry, (current) => current);
  } catch { /* 下一次启动会自然加载 */ }
  return true;
}

function presetWithPolicy(plugins, localPolicies) {
  const list = structuredClone(Array.isArray(plugins) ? plugins : []);
  const group = list.find((row) => row && row.id === 'compaction');
  if (!group) throw new Error('Agent 预设里没有 compaction 分组');
  if (!Array.isArray(group.config)) group.config = [];
  let basic = group.config.find((row) => row && row.id === 'compaction-basic');
  if (!basic) {
    basic = { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' };
    group.config.push(basic);
  }
  const existing = Array.isArray(basic.config?.modelPolicies) ? basic.config.modelPolicies : [];
  const first = localPolicies[0];
  const safeTopMax = localPolicies.length
    ? Math.min(...localPolicies.map((p) => Number(p.maxTokens) || 1024))
    : 1024;
  basic.config = {
    ...(basic.config || {}),
    // 顶层兜底：即使新模型还没有逐模型策略，也不会退回 Harness 的
    // 2048 completion + 65536 headroom 默认值而把 32768 窗口卡死。
    ...(first ? {
      thresholdRatio: first.thresholdRatio,
      headroomTokens: first.headroomTokens,
      maxTokens: safeTopMax,
      retainTokens: first.retainTokens,
    } : {}),
    modelPolicies: existing.filter((p) => p && p.provider !== PROVIDER_ID).concat(localPolicies),
  };
  return list;
}

function presetHasPolicy(plugins, localPolicies) {
  if (!localPolicies.length) return true;
  const group = (plugins || []).find((row) => row && row.id === 'compaction');
  const basic = group?.config?.find((row) => row && row.id === 'compaction-basic');
  const policies = basic?.config?.modelPolicies;
  if (!Array.isArray(policies)) return false;
  return localPolicies.every((want) => policies.some((p) => p && p.provider === want.provider
    && p.model === want.model
    && p.thresholdRatio === want.thresholdRatio
    && p.headroomTokens === want.headroomTokens
    && p.maxTokens === want.maxTokens
    && p.retainTokens === want.retainTokens
    && p.summarizationProvider === want.summarizationProvider
    && p.summarizationModel === want.summarizationModel));
}

async function syncPresetCompaction(cfg, models) {
  const policy = localLimits(cfg);
  const localPolicies = (models || []).filter((m) => m && m.modelId).map((m) => ({
    provider: PROVIDER_ID,
    model: String(m.modelId),
    thresholdRatio: policy.thresholdRatio,
    headroomTokens: policy.headroom,
    maxTokens: modelOutputLimit(m, policy.ctx),
    retainTokens: policy.retain,
    summarizationProvider: PROVIDER_ID,
    summarizationModel: String(m.modelId),
  }));
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const entry = findEntry('preset-standard');
      if (presetHasPolicy(entry.options.config?.plugins, localPolicies)) {
        return { ok: true, models: localPolicies.length, headroomTokens: policy.headroom, maxTokens: policy.maxTokens, retainTokens: policy.retain, target: 'preset-standard', source: 'preset' };
      }
      await editWithRetry(entry, (current) => ({
        ...current,
        plugins: presetWithPolicy(current.plugins, localPolicies),
      }));
      return { ok: true, models: localPolicies.length, headroomTokens: policy.headroom, maxTokens: policy.maxTokens, retainTokens: policy.retain, target: 'preset-standard' };
    } catch (e) {
      if (/HMR transactions cannot be nested/i.test(String(e && e.message || e))) {
        // 启动阶段 Loader 正在应用补丁时不能再开 HMR；等这一轮结束再试。
        await new Promise((resolve) => setTimeout(resolve, 1200));
        continue;
      }
      if (attempt < 3 && /no longer available|changed during reload/i.test(String(e && e.message || e))) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      throw e;
    }
  }
  return { ok: false, skipped: true };
}

async function syncCompactionPolicy(cfg, models) {
  if (!hasHost()) return { ok: false, skipped: true };
  try {
    return await syncPresetCompaction(cfg, models);
  } catch (e) {
    if (!/没有找到 preset-standard/i.test(String(e && e.message || e))) throw e;
  }
  const { maxTokens, headroom, retain, thresholdRatio } = localLimits(cfg);
  const policy = { maxTokens: topOutputLimit(models, maxTokens), headroom, retain, thresholdRatio };
  const localPolicies = (models || []).filter((m) => m && m.modelId).map((m) => ({
    provider: PROVIDER_ID,
    model: String(m.modelId),
    thresholdRatio,
    headroomTokens: headroom,
    maxTokens: modelOutputLimit(m, cfg.runtime.ctx),
    retainTokens: retain,
    summarizationProvider: PROVIDER_ID,
    summarizationModel: String(m.modelId),
  }));
  if (hasCompactionPatch(models, policy)) {
    return { ok: true, models: localPolicies.length, headroomTokens: headroom, maxTokens, retainTokens: retain, source: 'profile' };
  }
  // 旧组合没有 Agent 预设时，才退回编辑顶层 compaction-basic。
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const entry = findEntry('compaction-basic');
      await editWithRetry(entry, (current) => {
        const existing = Array.isArray(current.modelPolicies) ? current.modelPolicies : [];
        return {
          ...current,
          modelPolicies: existing.filter((p) => p && p.provider !== PROVIDER_ID).concat(localPolicies),
        };
      });
      return { ok: true, models: localPolicies.length, headroomTokens: headroom, maxTokens, retainTokens: retain };
    } catch (e) {
      if (attempt < 3 && /no longer available|changed during reload/i.test(String(e && e.message || e))) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      if (/no longer available|changed during reload/i.test(String(e && e.message || e))) {
        await writeCompactionPatch(models, { ...policy, models: localPolicies });
        return { ok: true, models: localPolicies.length, headroomTokens: headroom, maxTokens, retainTokens: retain, source: 'profile-patch' };
      }
      throw e;
    }
  }
  return { ok: false, skipped: true };
}

async function syncProviderInner(cfg, models, opts = {}) {
  if (!hasHost()) throw new Error('Harness 配置编辑服务还没就绪，稍后会自动重试');
  const baseURL = String(opts.baseURL || '').trim();
  if (!baseURL) throw new Error('本地网关还没启动，无法写 Harness 端点');
  const mediaModels = mediaProviderModels(cfg);
  if (!models.length && !mediaModels.length) {
    // 没有本地模型时不要留下非空 models 的非法 provider，直接移除本地 provider。
    const entry = providerEntry();
    if (entry && currentProviderConfig().providers && currentProviderConfig().providers[PROVIDER_ID]) {
      await editWithRetry(entry, (current) => {
        const providers = { ...(current.providers || {}) };
        delete providers[PROVIDER_ID];
        return { ...current, providers };
      });
    }
    try {
      await syncCompactionPolicy(cfg, mediaCompactionModels(cfg));
    } catch (e) {
      logHarnessError('compaction-cleanup', e);
    }
    patchConfig({ harness: { lastFingerprint: '', lastSyncAt: new Date().toISOString(), lastError: '' } });
    return { ok: true, configured: false, models: 0, baseURL };
  }
  // 每个模型按本机显存计算“真正能全量进 GPU 的最大上下文”，
  // 不能把 2B 的 256K 声明值直接写给 Harness：2B 的 256K KV 放不进 2GB。
  // 已经运行的模型更要以 /props 的真实 n_ctx 为准；R1 14B 用户选 128K，
  // 实际 CPU 回退只起得来 8K，写 128K 会让 Harness 按 128K 塞工具。
  const live = serverStatus();
  const liveCtx = live.status === 'running' ? Number(live.ctx) || 0 : 0;
  const modelsWithCtx = await Promise.all(models.map(async (m) => {
    const running = live.status === 'running' && (
      (live.modelId && m.modelId && live.modelId === m.modelId)
      || (live.modelPath && m.firstGguf && String(live.modelPath).toLowerCase() === String(m.firstGguf).toLowerCase())
    );
    let contextWindow = running ? liveCtx : 0;
    if (!contextWindow) {
      try { contextWindow = await recommendedContext(cfg, m); } catch { /* fallback below */ }
    }
    if (!contextWindow) contextWindow = selectedContext(cfg, m)
      || Math.min(Number(m.contextLength) || Number(cfg.runtime.ctx) || 4096, Number(cfg.runtime.ctx) || 1048576);
    return {
      ...m,
      contextWindow,
      capabilities: running ? effectiveCapabilities(m.capabilities, live) : m.capabilities,
    };
  }));
  const fingerprint = JSON.stringify({
    b: baseURL,
    c: Number(cfg.runtime.ctx) || 4096,
    x: localLimits(cfg).maxTokens,
    h: localLimits(cfg).headroom,
    t: cfg.harness.reasoningEffort,
    m: modelsWithCtx.map((m) => [m.modelId, m.familyName, m.label, m.contextWindow]),
    mm: mediaModels.map((m) => [m.id, m.name, m.input]),
  });
  if (!opts.force && cfg.harness.lastFingerprint === fingerprint) {
    // provider 没变时仍然补齐压缩策略，修复升级后旧 profile 只有 provider、没有 modelPolicies 的情况。
    try {
      const synced = await syncCompactionPolicy(cfg, compactionModels(modelsWithCtx, cfg));
      if (!synced || synced.skipped) throw new Error('压缩策略同步未完成，稍后重试');
      return { ok: true, configured: true, models: modelsWithCtx.length + mediaModels.length, baseURL, unchanged: true, compaction: synced };
    } catch (e) {
      logHarnessError('compaction-sync-unchanged', e);
      throw e;
    }
  }
  // 顺序很关键：先把新模型的压缩策略落进 preset，再把模型暴露给 Harness。
  // 反过来的话，用户在策略生效前切换模型就会命中默认 65536 headroom。
  let compacted;
  try {
    compacted = await syncCompactionPolicy(cfg, compactionModels(modelsWithCtx, cfg));
  } catch (e) {
    logHarnessError('compaction-sync', e);
    throw e;
  }
  if (!compacted || compacted.skipped) throw new Error('压缩策略同步未完成，稍后重试');
  const credential = await ensureCredential(cfg);
  if (!credential) throw new Error('Harness 凭据服务不可用，无法自动写入本地模型密钥');
  const entry = findEntry('llm-pi-ai');
  const provider = buildProvider(modelsWithCtx, cfg, baseURL);
  await editWithRetry(entry, (current) => {
    const providers = { ...(current.providers || {}) };
    providers[PROVIDER_ID] = provider;
    return { ...current, providers };
  });
  patchConfig({ harness: { lastFingerprint: fingerprint, lastSyncAt: new Date().toISOString(), lastError: '' } });
  return { ok: true, configured: true, models: modelsWithCtx.length + mediaModels.length, baseURL, unchanged: false, compaction: compacted };
}

/**
 * 所有 provider/compaction 写入串行化。
 * Harness 的 configEditor 不允许嵌套 HMR；模型预热、用户切默认、下载完成如果同时写，
 * 就会出现 "HMR transactions cannot be nested"，进而留下“模型有了、策略没写”的中间态。
 */
export function syncProvider(cfg, models, opts = {}) {
  return withConfigLock(() => syncProviderInner(cfg, models, opts));
}

export function setDefaultModel(modelId, reasoningEffort = 'medium') {
  return withConfigLock(async () => {
    if (!hasHost()) throw new Error('Harness 配置编辑服务还没就绪');
    const cfg = loadConfig();
    const entry = findEntry('agent-default-model');
    const current = entry.options.config || {};
    const prev = current.provider === PROVIDER_ID ? cfg.harness.prevDefault : {
      provider: current.provider || 'deepseek-account',
      model: current.model || 'deepseek-flash',
      reasoningEffort: current.reasoningEffort || 'low',
    };
    const effort = ['off', 'low', 'medium', 'high'].includes(reasoningEffort) ? reasoningEffort : 'medium';
    await editWithRetry(entry, () => ({
      ...current,
      provider: PROVIDER_ID,
      model: String(modelId),
      reasoningEffort: effort,
    }));
    patchConfig({ harness: { prevDefault: prev, reasoningEffort: effort } });
    return { ok: true, provider: PROVIDER_ID, model: modelId, reasoningEffort: effort, previous: prev };
  });
}

export function restoreDefaultModel() {
  return withConfigLock(async () => {
    const cfg = loadConfig();
    if (!cfg.harness.prevDefault) throw new Error('没有记录过切换前的默认模型');
    const entry = findEntry('agent-default-model');
    const prev = cfg.harness.prevDefault;
    await editWithRetry(entry, () => ({ ...prev }));
    patchConfig({ harness: { prevDefault: null } });
    return { ok: true, restored: prev };
  });
}

export function compactionDebug() {
  if (!hasHost()) return { available: false };
  try {
    let service = null;
    try { service = host.get('compaction'); } catch { /* ignore */ }
    const serviceInfo = service ? {
      ctor: service.constructor?.name,
      config: service.config,
    } : null;
    const rows = editor().configuration().filter((row) => row.entry?.options?.id === 'compaction-basic');
    const presetRow = editor().configuration().find((row) => row.entry?.options?.id === 'preset-standard');
    const presetBasic = presetRow?.entry?.options?.config?.plugins?.find((row) => row.id === 'compaction')?.config?.find((row) => row.id === 'compaction-basic');
    const all = host.loader?.entries?.().filter((entry) => entry.options?.id === 'compaction-basic') || [];
    return {
      available: true,
      service: serviceInfo,
      preset: presetBasic ? { config: presetBasic.config, fiber: Boolean(presetRow.entry.fiber), fiberState: presetRow.entry.fiber?.state } : null,
      count: rows.length,
      all: all.map((entry) => ({
        fiber: Boolean(entry.fiber),
        fiberState: entry.fiber?.state,
        parent: entry.parent?.tree?.ctx?.fiber?.entry?.id,
        parentName: entry.parent?.tree?.ctx?.fiber?.entry?.options?.name,
        config: entry.options?.config,
      })),
      rows: rows.map((row) => ({
        config: row.entry.options.config,
        inherited: row.inherited,
        override: row.override,
        fiber: Boolean(row.entry.fiber),
        fiberState: row.entry.fiber?.state,
      })),
    };
  } catch (e) {
    return { available: true, error: String(e && e.message || e) };
  }
}

export function harnessStatus() {
  const cfg = loadConfig();
  const provider = currentProviderConfig()?.providers?.[PROVIDER_ID] || null;
  const def = currentDefaultModel();
  return {
    available: hasHost(),
    autoConnect: Boolean(cfg.harness.autoConnect),
    providerId: PROVIDER_ID,
    configured: Boolean(provider && Array.isArray(provider.models) && provider.models.length),
    baseURL: provider?.baseURL || '',
    modelCount: provider?.models?.length || 0,
    modelIds: (provider?.models || []).map((m) => m.id),
    defaultProvider: def.provider || '',
    defaultModel: def.model || '',
    defaultReasoningEffort: def.reasoningEffort || '',
    isLocalDefault: def.provider === PROVIDER_ID,
    prevDefault: cfg.harness.prevDefault || null,
    lastSyncAt: cfg.harness.lastSyncAt || '',
    lastError: cfg.harness.lastError || '',
    credentialRef: CREDENTIAL_REF,
  };
}

/** 模型被删除后，如果默认模型指向它，自动回到切换前的官方模型，避免新会话卡死。 */
export async function resetDefaultIfMissing(modelIds) {
  const def = currentDefaultModel();
  if (def.provider !== PROVIDER_ID) return null;
  if (modelIds.includes(def.model)) return null;
  try {
    const cfg = loadConfig();
    if (!cfg.harness.prevDefault) return null;
    return await restoreDefaultModel();
  } catch {
    return null;
  }
}

/** 给 UI 的简短诊断文本。 */
export function harnessHint(status) {
  if (!status.available) return '等待 Harness 服务注入…';
  if (!status.configured) return '下载或导入模型后会自动接入';
  if (status.isLocalDefault) return `已作为默认模型（${status.defaultReasoningEffort}）`;
  return '已接入，可在官方模型下拉中选择';
}

export const __test = { modelOutputLimit, mediaCompactionModels, compactionModels };
