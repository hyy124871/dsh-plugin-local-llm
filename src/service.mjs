// 面板与工具的统一后端：snapshot 给界面渲染，action 处理所有按钮动作。
// 重点是"每次动作都重新读配置"，避免多个页面/工具各持有旧 cfg 导致互相覆盖。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  loadConfig, patchConfig, publicConfig, configPath, DATA_DIR, ensureDir,
  readCatalogCache, defaults, mask, configRecoveryStatus, writeJsonAtomicSync,
} from './settings.mjs';
import { allFamilies, evaluate, describe, findFamily } from './catalog.mjs';
import { detect, diskFree } from './hardware.mjs';
import { scanModels, startDownload, cancelDownload, pauseDownload, resumeDownload, setDownloadPriority, removeModel, listJobs, removeDownloadJob, clearFinishedJobs, startDownloadSchedule, SOURCES, freeGB, formatBytes, pickMainGguf, listRepoFiles, pickQuantFiles, pickMmprojFile } from './download.mjs';
import { detectRuntime, runtimeJobInfo, downloadRuntime, startServer, stopServer, restartServer, serverStatus, chat, adoptServer, recommendedContext, healthCheck, modelContextLength, readModelMeta, kvSlotsStatus, restoreKvSlotManual, clearKvSlots } from './runtime.mjs';
import { detectDiskinfer, normalizeEngine, engineLabel, DISKINFER_VERSION } from './diskinfer.mjs';
import { detectStratum, STRATUM_VERSION } from './stratum.mjs';
import { contextViewFromServer, formatContextLabel } from './context.mjs';
import { startGateway, stopGateway, restartGateway, gatewayStatus, gatewayBaseURL, setSwitchHandler, beginGatewayMaintenance, endGatewayMaintenance, waitForGatewayIdle, gatewayActiveRequests, gatewayOldestRequestMs, compactLogList } from './gateway.mjs';
import { startApiService, stopApiService, restartApiService, apiServiceStatus, apiServiceKey, newApiServiceKey, usageBoard, hashApiServiceKey, maskApiServiceKey, keyStats, apiRequestLogs, createApiServiceKey, revokeApiServiceKey, rotateApiServiceKey, ensureApiCertificate } from './api-service.mjs';
import { audit, auditList, redactObject, readOnlyBlocked, lanSafety, privilegeInfo, uacAdvice, bodyLimitBytes, privacyModePolicy, checkSpawn, toolSandboxPolicy, checkToolPath } from './security.mjs';
import { zonesFromConfig, scanZones, cleanCache, cacheCleanTargets, buildInventory, createBackupBundle, restoreBackupBundle, migrationBundle, privacyStatement, licenseInfo, commercialPrompt, minorPolicy, retentionPolicies, retentionPlan, secureErase, confirmPhrase, confirmMatches, thirdPartyNoticesMarkdown, thirdPartyNotices, hardenPermissions, telemetryPolicy, checkOutbound, networkAudit, auditCsv } from './privacy.mjs';
import { listMediaJobs, startMediaDownload, cancelMediaDownload, removeMediaJob, clearMediaJobs, scanMedia, mediaPaths } from './media.mjs';
import { mediaEngineStatus, ensureMediaRuntime, ensureFfmpeg, generateMedia, mediaModelList, mediaApiTest } from './media-engine.mjs';
import { telaStatus, ensureTela, stopTela } from './tela.mjs';
import { MEDIA_FAMILIES, MEDIA_SOURCES } from './media-catalog.mjs';
import { setHost as setHarnessHost, syncProvider, setDefaultModel, restoreDefaultModel, harnessStatus, resetDefaultIfMissing, currentDefaultModel, compactionDebug } from './harness.mjs';
import { importPath, scanImported, removeImported } from './importer.mjs';
import { discoverCatalog } from './catalog-update.mjs';
import { checkPluginUpdate, pluginUpdateStatus, applyPluginUpdate, setPluginUpdateUrl } from './self-update.mjs';
import { profilePlan } from './supply.mjs';
import { effectiveCapabilities } from './capabilities.mjs';
import { tokenState } from './tokens.mjs';
import { budgetView, formatBudgetLine } from './budget.mjs';
import { benchHistory, costEstimate, healthReport, runBench, specBenchStatus, saveSpecBench, writeCardFile } from './bench.mjs';
import { ragStatus, buildRagIndex, retrieve, clearRagIndex } from './rag.mjs';
import { buildRepoMap } from './repomap.mjs';
import { modelHealth } from './model-health.mjs';
import { audioStatus, transcribe, tts, shiftSrt } from './audio.mjs';
import { quantizeStatus, startQuantize, cancelQuantize } from './quantize.mjs';
import { listReplay, getReplay, replay as replayRequest, compareReplay } from './replay.mjs';
import { enqueueMedia, mediaQueueStatus, clearMediaQueue, cancelMedia, resumeMediaQueue } from './media-queue.mjs';
import { ggufStatus, splitGguf, mergeGguf, cancelGguf } from './gguf-tools.mjs';
import { runToolDrill } from './drill.mjs';
import { mediaGallery, setMediaFavorite, deleteMediaOutput, cancelMediaGeneration } from './media-engine.mjs';
import { buildDiagnostics } from './diagnostics.mjs';
import { scanExternal, importExternal } from './external-import.mjs';
import { driverStatus, installDriver, detectMagnitude } from './drivers.mjs';

const VERSION = '1.0.6-Beta';
const MODULE_STARTED_AT = Date.now();
const BOOT_FILE = path.join(DATA_DIR, 'boot.json');
let rootCtx = null;
let booted = false;
let bootError = null;
let syncing = false;
let lastSyncTry = 0;
let lastBootReport = null;

export function bootReport() {
  return lastBootReport;
}

function writeBootReport(report) {
  lastBootReport = report;
  try { writeJsonAtomicSync(BOOT_FILE, report); } catch { /* 诊断文件写失败不阻断启动 */ }
  return report;
}

export function setContext(ctx) {
  rootCtx = ctx;
}

export function setHostContext(child) {
  setHarnessHost(child);
}

function svc(name) {
  try {
    return rootCtx?.get ? rootCtx.get(name) : null;
  } catch {
    return null;
  }
}

function families(cfg) {
  return allFamilies(cfg.customModels, readCatalogCache().families);
}

function currentModels(cfg) {
  return scanModels(cfg, families(cfg));
}

function familyFor(cfg, id) {
  return findFamily(id, cfg.customModels, readCatalogCache().families);
}

function findRecord(cfg, body = {}) {
  const models = currentModels(cfg);
  if (body.modelId) {
    const hit = models.find((m) => m.modelId === body.modelId || m.quantId === body.modelId || m.familyId + '/' + m.quantId === body.modelId);
    if (hit) return hit;
  }
  if (body.path) {
    return {
      path: String(body.path),
      firstGguf: String(body.path),
      modelId: body.modelId || ('local-' + path.basename(String(body.path), '.gguf').replace(/[^\w.\-]+/g, '-').toLowerCase()),
      familyName: '本地文件',
      label: path.basename(String(body.path)),
      familyId: 'imported',
      quantId: 'direct',
    };
  }
  if (body.familyId && body.quantId) {
    const hit = models.find((m) => m.familyId === body.familyId && m.quantId === body.quantId);
    if (hit) return hit;
    const f = familyFor(cfg, body.familyId);
    if (f) {
      const q = f.quants.find((x) => x.id === body.quantId);
      if (q) {
        return {
          familyId: f.id,
          quantId: q.id,
          familyName: f.name,
          label: q.label,
          modelId: ('local-' + f.id + '-' + q.id).replace(/[^\w.\-]+/g, '-').toLowerCase(),
          firstGguf: path.join(cfg.modelsDir, f.id, q.id),
          path: path.join(cfg.modelsDir, f.id, q.id),
          diskStream: Boolean(f.diskStream),
          engineHint: String(f.engineHint || ''),
        };
      }
    }
  }
  return null;
}

async function maybeSync(cfg, opts = {}) {
  if (!cfg.harness.autoConnect) return harnessStatus();
  const models = currentModels(cfg);
  const base = gatewayBaseURL();
  const ids = models.map((m) => m.modelId);
  await resetDefaultIfMissing(ids).catch(() => {});
  if (!base) return { ...harnessStatus(), lastError: '本地网关未启动' };
  try {
    const r = await syncProvider(cfg, models, { baseURL: base, force: opts.force });
    return { ...harnessStatus(), lastSync: r };
  } catch (e) {
    patchConfig({ harness: { lastError: e.message } });
    return { ...harnessStatus(), lastError: e.message };
  }
}

async function bgSync() {
  const cfg = loadConfig();
  if (!cfg.harness.autoConnect) return;
  if (syncing) return;
  if (Date.now() - lastSyncTry < 1500) return;
  syncing = true;
  lastSyncTry = Date.now();
  try {
    await maybeSync(cfg);
  } finally {
    syncing = false;
  }
}

/**
 * 模型切换后清掉 Harness 侧的旧快照：provider 重写 + compaction policy 重新落盘。
 * 这样下一次请求不会还拿着旧模型的 maxTokens/headroom。
 */
async function resetHarnessForModel(modelId) {
  const cfg = loadConfig();
  patchConfig({ harness: { lastFingerprint: '', lastSyncAt: '', lastError: '' } });
  await maybeSync(loadConfig(), { force: true });
  return modelId;
}

let modelWatcherStarted = false;
let watchBusy = false;
let watchStartedAt = 0;
let watchRetryAt = 0;
let lastDefaultModel = '';
let lastWatchAttempt = 0;
let watchdogStarted = false;
let watchdogBusy = false;
let watchdogFailStreak = 0;
let lastWatchdogFail = 0;
// “先切 server、再改 Harness 默认”这段窗口里，watcher 不能拿旧默认模型去反向切 server；
// 否则会同时起两个 llama-server，随后互相回收，表现为切换卡住/502。
let switchBusy = false;
let watchGeneration = 0;
// Harness 默认模型变化后先观察 3 秒：设置页的“先切 server、再改默认”需要几秒，
// watcher 若立刻反向切旧模型，就会和显式切换抢同一台机器。
let pendingDefaultId = '';
let pendingDefaultSince = 0;
// 用户点了「停止服务」后，watcher 不能因为 Harness 默认模型还是本地模型就马上把它拉起来；
// 否则页面显示已停止、后台其实又起了一个，反复点会出现多个 llama-server 抢端口。
let manualStopAt = 0;
let manualStopModel = '';
// 进程内硬闸门：停止服务后即使配置文件/缓存短暂不同步，watcher 也不能再拉起任何 server。
let userPaused = false;

function markManualStop() {
  manualStopAt = Date.now();
  try { manualStopModel = String(currentDefaultModel()?.model || ''); } catch { manualStopModel = ''; }
}

function clearManualStop() {
  manualStopAt = 0;
  manualStopModel = '';
}

function manualStopBlocks(id) {
  // 30 分钟内且 Harness 默认模型没变化，才视为“用户就是要它停着”。
  if (!manualStopAt || Date.now() - manualStopAt > 30 * 60 * 1000) return false;
  return !manualStopModel || !id || id === manualStopModel;
}

/**
 * 监听 Harness 的 agent-default-model。用户在模型菜单里切到本地模型时，
 * 先把本地 llama-server 换到同一个模型（预热），再重置 Harness 的模型/压缩缓存。
 * 真正做到“选中即切换”，而不是等第一条请求到了才在网关里换。
 */
export function startModelWatcher() {
  if (modelWatcherStarted) return;
  modelWatcherStarted = true;
  const timer = setInterval(async () => {
    if (watchBusy) return;
    if (switchBusy) return;
    if (userPaused) return;
    if (Date.now() < watchRetryAt) return;
    const myGeneration = watchGeneration;
    const def = currentDefaultModel();
    const id = def && def.provider === 'local-llm' ? String(def.model || '') : '';
    if (!id) return;
    if (manualStopBlocks(id)) return;
    if (id !== pendingDefaultId) {
      pendingDefaultId = id;
      pendingDefaultSince = Date.now();
    }
    if (Date.now() - pendingDefaultSince < 3000) return;
    const cfg = loadConfig();
    if (cfg.runtime.pausedByUser) return;
    if (manualStopBlocks(id)) return;
    const rec = currentModels(cfg).find((m) => m.modelId === id || m.quantId === id);
    if (!rec || !rec.firstGguf) return;
    // 不能只看“默认模型 id 变没变”：重启时 boot 的 autoStart 可能先把旧模型
    // 拉起来，此时 id 已经是新模型，但 server 还是旧模型。必须再核对 server 路径。
    const st = serverStatus();
    // 服务已经在跑时，watcher 不再“预切换”。模型菜单里的选择交给网关在下一个
    // 请求到达时 ensureModel 切换；否则设置页正在蓝绿启动新 server 时，watcher
    // 会拿 Harness 的旧默认模型反向再起一个，两个进程互相回收，正好制造 502。
    if (st.status === 'running') {
      lastDefaultModel = id;
      return;
    }
    const samePath = st.status === 'running' && st.modelPath && rec.firstGguf &&
      path.resolve(st.modelPath).toLowerCase() === path.resolve(rec.firstGguf).toLowerCase();
    if (id === lastDefaultModel && samePath) return;
    if (Date.now() - lastWatchAttempt < 1000) return;
    watchBusy = true;
    watchStartedAt = Date.now();
    lastWatchAttempt = Date.now();
    // 关网关闸门 → 等当前请求结束 → 再换模型。否则 Harness 的压缩请求还在飞，
    // llama-server 已经被 watcher 杀掉，就会报 502 fetch failed。
    beginGatewayMaintenance();
    try {
      // 本地 CPU 生成/压缩可能跑几分钟，等待窗口不能只有 60 秒；等不到就下一轮再试，
      // 绝不能把还在生成的 llama-server 杀掉。
      const idle = await waitForGatewayIdle(300000);
      if (!idle) throw new Error('当前仍有本地请求在生成，模型切换已推迟');
      if (switchBusy || myGeneration !== watchGeneration) return;
      const want = await recommendedContext(cfg, rec);
      const now = serverStatus();
      const nowSamePath = now.status === 'running' && now.modelPath && rec.firstGguf &&
        path.resolve(now.modelPath).toLowerCase() === path.resolve(rec.firstGguf).toLowerCase();
      if (nowSamePath && Number(now.ctx) >= Math.floor(want * 0.95)) {
        lastDefaultModel = id;
        return;
      }
      if (switchBusy || myGeneration !== watchGeneration) return;
      await startServer(cfg, {
        path: rec.firstGguf,
        name: `${rec.familyName || '本地'} ${rec.label || ''}`.trim(),
        modelId: rec.modelId,
        familyId: rec.familyId,
        quantId: rec.quantId,
        diskStream: Boolean(rec.diskStream),
        engineHint: String(rec.engineHint || ''),
      }, { alias: rec.modelId, timeoutSec: Number(cfg.runtime.timeoutSec) || 600 });
      await resetHarnessForModel(rec.modelId);
      lastDefaultModel = id;
    } catch (e) {
      // 失败后不要每 1.5 秒重试一次：反复 start/stop 会制造一串空日志和端口争抢。
      watchRetryAt = Date.now() + 15000;
      patchConfig({ harness: { lastError: '模型预热失败：' + e.message } });
    } finally {
      endGatewayMaintenance();
      watchBusy = false;
      watchStartedAt = 0;
    }
  }, 1500);
  if (timer.unref) timer.unref();
  startServerWatchdog();
}

/**
 * 连接稳定性看门狗：server 状态显示 running 也可能是进程已经死了，
 * 这里每 10 秒探一次 /health；连续失败才重建，避免误杀正常生成中的服务。
 */
export function startServerWatchdog() {
  if (watchdogStarted) return;
  watchdogStarted = true;
  const timer = setInterval(async () => {
    if (watchdogBusy || watchBusy) return;
    const st = serverStatus();
    if (!st || st.status !== 'running' || !st.port || !st.modelPath) {
      watchdogFailStreak = 0;
      return;
    }
    // 刚启动/刚切完模型的 60 秒内不做 health 重启：此时 Vulkan 图编译、KV
    // 分配都可能让 /health 短暂超时，误杀会直接打断正在飞的首个请求。
    if (st.startedAt && Date.now() - Number(st.startedAt) < 60000) return;
    // 有在飞请求时，CPU 100% 会让 /health 变慢，这不等于进程死了；直接跳过。
    if (gatewayActiveRequests() > 0) {
      watchdogFailStreak = 0;
      return;
    }
    const h = await healthCheck(st.port, 2500);
    if (h.ok) {
      watchdogFailStreak = 0;
      return;
    }
    if (gatewayActiveRequests() > 0) {
      watchdogFailStreak = 0;
      return;
    }
    watchdogFailStreak += 1;
    // 连续两次失败（约 10 秒）才认为真的挂了，避免一次抖动就重建模型。
    if (watchdogFailStreak < 2) return;
    if (Date.now() - lastWatchdogFail < 60000) return;
    lastWatchdogFail = Date.now();
    watchdogBusy = true;
    beginGatewayMaintenance();
    try {
      const idle = await waitForGatewayIdle(30000);
      if (!idle) throw new Error('仍有请求在生成，自动重启已推迟');
      const cfg = loadConfig();
      const rec = currentModels(cfg).find((m) => m.modelId === st.modelId
        || (m.firstGguf && st.modelPath && path.resolve(m.firstGguf).toLowerCase() === path.resolve(st.modelPath).toLowerCase()));
      if (!rec) return;
      patchConfig({ harness: { lastError: '本地服务无响应，正在自动重启…' } });
      await restartServer(cfg, {
        path: st.modelPath,
        name: st.modelName || `${rec.familyName || '本地'} ${rec.label || ''}`.trim(),
        modelId: rec.modelId,
        familyId: rec.familyId,
        quantId: rec.quantId,
        diskStream: Boolean(rec.diskStream),
        engineHint: String(rec.engineHint || ''),
      }, { alias: rec.modelId, timeoutSec: Number(cfg.runtime.timeoutSec) || 600 });
      await resetHarnessForModel(rec.modelId);
      patchConfig({ harness: { lastError: '' } });
      watchdogFailStreak = 0;
    } catch (e) {
      patchConfig({ harness: { lastError: '本地服务自动重启失败：' + e.message } });
    } finally {
      endGatewayMaintenance();
      watchdogBusy = false;
    }
  }, 10000);
  if (timer.unref) timer.unref();
}

async function handleGatewaySwitch(modelId) {
  await resetHarnessForModel(modelId);
}

/**
 * 设置页「设为默认」的正确顺序：先切本地 server，再改 Harness 默认模型。
 * 反过来的话，Harness 会在 server 还是旧模型时立刻发起上下文压缩，压缩请求
 * 刚飞出去就被 watcher 杀掉旧进程，于是出现 502 fetch failed。
 */
/**
 * 设置页显式切换前，先让正在进行的 watcher 切换收尾；否则两边会各起一个
 * llama-server，后启动的把前一个回收，用户正好在这时发消息就会 502。
 */
async function waitForWatchIdle(ms = 15000) {
  const deadline = Date.now() + ms;
  while (watchBusy && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
  }
  return !watchBusy;
}

async function switchDefaultModel(cfg, rec, effort) {
  clearManualStop();
  userPaused = false;
  patchConfig({ runtime: { pausedByUser: false } });
  switchBusy = true;
  watchGeneration += 1;
  if (!(await waitForWatchIdle(15000))) {
    switchBusy = false;
    throw new Error('上一个模型切换仍在进行，请稍后重试');
  }
  const model = {
    path: rec.firstGguf || rec.path,
    name: `${rec.familyName || '本地'} ${rec.label || ''}`.trim(),
    modelId: rec.modelId,
    familyId: rec.familyId,
    quantId: rec.quantId,
    diskStream: Boolean(rec.diskStream),
    engineHint: String(rec.engineHint || ''),
  };
  beginGatewayMaintenance();
  try {
    const idle = await waitForGatewayIdle(300000);
    if (!idle) throw new Error('当前仍有本地请求在生成，模型切换已推迟，请稍后重试');
    await startServer(cfg, model, {
      alias: rec.modelId,
      timeoutSec: Number(cfg.runtime.timeoutSec) || 600,
    });
    const result = await setDefaultModel(rec.modelId, effort || cfg.harness.reasoningEffort);
    // 让 Harness 丢掉旧模型的 maxTokens/headroom 快照；压缩请求会在闸门后
    // 排队，等这里完成才发到已经就绪的新 server。
    await resetHarnessForModel(rec.modelId);
    lastDefaultModel = rec.modelId;
    pendingDefaultId = rec.modelId;
    pendingDefaultSince = Date.now();
    return result;
  } finally {
    switchBusy = false;
    endGatewayMaintenance();
  }
}

export async function boot() {
  if (booted) return { ok: true, already: true, boot: lastBootReport };
  const startedAt = Date.now();
  const stages = {};
  const mark = (name, at = Date.now()) => { stages[name] = Math.max(0, at - startedAt); };
  stages.pluginLoad = Math.max(0, startedAt - MODULE_STARTED_AT);
  booted = true;
  const cfg = loadConfig();
  mark('configRead');
  userPaused = Boolean(cfg.runtime.pausedByUser);
  try {
    await adoptServer(cfg);
    mark('runtimeProbe');
    await startGateway(cfg);
    mark('gatewayStart');
    await startApiService(cfg);
    mark('apiStart');
    setSwitchHandler(handleGatewaySwitch);
    startModelWatcher();
    mark('watcher');
    // 给 Harness provider 的端点用网关真实端口，随后异步同步一次。
    setTimeout(() => { bgSync().catch(() => {}); }, 300);
    // 自动启动优先使用 Harness 当前默认的本地模型，而不是上次服务路径；
    // 否则重启后会先拉起旧模型，再等 watcher 纠正，模型菜单看起来像“没切过去”。
    let startPath = cfg.runtime.lastModelPath;
    let startName = startPath ? path.basename(startPath) : '';
    let startModelId = 'local-last';
    let startDiskStream = false;
    let startEngineHint = '';
    let models = [];
    try {
      models = currentModels(cfg);
      mark('scan');
      const def = currentDefaultModel();
      if (def && def.provider === 'local-llm') {
        const rec = models.find((m) => m.modelId === def.model || m.quantId === def.model);
        if (rec && rec.firstGguf) {
          startPath = rec.firstGguf;
          startName = `${rec.familyName || '本地'} ${rec.label || ''}`.trim();
          startModelId = rec.modelId;
          startDiskStream = Boolean(rec.diskStream);
          startEngineHint = String(rec.engineHint || '');
        }
      }
    } catch { /* 首次启动 host 还没注入时保持 lastModelPath */ }
    const autoStartScheduled = Boolean(cfg.runtime.autoStart && !cfg.runtime.pausedByUser && startPath && fs.existsSync(startPath));
    if (autoStartScheduled) {
      setTimeout(() => {
        // 1.5 秒内用户可能已经点了「停止」；定时器触发时必须重新读配置。
        // 已经 adopt 到运行中的 server 也不能再起一个，否则热重载一次就多一个进程。
        const nowCfg = loadConfig();
        if (userPaused || nowCfg.runtime.pausedByUser) return;
        if (serverStatus().status === 'running') return;
        startServer(nowCfg, {
          path: startPath, name: startName, modelId: startModelId,
          diskStream: startDiskStream, engineHint: startEngineHint,
        })
          .then(() => bgSync())
          .catch(() => {});
      }, 1500);
    }
    const totalMs = Date.now() - MODULE_STARTED_AT;
    const report = writeBootReport({
      at: new Date().toISOString(),
      status: 'ok',
      totalMs,
      stages,
      slow: Object.entries(stages).filter(([, ms]) => ms > 500).map(([name, ms]) => ({ name, ms })),
      autoStartScheduled,
      gateway: gatewayStatus(),
      apiService: apiServiceStatus(),
      server: serverStatus(),
      configRecovery: configRecoveryStatus(),
    });
    return { ok: true, boot: report, gateway: gatewayStatus(), apiService: apiServiceStatus(), server: serverStatus() };
  } catch (e) {
    bootError = e.message;
    const totalMs = Date.now() - MODULE_STARTED_AT;
    writeBootReport({
      at: new Date().toISOString(),
      status: 'error',
      totalMs,
      stages,
      slow: Object.entries(stages).filter(([, ms]) => ms > 500).map(([name, ms]) => ({ name, ms })),
      error: e.message,
      configRecovery: configRecoveryStatus(),
    });
    return { ok: false, error: e.message, boot: lastBootReport };
  }
}

export function mediaSnapshot() {
  const cfg = loadConfig();
  return {
    ok: true,
    at: new Date().toISOString(),
    media: {
      engine: mediaEngineStatus(cfg),
      jobs: listMediaJobs(),
    },
  };
}

export async function snapshot(opts = {}) {
  const cfg = loadConfig();
  // P2：设置页高频轮询只取运行态字段，不重扫模型目录、硬件、画廊和基准历史。
  if (String(opts.scope || '').toLowerCase() === 'light') {
    const server = serverStatus();
    const gateway = gatewayStatus();
    const lastReq = gateway.lastRequest || null;
    const budgetCtx = Number(server.status === 'running' ? server.ctx : 0) || Number(lastReq?.ctx) || 0;
    const budget = budgetView({
      usedTokens: lastReq ? lastReq.estimatedTokens : 0,
      outputTokens: lastReq ? lastReq.maxTokens : 0,
      contextLimit: budgetCtx,
      tokenSource: lastReq?.tokenSource || tokenState().mode,
      modelName: (server.status === 'running' ? server.modelName : '') || lastReq?.modelName || '',
      at: lastReq?.at || '',
      requested: Boolean(lastReq),
      sections: lastReq?.sections || null,
    });
    budget.modelId = lastReq?.modelId || '';
    budget.label = formatBudgetLine(budget);
    budget.bridge = lastReq ? {
      tools: Number(lastReq.toolBridgeTools) || 0,
      total: Number(lastReq.toolBridgeTotal) || 0,
      dropped: Number(lastReq.toolBridgeDropped) || 0,
    } : null;
    return {
      ok: true,
      light: true,
      version: VERSION,
      app: 'dsh-plugin-local-llm',
      at: new Date().toISOString(),
      config: publicConfig(cfg),
      platform: `${process.platform} ${os.release()}`,
      boot: lastBootReport,
      configRecovery: configRecoveryStatus(),
      server,
      runtime: { server },
      gateway,
      budget,
      compactLog: compactLogList(5),
      tokens: tokenState(),
      apiService: apiServiceStatus(),
      harness: harnessStatus(),
      lab: { mediaQueue: mediaQueueStatus(), rag: ragStatus(), quantize: quantizeStatus(), replay: listReplay(4) },
      service: {
        booted,
        bootError,
        syncing,
        uptime: process.uptime(),
        watcher: {
          busy: watchBusy,
          busyMs: watchStartedAt ? Date.now() - watchStartedAt : 0,
          retryInMs: Math.max(0, watchRetryAt - Date.now()),
          lastDefaultModel,
          activeRequests: gatewayActiveRequests(),
          oldestRequestMs: gatewayOldestRequestMs(),
          watchdogBusy,
          watchdogFailStreak,
        },
      },
    };
  }
  const hw = await detect({ force: Boolean(opts.forceHardware), modelsDir: cfg.modelsDir });
  const cache = readCatalogCache();
  const evalResult = evaluate(hw, hw?.disk?.freeGB ?? freeGB(cfg.modelsDir) ?? 0, cfg.customModels, cache.families);
  const models = scanModels(cfg, allFamilies(cfg.customModels, cache.families));
  const runtime = detectRuntime(cfg, Boolean(opts.forceRuntime));
  const server = serverStatus();
  const liveModel = server.status === 'running'
    ? models.find((m) => (server.modelId && m.modelId === server.modelId)
      || (server.modelPath && m.firstGguf && String(server.modelPath).toLowerCase() === String(m.firstGguf).toLowerCase()))
    : null;
  const modelsOut = models.map((m) => {
    const nativeContextLength = Number(m.contextLength) || 0;
    if (!liveModel || liveModel !== m) return { ...m, nativeContextLength, effectiveContextLength: null, context: null };
    const caps = effectiveCapabilities(m.capabilities, server);
    // D3：运行中的模型分开说「实际」和「GGUF 声明」，面板不再把声明上限当可用窗口。
    const view = contextViewFromServer(server, nativeContextLength);
    return {
      ...m,
      nativeContextLength,
      effectiveContextLength: view.effective || nativeContextLength,
      context: {
        effective: view.effective,
        declared: view.declared,
        source: view.source,
        adjusted: view.adjusted,
        reason: view.reason,
        label: formatContextLabel(view),
      },
      capabilities: caps,
    };
  });
  const gateway = gatewayStatus();
  // D5：上下文预算。上限只认运行时真实 n_ctx（运行中）或最近一次请求记录的 ctx；
  // 未运行时不再拿 GGUF 声明值冒充可用窗口。已用直接抄 stats.estimatedTokens。
  const lastReq = gateway.lastRequest || null;
  const budgetCtx = Number(server.status === 'running' ? server.ctx : 0) || Number(lastReq?.ctx) || 0;
  const budgetModel = (server.status === 'running' ? server.modelName : '') || lastReq?.modelName || '';
  const budget = budgetView({
    usedTokens: lastReq ? lastReq.estimatedTokens : 0,
    outputTokens: lastReq ? lastReq.maxTokens : 0,
    contextLimit: budgetCtx,
    tokenSource: lastReq?.tokenSource || tokenState().mode,
    modelName: budgetModel,
    at: lastReq?.at || '',
    requested: Boolean(lastReq),
    sections: lastReq?.sections || null,
  });
  budget.modelId = lastReq?.modelId || '';
  budget.label = formatBudgetLine(budget);
  budget.bridge = lastReq ? {
    tools: Number(lastReq.toolBridgeTools) || 0,
    total: Number(lastReq.toolBridgeTotal) || 0,
    dropped: Number(lastReq.toolBridgeDropped) || 0,
  } : null;
  const apiService = apiServiceStatus();
  const harness = harnessStatus();
  const jobs = listJobs();
  const mediaJobs = listMediaJobs();
  const media = scanMedia(cfg);
  const mediaPathsInfo = mediaPaths(cfg);
  const disk = {
    modelsDir: cfg.modelsDir,
    freeGB: freeGB(cfg.modelsDir),
    downloadDir: cfg.download?.dir || cfg.modelsDir,
    downloadFreeGB: freeGB(cfg.download?.dir || cfg.modelsDir),
  };
  // 下载完成/导入完成后，模型列表会变化；这里用 1.5s 节流把变化同步给 Harness。
  bgSync().catch(() => {});
  // 供给层视图：当前模型的三档显存/上下文方案，供设置页和排障使用。
  let activeModelId = '';
  try { activeModelId = String(currentDefaultModel()?.model || ''); } catch { /* host 未注入 */ }
  const supplyModel = modelsOut.find((m) => m.modelId === activeModelId || m.quantId === activeModelId) || modelsOut[0] || null;
  const caps = supplyModel?.capabilities || {};
  let supplyMeta = null;
  try {
    if (supplyModel?.firstGguf) supplyMeta = readModelMeta(supplyModel.firstGguf);
  } catch { supplyMeta = null; }
  const supplyPlan = profilePlan({
    modelGB: Number(supplyModel?.gb) || 0,
    paramsB: Number(caps.paramsB) || 0,
    ctx: Number(server.ctx) || Number(caps.contextLength) || 8192,
    vramGB: Number(hw?.vramGB) || 0,
    ramGB: Number(hw?.ramGB) || 0,
    meta: supplyMeta,
  });
  return {
    ok: true,
    version: VERSION,
    app: 'dsh-plugin-local-llm',
    pluginUpdate: pluginUpdateStatus(VERSION),
    at: new Date().toISOString(),
    config: publicConfig(cfg),
    configPath: configPath(),
    dataDir: DATA_DIR,
    boot: lastBootReport,
    configRecovery: configRecoveryStatus(),
    platform: `${process.platform} ${os.release()}`,
    hardware: hw,
    disk,
    families: evalResult.families,
    recommended: evalResult.recommended,
    models: modelsOut,
    modelCount: modelsOut.length,
    downloaded: modelsOut,
    importedCount: modelsOut.filter((m) => m.imported).length,
    downloadedCount: modelsOut.filter((m) => !m.imported).length,
    jobs,
    server,
    sources: SOURCES,
    mediaSources: MEDIA_SOURCES,
    apiService,
    media: {
      ...cfg.media,
      api: {
        ...(cfg.media && cfg.media.api ? cfg.media.api : {}),
        apiKey: '',
        apiKeyMasked: mask(cfg.media?.api?.apiKey),
      },
      ...mediaPathsInfo,
      families: media,
      jobs: mediaJobs,
      totalFamilies: MEDIA_FAMILIES.length,
      installed: media.filter((m) => m.installed).length,
      downloadedGB: Math.round(media.reduce((sum, m) => sum + (Number(m.downloadedGB) || 0), 0) * 100) / 100,
      engine: mediaEngineStatus(cfg),
    },
    runtime: {
      ...runtime,
      engine: normalizeEngine(cfg.runtime?.engine),
      engineLabel: engineLabel(cfg.runtime?.engine),
      // 三个引擎都探测：面板同时显示 llama.cpp / diskinfer / Stratum 的可用性，
      // 切换引擎后不必等重新检测。
      disk: detectDiskinfer(cfg),
      diskVersion: DISKINFER_VERSION,
      stratum: detectStratum(cfg),
      stratumVersion: STRATUM_VERSION,
      job: runtimeJobInfo(),
      server,
      versionLabel: runtime.version || runtime.build || '',
    },
    // 驱动设置：Stratum / Magnitude / llama.cpp / sd.cpp / ffmpeg / Tela 的统一状态与安装结果。
    drivers: driverStatus(cfg),
    magnitude: detectMagnitude(cfg),
    gateway,
    // D2：token 计数来源（估算 / 运行时精确），面板「上下文」卡据此显示切换状态。
    tokens: tokenState(),
    // D5：上下文预算（已用 / 剩余 / 预测输出），面板「预算」区直接渲染。
    budget,
    compactLog: compactLogList(5),
    supply: {
      ...cfg.supply,
      activeModel: supplyModel ? {
        modelId: supplyModel.modelId,
        name: `${supplyModel.familyName || ''} ${supplyModel.label || ''}`.trim(),
        gb: Number(supplyModel.gb) || 0,
        capabilities: caps,
      } : null,
      ...supplyPlan,
    },
    harness,
    catalog: {
      updatedAt: cache.updatedAt,
      discoveredCount: cache.families.length,
      families: cache.families.length,
    },
    lab: {
      settings: cfg.lab || {},
      rag: { ...(cfg.rag || {}), ...ragStatus() },
      repomap: { ...(cfg.repomap || {}), enabledFiles: 0 },
      audio: audioStatus(cfg),
      quantize: quantizeStatus(),
      gguf: ggufStatus(),
      kvSlots: kvSlotsStatus(),
      benchHistory: benchHistory(6),
      specBench: specBenchStatus(),
      replay: listReplay(8),
      mediaQueue: mediaQueueStatus(),
      gallery: mediaGallery({}).slice(0, 12),
      cost: costEstimate({ hours: 0, hardware: hw }),
    },
    service: {
      booted,
      bootError,
      syncing,
      uptime: process.uptime(),
      watcher: {
        busy: watchBusy,
        busyMs: watchStartedAt ? Date.now() - watchStartedAt : 0,
        retryInMs: Math.max(0, watchRetryAt - Date.now()),
        lastDefaultModel,
        activeRequests: gatewayActiveRequests(),
        oldestRequestMs: gatewayOldestRequestMs(),
        watchdogBusy,
        watchdogFailStreak,
      },
    },
  };
}

async function resolveStart(cfg, body) {
  if (body.modelPath && !body.path) body = { ...body, path: body.modelPath };
  if (body.modelId || body.path || (body.familyId && body.quantId)) {
    const rec = findRecord(cfg, body);
    if (!rec) throw new Error('找不到要启动的模型');
    if (rec.path && fs.existsSync(rec.path) && fs.statSync(rec.path).isDirectory()) {
      const ggufs = fs.readdirSync(rec.path).filter((x) => /\.gguf$/i.test(x) && !/mmproj|imatrix|mtp|dspark|projector/i.test(x));
      if (!ggufs.length) throw new Error('模型目录里没有 .gguf');
      // 不能按文件名排序：Qwen4 的 `...-engram.gguf` 可能排在主模型前面。
      rec.firstGguf = pickMainGguf(ggufs.map((x) => path.join(rec.path, x)));
    }
    return rec;
  }
  const first = currentModels(cfg)[0];
  if (!first) throw new Error('还没有下载或导入任何模型');
  return first;
}

function openFolder(p) {
  const target = path.resolve(p || DATA_DIR);
  if (!fs.existsSync(target)) throw new Error('目录不存在：' + target);
  if (process.platform === 'win32') spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' }).unref();
  else if (process.platform === 'darwin') spawn('open', [target], { detached: true, stdio: 'ignore' }).unref();
  else spawn('xdg-open', [target], { detached: true, stdio: 'ignore' }).unref();
  return { ok: true, path: target };
}

function pickFileDialog() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, error: '当前平台暂不支持原生文件选择，请直接粘贴路径' });
      return;
    }
    const script = `
$ErrorActionPreference='SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
$d=New-Object System.Windows.Forms.OpenFileDialog
$d.Title='选择 GGUF 模型文件'
$d.Filter='GGUF 模型 (*.gguf)|*.gguf|所有文件 (*.*)|*.*'
$d.Multiselect=$false
if($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK){[Console]::Out.Write($d.FileName)}
`;
    const p = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { windowsHide: false });
    let out = '';
    let err = '';
    p.stdout.setEncoding('utf8');
    p.stderr.setEncoding('utf8');
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => {
      try { p.kill(); } catch { /* ignore */ }
      resolve({ ok: false, error: '选择窗口超时' });
    }, 120000);
    p.on('close', () => {
      clearTimeout(timer);
      const file = out.trim();
      if (file) resolve({ ok: true, path: file });
      else resolve({ ok: false, canceled: true, error: err.trim().slice(0, 200) || null });
    });
  });
}

async function pickDirectory() {
  try {
    const dp = svc('directoryPicker');
    if (!dp) return { ok: false, error: '目录选择服务不可用，请直接粘贴路径' };
    const cap = await dp.capability();
    if (!cap || cap.kind !== 'native') return { ok: false, error: '当前是浏览器目录模式，请直接粘贴绝对路径' };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 120000);
    try {
      const p = await cap.pick(ctrl.signal);
      return p ? { ok: true, path: p } : { ok: false, canceled: true };
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

const SAFE_PATCH_KEYS = new Set([
  'modelsDir', 'extraModelDirs', 'source', 'hfToken', 'download', 'runtime', 'gateway', 'harness',
  'apiKey', 'apiService', 'media', 'customModels', 'importedModels', 'placements', 'enabled', 'supply',
  'lab', 'rag', 'repomap', 'audio', 'selfUpdate', 'privacy',
]);

function sanitizePatch(body) {
  const patch = {};
  for (const [k, v] of Object.entries(body || {})) {
    if (SAFE_PATCH_KEYS.has(k)) patch[k] = v;
  }
  return patch;
}

function assertOnline(cfg, actionLabel) {
  if (cfg.supply && cfg.supply.offlineOnly === true) {
    throw new Error('纯本地模式已开启：已禁止' + actionLabel + '，请先在「性能与资源」关闭纯本地模式。');
  }
  if (cfg.privacy && cfg.privacy.offlineOnly === true) {
    throw new Error('完全离线模式已开启：已禁止' + actionLabel + '，请先在「隐私与数据」关闭完全离线。');
  }
}

export async function action(body = {}) {
  const type = String(body.type || body.action || '').trim();
  const cfg = loadConfig();
  // B9-026：只读模式在动作入口统一拦截；patch 单独处理，允许“关闭只读”这一种写操作。
  if (type !== 'patch') {
    const ro = readOnlyBlocked(cfg, type);
    if (ro.blocked) throw Object.assign(new Error(ro.reason), { code: 'READ_ONLY' });
  }
  // BUG-07：未成年人模式以前只在面板里显示“已限制生成”，实际不拦任何动作。
  // 这里把生成类入口真正拦住；对话输入另由 gateway 的敏感词扫描处理。
  if (cfg.privacy?.minorMode === true && ['mediaGenerate', 'mediaQueueAdd', 'audioTts', 'audioShift'].includes(type)) {
    throw Object.assign(new Error('未成年人模式已开启：图片/视频/音频生成已被拦截，可在「隐私与数据」关闭该模式'), { code: 'MINOR_BLOCKED' });
  }
  switch (type) {
    case 'snapshot':
    case 'state':
    case 'status':
      return snapshot(body);

    case 'pluginUpdateStatus':
      return { ok: true, ...pluginUpdateStatus(VERSION) };

    case 'pluginUpdateCheck':
      assertOnline(cfg, '联网检查插件更新');
      return { ok: true, ...(await checkPluginUpdate(VERSION, { force: true })) };

    case 'pluginUpdateApply': {
      assertOnline(cfg, '联网下载插件更新');
      const result = await applyPluginUpdate(VERSION);
      return { ok: true, ...result };
    }

    case 'pluginUpdateSetUrl': {
      const result = setPluginUpdateUrl(body.url);
      return { ok: true, ...result, status: pluginUpdateStatus(VERSION) };
    }

    case 'patch': {
      if (cfg.lab?.readOnly) {
        const raw = body.patch && typeof body.patch === 'object' ? body.patch : {};
        const onlyUnlock = Object.keys(raw).length === 1 && raw.lab && typeof raw.lab === 'object'
          && Object.keys(raw.lab).length === 1 && raw.lab.readOnly === false;
        if (!onlyUnlock) throw Object.assign(new Error('只读模式已开启：先关闭只读模式才能修改配置'), { code: 'READ_ONLY' });
      }
      const patch = sanitizePatch(body.patch || {});
      // 面板回显的是掩码；用户没改密钥时不要用掩码覆盖真实值。
      if (patch.media && patch.media.api && String(patch.media.api.apiKey || '').includes('••••')) {
        delete patch.media.api.apiKey;
      }
      // B9-001：面板/外部写入的 API Key 立即转哈希，不再把明文落进 config.json。
      // 旧格式配置仍由 api-service 双读兼容；用户点“随机生成”或手填新 Key 后才会轮换。
      if (patch.apiService && Object.prototype.hasOwnProperty.call(patch.apiService, 'apiKey')) {
        const raw = String(patch.apiService.apiKey || '').trim();
        if (!raw || raw.includes('••••')) {
          delete patch.apiService.apiKey;
        } else {
          const salt = crypto.randomBytes(16).toString('hex');
          const entry = {
            id: 'key-' + crypto.randomBytes(3).toString('hex'),
            name: '手填 Key',
            hash: hashApiServiceKey(raw, salt),
            salt,
            prefix: raw.slice(0, 8),
            mask: maskApiServiceKey(raw),
            scopes: ['chat', 'images', 'audio', 'admin'],
            quota: 0,
            enabled: true,
            createdAt: new Date().toISOString(),
          };
          const keys = [...(Array.isArray(cfg.apiService?.keys) ? cfg.apiService.keys : []), entry].slice(-10);
          patch.apiService.keys = keys;
          patch.apiService.apiKey = '';
          patch.apiService.keyMask = entry.mask;
          patch.apiService.keyId = entry.id;
        }
      }
      if (!Object.keys(patch).length) throw new Error('没有可写入的字段');
      audit('config.patch', { keys: Object.keys(patch), patch: redactObject(patch) });
      const next = patchConfig(patch);
      if ('apiService' in patch) await restartApiService(next);
      // 路径/上下文变化后 provider 的 model 列表要跟着更新。
      setTimeout(() => { bgSync().catch(() => {}); }, 400);
      return { ok: true, config: publicConfig(next), apiService: apiServiceStatus() };
    }

    case 'setSupplyProfile': {
      const profile = String(body.profile || '').trim();
      if (!['auto', 'quality', 'balanced', 'lean'].includes(profile)) throw new Error('未知供给方案：' + profile);
      const next = patchConfig({ supply: { profile } });
      let current = serverStatus();
      if (current.status !== 'running') current = (await adoptServer(next).catch(() => null)) || current;
      let restarted = false;
      if (current.status === 'running' && current.modelPath) {
        const models = scanModels(next, allFamilies(next.customModels, readCatalogCache().families));
        const rec = models.find((m) => m.modelId === current.modelId || (m.firstGguf || '').toLowerCase() === String(current.modelPath).toLowerCase());
        if (rec) {
          await restartServer(next, {
            path: rec.firstGguf,
            name: `${rec.familyName} ${rec.label}`.trim(),
            modelId: rec.modelId,
            familyId: rec.familyId,
            quantId: rec.quantId,
          }, { alias: rec.modelId, timeoutSec: Number(next.runtime.timeoutSec) || 600 });
          restarted = true;
        }
      }
      return { ok: true, profile, restarted, config: publicConfig(next) };
    }

    case 'detect':
      return { ok: true, hardware: await detect({ force: true, modelsDir: loadConfig().modelsDir }) };

    case 'recommend': {
      const hw = await detect({ force: Boolean(body.force), modelsDir: cfg.modelsDir });
      const cache = readCatalogCache();
      return { ok: true, ...evaluate(hw, hw?.disk?.freeGB ?? 0, cfg.customModels, cache.families) };
    }

    case 'setAlias': {
      const id = String(body.modelId || '').trim();
      if (!id) return { ok: false, error: '缺少模型 ID' };
      const aliases = { ...(cfg.modelAliases || {}) };
      const alias = String(body.alias || '').trim().slice(0, 64);
      if (alias) aliases[id] = alias; else delete aliases[id];
      patchConfig({ modelAliases: aliases });
      return { ok: true, modelId: id, alias };
    }

    case 'favorite': {
      const id = String(body.modelId || '').trim();
      if (!id) return { ok: false, error: '缺少模型 ID' };
      const list = Array.isArray(cfg.favorites) ? cfg.favorites.slice() : [];
      const at = list.indexOf(id);
      if (at >= 0) list.splice(at, 1); else list.push(id);
      patchConfig({ favorites: list });
      return { ok: true, modelId: id, favorite: at < 0, favorites: list };
    }

    case 'setNote': {
      const id = String(body.modelId || '').trim();
      if (!id) return { ok: false, error: '缺少模型 ID' };
      const notes = { ...(cfg.modelNotes || {}) };
      const text = String(body.text || '').slice(0, 2000);
      const stars = Math.max(0, Math.min(5, Number(body.stars) || 0));
      if (!text && !stars) delete notes[id];
      else notes[id] = { text, stars, updatedAt: Date.now() };
      patchConfig({ modelNotes: notes });
      return { ok: true, modelId: id, note: notes[id] || null };
    }

    case 'exportModels': {
      const models = scanModels(cfg, allFamilies(cfg.customModels, readCatalogCache().families));
      const rows = models.map((m) => ({
        name: m.alias || m.familyName || m.name || m.id || '',
        quant: m.label || '',
        sizeGB: m.gb ?? m.sizeGB ?? 0,
        path: m.dir || m.path || '',
        capabilities: Array.isArray(m.capabilities?.features) ? m.capabilities.features.join('|') : '',
        lastUsedAt: m.lastUsedAt ? new Date(m.lastUsedAt).toISOString() : '',
        stars: m.stars || 0,
      }));
      const esc = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
      const csv = '\uFEFF' + ['名称,量化,体积GB,路径,能力,最后使用,评分'].join(',') + '\n'
        + rows.map((r) => [r.name, r.quant, r.sizeGB, r.path, r.capabilities, r.lastUsedAt, r.stars].map(esc).join(',')).join('\n');
      return { ok: true, csv, json: JSON.stringify(rows, null, 2), count: rows.length };
    }

    case 'exportConfigSafe': {
      const safe = redactObject(loadConfig());
      return { ok: true, json: JSON.stringify(safe, null, 2), fileName: 'config-redacted.json' };
    }

    case 'npmAudit': {
      const r = spawnSync('npm', ['audit', '--json', '--omit=dev'], {
        cwd: path.dirname(configPath()), encoding: 'utf8', timeout: 60000, windowsHide: true,
      });
      let report = null;
      try { report = JSON.parse(r.stdout || '{}'); } catch { report = { raw: String(r.stdout || '').slice(0, 4000) }; }
      return { ok: r.status === 0 || Boolean(report?.metadata), status: r.status, report };
    }

    case 'cleanupPlan': {
      const models = scanModels(cfg, allFamilies(cfg.customModels, readCatalogCache().families));
      const runningId = String(serverStatus()?.modelId || '');
      const defaultId = String(currentDefaultModel() || '');
      const favorites = Array.isArray(cfg.favorites) ? cfg.favorites : [];
      const items = models
        .filter((m) => {
          const mid = m.modelId || (m.familyId ? m.familyId + '@' + m.quantId : m.id);
          return !favorites.includes(mid) && mid !== runningId && mid !== defaultId;
        })
        .map((m) => ({
          modelId: m.modelId || (m.familyId ? m.familyId + '@' + m.quantId : m.id),
          familyId: m.familyId || '',
          quantId: m.quantId || '',
          importedId: m.familyId ? '' : m.id,
          name: m.alias || m.familyName || m.name || m.id,
          quant: m.label || '',
          bytes: Number(m.bytes) || 0,
          lastUsedAt: Number(m.lastUsedAt) || 0,
          dir: m.dir || m.path || '',
        }))
        .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
      return { ok: true, items, freeableGB: Math.round(items.reduce((s, x) => s + x.bytes, 0) / 1073741824 * 100) / 100 };
    }

    case 'cleanupApply': {
      const ids = Array.isArray(body.modelIds) ? body.modelIds : [];
      if (!ids.length) return { ok: false, error: '没有选择要清理的模型' };
      const models = scanModels(cfg, allFamilies(cfg.customModels, readCatalogCache().families));
      const runningId = String(serverStatus()?.modelId || '');
      const favorites = Array.isArray(cfg.favorites) ? cfg.favorites : [];
      const removed = [];
      for (const id of ids) {
        const rec = models.find((m) => (m.modelId || (m.familyId ? m.familyId + '@' + m.quantId : m.id)) === id);
        if (!rec) continue;
        const mid = rec.modelId || (rec.familyId ? rec.familyId + '@' + rec.quantId : rec.id);
        if (mid === runningId || favorites.includes(mid)) continue;
        try {
          if (rec.familyId) removeModel(cfg, rec.familyId, rec.quantId, allFamilies(cfg.customModels, readCatalogCache().families));
          else removeImported(cfg, rec.id, { deleteFiles: true });
          removed.push(mid);
        } catch (e) { /* 单个失败不阻断 */ }
      }
      return { ok: true, removed, models: scanModels(loadConfig(), allFamilies(loadConfig().customModels, readCatalogCache().families)) };
    }

    case 'modelHealth': {
      const models = scanModels(cfg, allFamilies(cfg.customModels, readCatalogCache().families));
      const target = models.find((m) => (m.modelId || (m.familyId ? m.familyId + '@' + m.quantId : m.id)) === body.modelId)
        || models.find((m) => m.familyId === body.familyId && m.quantId === body.quantId);
      if (!target) return { ok: false, error: '找不到这个已下载模型' };
      return { ok: true, health: modelHealth(target) };
    }

    case 'downloadPlan': {
      assertOnline(cfg, '联网查询模型仓库');
      const { family, quant } = describe(body.familyId, body.quantId, cfg.customModels, readCatalogCache().families);
      const all = await listRepoFiles(family.repo, cfg, { force: true });
      const picked = pickQuantFiles(all, quant, family);
      const mmproj = pickMmprojFile(all, quant);
      const bytes = picked.reduce((s, f) => s + Number(f.size || 0), 0) + (mmproj ? Number(mmproj.size || 0) : 0);
      return {
        ok: true,
        repo: family.repo,
        bytes,
        gb: Math.round((bytes / 1073741824) * 100) / 100,
        minGB: Math.round((bytes / 1073741824) * 0.92 * 100) / 100,
        maxGB: Math.round((bytes / 1073741824) * 1.08 * 100) / 100,
        peakGB: Math.round((bytes / 1073741824) * 1.3 * 100) / 100,
        freeGB: freeGB(cfg.modelsDir),
        files: picked.map((f) => ({ path: f.path, size: f.size, required: true }))
          .concat(mmproj ? [{ path: mmproj.path, size: mmproj.size, required: false, mmproj: true }] : []),
        okSpace: freeGB(cfg.modelsDir) === null || freeGB(cfg.modelsDir) * 1073741824 >= bytes * 1.3,
      };
    }

    case 'repoTree': {
      assertOnline(cfg, '联网浏览模型仓库');
      const repo = String(body.repo || '').trim();
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return { ok: false, error: '仓库格式应为 作者/仓库' };
      const all = await listRepoFiles(repo, cfg, { force: true });
      return { ok: true, repo, files: all.map((f) => ({ path: f.path, size: f.size, gguf: /\.gguf$/i.test(f.path) })) };
    }

    case 'parseLink': {
      const raw = String(body.url || '').trim();
      const m = raw.match(/^https?:\/\/(?:www\.)?huggingface\.co\/([\w.-]+\/[\w.-]+)\/(blob|tree|resolve)\/([^/]+)\/?(.*)$/i);
      if (!m) return { ok: false, error: '只支持 huggingface.co 的 blob/tree/resolve 链接' };
      return { ok: true, repo: m[1], kind: m[2], revision: m[3], path: m[4] || '' };
    }

    case 'checkToken': {
      const token = String(body.token || cfg.hfToken || '').trim();
      if (!token) return { ok: false, error: '没有配置 HF Token' };
      try {
        const res = await fetch('https://huggingface.co/api/whoami-v2', { headers: { authorization: 'Bearer ' + token } });
        const json = await res.json().catch(() => ({}));
        if (res.status === 401) return { ok: false, error: 'Token 无效（401）' };
        return { ok: res.ok, status: res.status, name: json.name || json.user?.name || '', orgs: json.orgs || [] };
      } catch (e) {
        return { ok: false, error: '网络不可达：' + e.message };
      }
    }

    case 'download': {
      assertOnline(cfg, '联网下载模型');
      const { family, quant } = describe(body.familyId, body.quantId, cfg.customModels, readCatalogCache().families);
      const job = await startDownload(cfg, family, quant, { dir: body.dir, source: body.source, priority: body.priority, force: Boolean(body.force) });
      return { ok: true, job, jobs: listJobs() };
    }

    case 'pause':
      return { ok: true, job: pauseDownload(body.familyId, body.quantId), jobs: listJobs() };

    case 'resume':
      return { ok: true, job: resumeDownload(cfg, body.familyId, body.quantId), jobs: listJobs() };

    case 'dlPriority':
      return { ok: true, job: setDownloadPriority(body.familyId, body.quantId, body.priority), jobs: listJobs() };

    case 'cancel':
      return { ok: true, job: cancelDownload(body.familyId, body.quantId) };

    case 'removeDlRecord':
      return { ok: true, ...removeDownloadJob(body.familyId, body.quantId), jobs: listJobs() };

    case 'clearDlRecords':
      return { ok: true, ...clearFinishedJobs(), jobs: listJobs() };

    case 'mediaDownload': {
      assertOnline(cfg, '联网下载图片/视频模型');
      const job = await startMediaDownload(cfg, body.familyId, {
        source: body.source,
        force: Boolean(body.force),
      });
      // 媒体权重下载完后，把虚拟的「本地生图 / 本地视频」模型同步进 Harness 下拉。
      const waitAndSync = () => {
        const jobs = listMediaJobs();
        if (jobs.some((j) => j && (j.status === 'running' || j.status === 'resolving'))) {
          setTimeout(waitAndSync, 12000);
          return;
        }
        bgSync().catch(() => {});
      };
      setTimeout(waitAndSync, 12000);
      return { ok: true, job, jobs: listMediaJobs() };
    }

    case 'mediaCancel':
      return { ok: true, job: cancelMediaDownload(body.familyId), jobs: listMediaJobs() };

    case 'mediaRemoveRecord':
      return { ok: true, ...removeMediaJob(body.familyId), jobs: listMediaJobs() };

    case 'mediaClearRecords':
      return { ok: true, ...clearMediaJobs(), jobs: listMediaJobs() };

    case 'mediaScan':
      return { ok: true, families: scanMedia(cfg), paths: mediaPaths(cfg) };

    case 'mediaOpenFolder':
      return openFolder(mediaPaths(cfg).modelsDir);

    case 'mediaEngineEnsure': {
      const exe = await ensureMediaRuntime();
      bgSync().catch(() => {});
      return { ok: true, engine: mediaEngineStatus(cfg), exe };
    }

    case 'mediaApiTest': {
      assertOnline(cfg, '测试云端媒体 API');
      const result = await mediaApiTest(cfg);
      const engine = mediaEngineStatus(cfg);
      return { ok: true, api: { ...engine.api, models: result.models || [] }, count: result.count || 0, models: result.models || [] };
    }

    case 'mediaTelaStatus':
      return { ok: true, tela: await telaStatus(cfg) };

    case 'mediaTelaStart': {
      const started = await ensureTela(cfg);
      return { ok: true, started, tela: await telaStatus(cfg) };
    }

    case 'mediaTelaStop':
      return { ok: true, stopped: await stopTela(cfg), tela: await telaStatus(cfg) };

    case 'mediaFfmpegEnsure': {
      assertOnline(cfg, '下载 ffmpeg');
      const exe = await ensureFfmpeg(cfg);
      return { ok: true, engine: mediaEngineStatus(cfg), exe };
    }

    case 'mediaGenerate': {
      const result = await generateMedia(cfg, body);
      bgSync().catch(() => {});
      return { ok: true, ...result, engine: mediaEngineStatus(cfg) };
    }

    case 'mediaOpenOutputs':
      return openFolder(mediaEngineStatus(cfg).outputDir);

    case 'remove': {
      let familyId = body.familyId;
      let quantId = body.quantId || body.id;
      if (body.modelId) {
        const rec = currentModels(cfg).find((m) => m.modelId === body.modelId || m.quantId === body.modelId);
        if (rec) {
          familyId = rec.familyId;
          quantId = rec.quantId;
        }
      }
      if (!familyId || !quantId) throw new Error('缺少要删除的模型 id');
      const result = removeModel(cfg, familyId, quantId, families(cfg));
      if (result.removed) {
        await resetDefaultIfMissing(currentModels(cfg).map((m) => m.modelId)).catch(() => {});
        setTimeout(() => { bgSync().catch(() => {}); }, 300);
      }
      return { ok: true, ...result };
    }

    case 'import': {
      const added = importPath(cfg, body.path);
      setTimeout(() => { bgSync().catch(() => {}); }, 500);
      return { ok: true, added, count: added.length };
    }

    case 'removeImported': {
      const result = removeImported(cfg, body.id || body.quantId, { deleteFiles: Boolean(body.deleteFiles) });
      await resetDefaultIfMissing(currentModels(loadConfig()).map((m) => m.modelId)).catch(() => {});
      setTimeout(() => { bgSync().catch(() => {}); }, 300);
      return { ok: true, ...result };
    }

    case 'start': {
      clearManualStop();
      userPaused = false;
      patchConfig({ runtime: { pausedByUser: false } });
      const rec = await resolveStart(cfg, body);
      if (rec.familyId && rec.familyId !== 'imported' && rec.quantId) {
        const hit = currentModels(cfg).find((m) => m.familyId === rec.familyId && m.quantId === rec.quantId);
        if (hit) rec.firstGguf = hit.firstGguf;
      }
      const model = { path: rec.firstGguf || rec.path, name: `${rec.familyName || '本地'} ${rec.label || ''}`.trim(), modelId: rec.modelId, familyId: rec.familyId, quantId: rec.quantId, diskStream: Boolean(rec.diskStream), engineHint: String(rec.engineHint || '') };
      patchConfig({ runtime: { lastModelPath: model.path }, modelLastUsed: { ...(cfg.modelLastUsed || {}), ...(model.modelId ? { [model.modelId]: Date.now() } : {}) } });
      switchBusy = true;
      watchGeneration += 1;
      if (!(await waitForWatchIdle(15000))) {
        switchBusy = false;
        throw new Error('上一个模型切换仍在进行，请稍后重试');
      }
      beginGatewayMaintenance();
      let server;
      try {
        // 手动启动/换模型时也先等旧请求跑完，不能把正在生成的 llama-server 直接杀掉。
        await waitForGatewayIdle(300000);
        server = await startServer(loadConfig(), model, { ctx: body.ctx, ngl: body.ngl, alias: rec.modelId, timeoutSec: body.timeoutSec });
      } finally {
        switchBusy = false;
        endGatewayMaintenance();
      }
      const ok = server.status === 'running';
      if (ok && body.setDefault) {
        try {
          await syncProvider(loadConfig(), currentModels(loadConfig()), { baseURL: gatewayBaseURL(), force: true });
          await setDefaultModel(rec.modelId, body.reasoningEffort || 'medium');
          lastDefaultModel = rec.modelId;
        } catch { /* 留待 watcher 下一轮纠正 */ }
      }
      setTimeout(() => { bgSync().catch(() => {}); }, 500);
      return { ok, server, harness: harnessStatus() };
    }

    case 'setContext': {
      const rec = findRecord(cfg, body);
      if (!rec) {
        // 媒体模型也挂在 local-llm provider 下，但上下文窗口对它们没有意义。
        // 面板已隐藏滑块，这里再兜底，避免旧页面或外部调用把 SD-Turbo 当成文本模型。
        const media = mediaModelList(cfg).find((m) => [m.id, m.name, m.familyId].includes(String(body.modelId || '')));
        if (media) throw new Error('媒体模型没有文本上下文可设置，请切换到本地文本模型');
        throw new Error('找不到要设置上下文的模型');
      }
      let ctx = Math.floor(Number(body.ctx) || 0);
      if (!(ctx > 0)) throw new Error('上下文长度无效');
      const native = Number(rec.contextLength) || modelContextLength(rec.firstGguf || rec.path || '') || 0;
      if (native > 0) ctx = Math.min(ctx, native);
      ctx = Math.max(512, Math.min(1048576, ctx));
      const current = loadConfig();
      patchConfig({ runtime: { modelContexts: { ...(current.runtime.modelContexts || {}), [rec.modelId]: ctx } } });
      const fresh = loadConfig();
      const st = serverStatus();
      const samePath = st.modelPath && rec.firstGguf && path.resolve(st.modelPath) === path.resolve(rec.firstGguf);
      let server = st;
      if (st.status === 'running' && samePath) {
        if (!(await waitForGatewayIdle(15000))) throw new Error('当前仍在生成，等本次回答结束后再切换上下文');
        beginGatewayMaintenance();
        switchBusy = true;
        watchGeneration += 1;
        try {
          server = await restartServer(fresh, {
            path: rec.firstGguf || rec.path,
            name: `${rec.familyName || '本地'} ${rec.label || ''}`.trim(),
            modelId: rec.modelId,
            familyId: rec.familyId,
            quantId: rec.quantId,
            diskStream: Boolean(rec.diskStream),
            engineHint: String(rec.engineHint || ''),
          }, { ctx, alias: rec.modelId });
        } finally {
          switchBusy = false;
          endGatewayMaintenance();
        }
      }
      await syncProvider(fresh, currentModels(fresh), { baseURL: gatewayBaseURL(), force: true });
      return { ok: true, ctx, modelId: rec.modelId, restarted: server.status === 'running' && samePath, server: serverStatus(), harness: harnessStatus() };
    }

    case 'stop': {
      userPaused = true;
      markManualStop();
      patchConfig({ runtime: { pausedByUser: true } });
      const stopped = await stopServer();
      return { ok: true, server: serverStatus(), stopped };
    }

    case 'restart': {
      clearManualStop();
      userPaused = false;
      patchConfig({ runtime: { pausedByUser: false } });
      const rec = await resolveStart(cfg, body);
      const model = { path: rec.firstGguf || rec.path, name: `${rec.familyName || '本地'} ${rec.label || ''}`.trim(), modelId: rec.modelId, familyId: rec.familyId, quantId: rec.quantId, diskStream: Boolean(rec.diskStream), engineHint: String(rec.engineHint || '') };
      beginGatewayMaintenance();
      switchBusy = true;
      watchGeneration += 1;
      if (!(await waitForWatchIdle(15000))) {
        switchBusy = false;
        endGatewayMaintenance();
        throw new Error('上一个模型切换仍在进行，请稍后重试');
      }
      let server;
      try {
        const idle = await waitForGatewayIdle(300000);
        if (!idle) throw new Error('当前仍有本地请求在生成，重启已推迟，请稍后重试');
        server = await restartServer(loadConfig(), model, { ctx: body.ctx, ngl: body.ngl, alias: rec.modelId, timeoutSec: body.timeoutSec });
      } finally {
        switchBusy = false;
        endGatewayMaintenance();
      }
      return { ok: server.status === 'running', server };
    }

    case 'chat':
    case 'testChat': {
      const messages = body.messages || [
        { role: 'system', content: body.system || '你是运行在本机的离线助手，回答简洁、准确。' },
        { role: 'user', content: body.prompt || body.text || '你好，用一句话介绍你自己。' },
      ];
      if (body.start && serverStatus().status !== 'running') {
        const rec = await resolveStart(cfg, body);
        await startServer(loadConfig(), { path: rec.firstGguf || rec.path, name: rec.label || 'local', modelId: rec.modelId }, { alias: rec.modelId });
      }
      const result = await chat(loadConfig(), messages, {
        temperature: body.temperature,
        maxTokens: body.maxTokens,
        reasoningEffort: body.reasoningEffort || cfg.harness.reasoningEffort,
        timeoutMs: 180000,
      });
      return { ok: true, ...result };
    }

    case 'runtimeDownload': {
      assertOnline(cfg, '联网下载 llama.cpp 运行时');
      const backend = body.backend || cfg.runtime.backend || 'cpu';
      const job = await downloadRuntime(loadConfig(), backend === 'auto' ? 'cpu' : backend);
      return { ok: true, job };
    }

    case 'driverInstall': {
      const result = await installDriver(loadConfig(), body);
      return { ok: true, ...result, drivers: driverStatus(loadConfig()) };
    }

    case 'driverStatus':
      return { ok: true, drivers: driverStatus(loadConfig()) };

    case 'runtimePath':
      if (body.path) {
        const next = patchConfig({ runtime: { path: String(body.path) } });
        return { ok: true, config: publicConfig(next), runtime: detectRuntime(next, true) };
      }
      throw new Error('缺少 path');

    case 'diskPath': {
      const next = patchConfig({ runtime: { diskinferPath: String(body.path || '') } });
      return { ok: true, config: publicConfig(next), disk: detectDiskinfer(next, true) };
    }

    case 'setEngine': {
      const engine = normalizeEngine(body.engine);
      const next = patchConfig({ runtime: { engine } });
      const server = serverStatus();
      return {
        ok: true,
        engine,
        engineLabel: engineLabel(engine),
        config: publicConfig(next),
        disk: detectDiskinfer(next, true),
        server,
        restartRequired: server.status === 'running',
      };
    }

    case 'openFolder':
      return openFolder(body.path || cfg.modelsDir);

    case 'pickDirectory':
      return pickDirectory();

    case 'pickFile':
      return pickFileDialog();

    case 'addCustom': {
      const repo = String(body.repo || '').trim();
      if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) throw new Error('仓库格式应为 作者/仓库，例如 unsloth/Qwen3.5-9B-GGUF');
      const list = Array.isArray(cfg.customModels) ? cfg.customModels.slice() : [];
      const item = {
        id: String(body.id || repo.replace(/[^a-zA-Z0-9]/g, '-')).toLowerCase(),
        name: body.name || repo.split('/').pop(),
        repo,
        sourceRepo: body.sourceRepo || repo,
        quant: body.quant || '',
        quantLabel: body.quantLabel || body.quant || '',
        match: body.match || body.quant || '',
        gb: Number(body.gb) || 0,
        bits: Number(body.bits) || 4,
        params: body.params || '—',
        paramsB: Number(body.paramsB) || 7,
        mode: body.mode || 'dense',
      };
      const idx = list.findIndex((x) => x.id === item.id);
      if (idx >= 0) list[idx] = { ...list[idx], ...item };
      else list.push(item);
      const next = patchConfig({ customModels: list });
      return { ok: true, customModels: list, families: families(next) };
    }

    case 'removeCustom': {
      const list = (cfg.customModels || []).filter((x) => x.id !== body.id);
      const next = patchConfig({ customModels: list });
      return { ok: true, customModels: list, families: families(next) };
    }

    case 'refreshCatalog': {
      assertOnline(cfg, '联网刷新模型目录');
      const result = await discoverCatalog({ force: Boolean(body.force) });
      return { ok: true, ...result, catalog: { updatedAt: result.updatedAt, discoveredCount: result.totalCached } };
    }

    case 'harnessSync': {
      const models = currentModels(cfg);
      const r = await syncProvider(cfg, models, { baseURL: gatewayBaseURL(), force: Boolean(body.force) });
      return { ok: true, ...r, harness: harnessStatus() };
    }

    case 'compactionDebug':
      return { ok: true, compaction: compactionDebug(), history: compactLogList(20) };

    case 'compactLog':
      return { ok: true, rows: compactLogList(Number(body.limit) || 20) };

    case 'addPin': {
      const text = String(body.text || '').trim().slice(0, 2000);
      if (!text) return { ok: false, error: '钉住内容不能为空' };
      const pins = (Array.isArray(cfg.pins) ? cfg.pins.slice() : [])
        .concat([{ id: 'pin-' + crypto.randomBytes(4).toString('hex'), text, createdAt: Date.now() }]).slice(-30);
      patchConfig({ pins });
      return { ok: true, pins };
    }

    case 'removePin': {
      const pins = (Array.isArray(cfg.pins) ? cfg.pins : []).filter((p) => p && p.id !== body.id);
      patchConfig({ pins });
      return { ok: true, pins };
    }

    case 'setMemory': {
      const enabled = body.enabled === undefined ? Boolean(cfg.memory?.enabled) : Boolean(body.enabled);
      const facts = body.facts === undefined
        ? (Array.isArray(cfg.memory?.facts) ? cfg.memory.facts : [])
        : (Array.isArray(body.facts) ? body.facts : []).map((f) => ({ text: String(f.text || f).slice(0, 500), at: Date.now() })).slice(0, 50);
      patchConfig({ memory: { enabled, facts } });
      return { ok: true, memory: { enabled, facts } };
    }

    case 'clearMemory':
      patchConfig({ memory: { enabled: Boolean(cfg.memory?.enabled), facts: [] } });
      return { ok: true };

    case 'setDefault': {
      const models = currentModels(cfg);
      const rec = findRecord(cfg, body);
      if (!rec) throw new Error('找不到要设为默认的模型');
      if (!models.some((m) => m.modelId === rec.modelId)) throw new Error('模型还没有下载/导入，不能设为默认');
      await syncProvider(cfg, models, { baseURL: gatewayBaseURL(), force: true });
      const result = await switchDefaultModel(cfg, rec, body.reasoningEffort || cfg.harness.reasoningEffort);
      return { ok: true, ...result, harness: harnessStatus() };
    }

    case 'restoreDefault': {
      const result = await restoreDefaultModel();
      return { ok: true, ...result, harness: harnessStatus() };
    }

    case 'gatewayRestart': {
      await stopGateway();
      await restartGateway(loadConfig());
      setTimeout(() => { bgSync().catch(() => {}); }, 200);
      return { ok: true, gateway: gatewayStatus() };
    }

    case 'apiServiceStart': {
      patchConfig({ apiService: { enabled: true, lastError: '' } });
      const st = await restartApiService(loadConfig());
      return { ok: true, apiService: st };
    }

    case 'apiServiceStop': {
      patchConfig({ apiService: { enabled: false } });
      stopApiService();
      return { ok: true, apiService: apiServiceStatus() };
    }

    case 'apiServiceRestart': {
      const st = await restartApiService(loadConfig());
      return { ok: true, apiService: st };
    }

    case 'apiServiceKey':
      return { ok: true, key: apiServiceKey() };

    case 'apiServiceNewKey': {
      const key = newApiServiceKey();
      await restartApiService(loadConfig());
      return { ok: true, key, apiService: apiServiceStatus() };
    }

    case 'apiServiceKeys':
      return { ok: true, keys: keyStats(loadConfig()) };

    case 'apiServiceCreateKey': {
      const made = createApiServiceKey({
        name: body.name, scopes: body.scopes, models: body.models,
        quota: body.quota, expiresAt: body.expiresAt, expiresInDays: body.expiresInDays,
      });
      await restartApiService(loadConfig());
      return { ok: true, key: made.key, entry: made.entry, apiService: apiServiceStatus() };
    }

    case 'apiServiceRevokeKey': {
      const count = revokeApiServiceKey(String(body.id || ''));
      await restartApiService(loadConfig());
      return { ok: true, remaining: count, apiService: apiServiceStatus() };
    }

    case 'apiServiceRotateKey': {
      const made = rotateApiServiceKey(String(body.id || ''), Number(body.graceHours) || 24);
      await restartApiService(loadConfig());
      return { ok: true, ...made, apiService: apiServiceStatus() };
    }

    case 'apiServiceLogs':
      return { ok: true, logs: apiRequestLogs(Number(body.limit) || 100), audit: auditList(Number(body.limit) || 50) };

    case 'apiServiceHttps': {
      const want = body.enabled !== false;
      if (want) {
        const cert = ensureApiCertificate(loadConfig());
        if (!cert.ok) throw new Error(cert.error || '证书生成失败');
        patchConfig({ apiService: { https: true, httpsCert: cert.pfx, httpsKey: cert.pass } });
      } else {
        patchConfig({ apiService: { https: false } });
      }
      const st = await restartApiService(loadConfig());
      return { ok: true, apiService: st };
    }

    case 'apiServiceSelfTest': {
      const st = apiServiceStatus();
      return { ok: true, localURL: st.localURL, baseURL: st.baseURL, port: st.port, running: st.running, reachable: st.running };
    }

    case 'modelHealth': {
      const rec = findRecord(loadConfig(), body);
      if (!rec) throw new Error('找不到模型');
      const file = rec.firstGguf || rec.path;
      let exists = false;
      let magic = '';
      let bytes = 0;
      try {
        const st = fs.statSync(file);
        exists = st.isFile();
        bytes = st.size;
        const fd = fs.openSync(file, 'r');
        const b = Buffer.alloc(4);
        fs.readSync(fd, b, 0, 4, 0);
        fs.closeSync(fd);
        magic = b.toString('ascii');
      } catch { /* ignore */ }
      let meta = null;
      try { meta = readModelMeta(file); } catch { /* ignore */ }
      return {
        ok: true,
        health: {
          modelId: rec.modelId,
          name: `${rec.familyName || ''} ${rec.label || ''}`.trim(),
          file, exists, magic, bytes, gguf: magic === 'GGUF',
          contextLength: Number(meta?.contextLength) || Number(rec.contextLength) || 0,
          architecture: meta?.architecture || '',
          shards: Array.isArray(rec.files) ? rec.files.length : 1,
          warnings: [
            !exists ? '文件不存在' : '',
            exists && magic !== 'GGUF' ? '文件头不是 GGUF' : '',
            !meta?.contextLength ? '读不到 context_length' : '',
          ].filter(Boolean),
        },
      };
    }

    case 'labPatch': {
      const patch = body.patch && typeof body.patch === 'object' ? body.patch : {};
      patchConfig(patch);
      return { ok: true, config: publicConfig(loadConfig()) };
    }

    case 'labStatus': {
      const s = await snapshot();
      return { ok: true, lab: s.lab, apiService: s.apiService, gateway: s.gateway, server: s.server };
    }

    case 'benchRun': {
      const result = await runBench(loadConfig(), body);
      return { ok: true, bench: result };
    }

    case 'benchCompare': {
      const ids = (Array.isArray(body.modelIds) ? body.modelIds : []).map(String).filter(Boolean).slice(0, 5);
      if (ids.length < 2) throw new Error('对比跑分至少需要 2 个模型');
      const original = serverStatus().modelId || '';
      const rows = [];
      for (const modelId of ids) {
        try {
          await action({ action: 'start', modelId, timeoutSec: body.timeoutSec || 180 });
          const bench = await runBench(loadConfig(), { prompts: body.prompts, maxTokens: body.maxTokens || 128 });
          rows.push({ modelId, ok: true, avgTokensPerSec: bench.avgTokensPerSec, avgLatencyMs: bench.avgLatencyMs, totalMs: bench.totalMs, okCount: bench.ok, prompts: bench.prompts });
        } catch (e) {
          rows.push({ modelId, ok: false, error: String(e?.message || e) });
        }
      }
      if (original) {
        try { await action({ action: 'start', modelId: original }); } catch { /* 恢复失败不覆盖结果 */ }
      }
      const best = rows.filter((r) => r.ok).sort((a, b) => b.avgTokensPerSec - a.avgTokensPerSec)[0] || null;
      return { ok: true, compare: { at: new Date().toISOString(), rows, best: best?.modelId || '' } };
    }

    case 'benchList':
      return { ok: true, history: benchHistory(20) };

    case 'specSave': {
      const row = body.row && typeof body.row === 'object' ? body.row : {};
      if (!row.key) throw new Error('实测结论需要 key');
      return { ok: true, specBench: saveSpecBench(row) };
    }

    case 'healthReport': {
      const report = await healthReport(loadConfig(), { skipBench: Boolean(body.skipBench), force: Boolean(body.force) });
      return { ok: true, report };
    }

    case 'cardCreate': {
      const bench = body.bench || (await runBench(loadConfig(), body));
      const hw = body.hardware || (await detect({ force: false, modelsDir: loadConfig().modelsDir }));
      const card = writeCardFile(bench, hw, VERSION);
      return { ok: true, card: { file: card.file, name: card.name, svg: card.svg }, bench };
    }

    case 'costEstimate':
      return { ok: true, cost: costEstimate({ hours: body.hours, hardware: await detect({ force: false, modelsDir: loadConfig().modelsDir }) }) };

    case 'ragBuild':
      return { ok: true, rag: buildRagIndex({ dir: body.dir, maxFiles: body.maxFiles }) };

    case 'ragQuery':
      return { ok: true, query: String(body.query || ''), hits: retrieve(String(body.query || ''), body.k || 4), status: ragStatus() };

    case 'ragClear':
      return { ok: true, rag: clearRagIndex() };

    case 'repoMap': {
      const root = String(body.dir || loadConfig().repomap?.dir || '').trim();
      if (!root) throw new Error('Repo Map 需要目录');
      return { ok: true, map: buildRepoMap(root, { maxFiles: body.maxFiles }) };
    }

    case 'quantizeStart':
      return { ok: true, quantize: startQuantize(body) };

    case 'quantizeCancel':
      return { ok: true, quantize: cancelQuantize() };

    case 'quantizeStatus':
      return { ok: true, quantize: quantizeStatus() };

    case 'kvStatus':
      return { ok: true, kv: kvSlotsStatus() };

    case 'apiUsage':
      return { ok: true, usage: usageBoard() };

    case 'kvRestore':
      return { ok: true, kv: await restoreKvSlotManual(body.name, body.modelId) };

    case 'kvClear':
      return { ok: true, kv: clearKvSlots() };

    case 'ggufStatus':
      return { ok: true, gguf: ggufStatus() };

    case 'ggufSplit':
      return { ok: true, gguf: splitGguf(body) };

    case 'ggufMerge':
      return { ok: true, gguf: mergeGguf(body) };

    case 'ggufCancel':
      return { ok: true, gguf: cancelGguf() };

    case 'replayList':
      return { ok: true, replay: listReplay(30) };

    case 'replayGet':
      return { ok: true, replay: getReplay(body.id) };

    case 'replayRun':
      return { ok: true, replay: await replayRequest(body.id, gatewayBaseURL()) };

    case 'replayCompare':
      return { ok: true, compare: await compareReplay(body.a, body.b, gatewayBaseURL()) };

    case 'mediaQueueAdd':
      return { ok: true, queue: enqueueMedia(loadConfig(), body.body || body) };

    case 'mediaQueueClear':
      return { ok: true, queue: clearMediaQueue() };

    case 'mediaQueueCancel': {
      const q = cancelMedia(body.id);
      if (q.cancelling) cancelMediaGeneration();
      return { ok: true, queue: q };
    }

    case 'mediaQueueStatus':
      return { ok: true, queue: mediaQueueStatus() };

    case 'mediaQueueResume':
      return { ok: true, queue: resumeMediaQueue() };

    case 'mediaGallery':
      return { ok: true, gallery: mediaGallery({ kind: body.kind, query: body.query, favorite: body.favorite }) };

    case 'mediaFavorite':
      return { ok: true, favorite: setMediaFavorite(body.name, Boolean(body.favorite)) };

    case 'mediaDelete':
      return { ok: true, deleted: deleteMediaOutput(body.name) };

    case 'drillRun':
      return { ok: true, drill: await runToolDrill(loadConfig(), body) };

    case 'audioStatus':
      return { ok: true, audio: audioStatus(loadConfig()) };

    case 'audioTranscribe':
      return { ok: true, transcript: await transcribe(body.file, body) };

    case 'audioTts':
      return { ok: true, tts: await tts(body.text, body) };

    case 'audioShift':
      return { ok: true, srt: shiftSrt(body.file, Number(body.offsetMs) || 0, Number(body.ratio) || 1) };

    case 'externalScan':
      return { ok: true, external: scanExternal() };

    case 'externalImport':
      return { ok: true, imported: importExternal(body.entries || []) };

    case 'modelSettingsSet': {
      const id = String(body.modelId || '').trim();
      if (!id) throw new Error('modelSettingsSet 需要 modelId');
      const patch = {};
      for (const k of ['ctx', 'threads', 'ngl', 'kvCache', 'maxOutput', 'leanMaxOutput']) {
        if (body[k] !== undefined && body[k] !== '') patch[k] = Number(body[k]);
      }
      const all = { ...(loadConfig().runtime?.modelSettings || {}), [id]: patch };
      patchConfig({ runtime: { modelSettings: all } });
      return { ok: true, modelId: id, settings: all[id] };
    }

    case 'modelSettingsClear': {
      const all = { ...(loadConfig().runtime?.modelSettings || {}) };
      delete all[String(body.modelId || '')];
      patchConfig({ runtime: { modelSettings: all } });
      return { ok: true, modelSettings: all };
    }

    case 'privacySnapshot': {
      const zones = zonesFromConfig(cfg);
      return {
        ok: true,
        usage: scanZones(zones),
        policy: {
          telemetry: telemetryPolicy(cfg),
          offline: cfg.privacy?.offlineOnly === true || cfg.supply?.offlineOnly === true,
          minor: minorPolicy(cfg),
          retention: retentionPolicies(cfg),
          cacheKeepRecentHours: Number(cfg.privacy?.cacheKeepRecentHours) || 0,
          privacyMode: privacyModePolicy(cfg),
          aiMark: cfg.privacy?.aiMark !== false,
          networkGuard: cfg.privacy?.networkGuard === true,
          networkWhitelist: Array.isArray(cfg.privacy?.networkWhitelist) ? cfg.privacy.networkWhitelist : [],
        },
        posture: {
          lan: lanSafety(cfg),
          bodyLimitBytes: bodyLimitBytes(cfg),
          readOnly: cfg.lab?.readOnly === true,
          privilege: privilegeInfo(),
        },
        statement: privacyStatement(),
        netAudit: networkAudit(30),
        audit: auditList(50),
        inventoryBytes: buildInventory(zones, { maxEntries: 20000 }).totalBytes,
      };
    }

    case 'privacyCleanCache': {
      const targets = cacheCleanTargets(zonesFromConfig(cfg));
      // keepRecentMs 以前是死参数：调用方不传，永远全删。现在从配置/请求读取小时数。
      const hours = Math.max(0, Math.min(720, Number(body.keepRecentHours ?? cfg.privacy?.cacheKeepRecentHours) || 0));
      const result = cleanCache(targets, { dryRun: body.dryRun === true, keepRecentMs: hours * 3600000 });
      if (!body.dryRun) audit('privacy.cache_clean', { files: result.removedFiles, bytes: result.removedBytes, errors: result.errors.length });
      return { ok: true, ...result };
    }

    case 'privacyInventory': {
      const inventory = buildInventory(zonesFromConfig(cfg));
      if (body.save !== true) return { ok: true, ...inventory };
      const dir = path.join(DATA_DIR, 'exports');
      ensureDir(dir);
      const file = path.join(dir, `inventory-${new Date().toISOString().slice(0, 10)}.json`);
      writeJsonAtomicSync(file, inventory);
      audit('privacy.inventory_export', { file: path.basename(file), bytes: inventory.totalBytes });
      return { ok: true, ...inventory, file };
    }

    case 'privacyBackup': {
      const passphrase = String(body.passphrase || '');
      if (passphrase.length < 4) throw new Error('备份口令至少 4 位');
      const models = currentModels(cfg).map((m) => ({ id: m.modelId, name: m.name || m.modelId, path: m.firstGguf || '', quant: m.quantId || '' }));
      const bundle = createBackupBundle({ config: publicConfig(cfg), audit: auditList(1000), compactLog: compactLogList(200), models }, passphrase);
      const dir = path.join(DATA_DIR, 'backups');
      ensureDir(dir);
      const file = path.join(dir, `backup-${new Date().toISOString().replace(/[:.]/g, '-')}.dslbackup`);
      writeJsonAtomicSync(file, bundle);
      patchConfig({ privacy: { lastBackupAt: new Date().toISOString() } });
      audit('privacy.backup', { file: path.basename(file), bytes: fs.statSync(file).size });
      return { ok: true, file, manifest: bundle.manifest };
    }

    case 'privacyRestore': {
      const file = path.resolve(String(body.file || ''));
      if (!file.startsWith(path.resolve(DATA_DIR) + path.sep)) throw new Error('只允许恢复数据目录 backups 下的备份');
      const bundle = JSON.parse(fs.readFileSync(file, 'utf8'));
      const payload = restoreBackupBundle(bundle, String(body.passphrase || ''));
      return { ok: true, payload, note: '恢复只返回内容预览；写回配置需手动确认' };
    }

    case 'privacyMigrate': {
      const bundle = migrationBundle({ config: publicConfig(cfg), models: currentModels(cfg).map((m) => ({ id: m.modelId, path: m.firstGguf || '', quant: m.quantId || '' })) });
      if (body.save !== true) return { ok: true, bundle };
      const dir = path.join(DATA_DIR, 'exports');
      ensureDir(dir);
      const file = path.join(dir, `migration-${new Date().toISOString().slice(0, 10)}.json`);
      writeJsonAtomicSync(file, bundle);
      return { ok: true, bundle, file };
    }

    case 'privacyAudit': {
      const rows = auditList(Math.min(500, Number(body.limit) || 100));
      if (body.format === 'csv') {
        const dir = path.join(DATA_DIR, 'exports');
        ensureDir(dir);
        const file = path.join(dir, `audit-${Date.now()}.csv`);
        fs.writeFileSync(file, auditCsv(rows), 'utf8');
        return { ok: true, file, rows: rows.length };
      }
      return { ok: true, rows };
    }

    case 'privacyNetAudit':
      return { ok: true, rows: networkAudit(Math.min(500, Number(body.limit) || 100)) };

    case 'privacyCheckHost': {
      const result = checkOutbound(body.url || '', cfg);
      return { ok: true, ...result };
    }

    case 'privacyHarden': {
      const result = hardenPermissions(DATA_DIR, 'dir');
      audit('privacy.harden', { ok: result.ok, mode: result.mode, skipped: result.skipped });
      return { ok: true, ...result, path: DATA_DIR };
    }

    case 'privacyRetentionApply': {
      const policies = retentionPolicies(cfg);
      const files = [];
      for (const zone of zonesFromConfig(cfg)) {
        if (!['logs', 'media'].includes(zone.id)) continue;
        const days = policies[zone.id === 'logs' ? 'logs' : 'media'];
        if (!days) continue;
        for (const root of (Array.isArray(zone.paths) ? zone.paths : [zone.paths]).filter(Boolean)) {
          const stack = [root];
          while (stack.length) {
            const dir = stack.pop();
            let entries = [];
            try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
            for (const ent of entries) {
              const full = path.join(dir, ent.name);
              if (ent.isDirectory()) stack.push(full);
              else if (ent.isFile()) {
                try { files.push({ path: full, mtimeMs: fs.statSync(full).mtimeMs, kind: zone.id }); } catch { /* ignore */ }
              }
            }
          }
        }
      }
      const expired = [];
      for (const kind of ['logs', 'media']) {
        expired.push(...retentionPlan(files.filter((f) => f.kind === kind), { days: policies[kind] }));
      }
      let removed = 0;
      if (body.dryRun !== true) {
        for (const f of expired) { try { fs.unlinkSync(f.path); removed += 1; } catch { /* ignore */ } }
        audit('privacy.retention_apply', { candidates: expired.length, removed });
      }
      return { ok: true, dryRun: body.dryRun === true, candidates: expired.length, removed, paths: expired.slice(0, 100).map((f) => f.path) };
    }

    case 'privacyThirdParty':
      return { ok: true, markdown: thirdPartyNoticesMarkdown(), items: thirdPartyNotices() };

    case 'licenseInfo': {
      const rec = currentModels(cfg).find((m) => m.modelId === body.modelId || m.quantId === body.modelId);
      return { ok: true, info: licenseInfo(rec || body.entry || {}), prompt: commercialPrompt(rec || body.entry || {}, cfg) };
    }

    case 'licensePromptSkip': {
      const id = String(body.id || '').trim();
      if (!id) throw new Error('缺少模型 id');
      const list = new Set([...(cfg.privacy?.licensePromptSkip || []), id]);
      patchConfig({ privacy: { licensePromptSkip: [...list].slice(-200) } });
      return { ok: true, skipped: [...list] };
    }

    case 'confirmPhrase':
      return { ok: true, phrase: confirmPhrase(String(body.verb || 'delete'), String(body.name || '')) };

    case 'secureErase': {
      const target = path.resolve(String(body.path || ''));
      const allowedRoots = zonesFromConfig(cfg).filter((z) => ['media', 'logs', 'cache'].includes(z.id)).flatMap((z) => (Array.isArray(z.paths) ? z.paths : [z.paths])).filter(Boolean).map((p) => path.resolve(p));
      if (!allowedRoots.some((root) => target === root || target.startsWith(root + path.sep))) throw new Error('只允许擦除生成物 / 日志 / 缓存目录内的文件');
      if (!confirmMatches(String(body.verb || 'delete'), path.basename(target), body.confirm)) {
        throw Object.assign(new Error(`确认词不匹配；请输入：${confirmPhrase(String(body.verb || 'delete'), path.basename(target))}`), { code: 'CONFIRM_REQUIRED', phrase: confirmPhrase(String(body.verb || 'delete'), path.basename(target)) });
      }
      const result = await secureErase(target, { overwrite: body.overwrite === true });
      audit('privacy.secure_erase', { file: path.basename(target), bytes: result.bytes, overwritten: result.overwritten });
      return { ok: true, ...result };
    }

    case 'securityPosture': {
      return {
        ok: true,
        lan: lanSafety(cfg),
        privilege: privilegeInfo(),
        uac: uacAdvice(false),
        bodyLimitBytes: bodyLimitBytes(cfg),
        readOnly: cfg.lab?.readOnly === true,
        privacyMode: privacyModePolicy(cfg),
        sandbox: toolSandboxPolicy(cfg),
        checks: {
          spawn: checkSpawn('llama-server', ['--version']),
          sandboxSample: checkToolPath(path.join(DATA_DIR, 'sample.txt'), toolSandboxPolicy(cfg)),
        },
      };
    }

    case 'diagnostics': {
      const s = await snapshot();
      return buildDiagnostics(s);
    }

    case 'apiQuota': {
      patchConfig({ apiService: { dailyQuota: Math.max(0, Math.floor(Number(body.dailyQuota) || 0)) } });
      return { ok: true, apiService: apiServiceStatus() };
    }

    case 'serverLogs':
      return { ok: true, logs: serverStatus().logTail || [], logFile: serverStatus().logFile || '' };

    case 'configFile':
      return { ok: true, path: configPath(), dataDir: DATA_DIR };

    default:
      throw new Error('未知操作：' + (type || '(空)'));
  }
}

export { VERSION };

// 模块加载即开始监听；boot() 可能因为已有实例/HMR 不再执行，不能只依赖 boot。
startModelWatcher();
startDownloadSchedule(loadConfig);







