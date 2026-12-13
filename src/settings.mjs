// 配置存储：~/.dsh/local-llm/config.json
// 只放"用户偏好 + 路径 + 端口 + 已导入模型条目"这类可热改的东西；
// 大文件（模型、运行时、日志、模型库缓存）另有自己的文件。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const DATA_DIR = process.env.LOCAL_LLM_HOME
  ? path.resolve(process.env.LOCAL_LLM_HOME)
  : path.join(os.homedir(), '.dsh', 'local-llm');

export const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
export const CONFIG_BACKUP_FILE = CONFIG_FILE + '.bak';
export const CATALOG_FILE = path.join(DATA_DIR, 'catalog-cache.json');
export const MODELS_DEFAULT = defaultModelsDir();

// 最近一次配置恢复的摘要，snapshot 只读展示；不写进配置，避免把诊断字段污染成用户设置。
let lastConfigRecovery = null;
export function configRecoveryStatus() {
  return lastConfigRecovery;
}

function parseJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function validConfigFile(file) {
  try {
    const raw = parseJsonFile(file);
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  } catch {
    return null;
  }
}

function backupConfigIfValid() {
  // 只备份“当前文件能解析”的版本；损坏文件不能覆盖上一份好备份。
  const current = validConfigFile(CONFIG_FILE);
  if (!current) return false;
  try {
    writeFileAtomicSync(CONFIG_BACKUP_FILE, JSON.stringify(current, null, 2));
    return true;
  } catch {
    return false;
  }
}

function quarantineConfig(reason) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = `${CONFIG_FILE}.corrupt-${stamp}`;
  try {
    fs.renameSync(CONFIG_FILE, target);
    return target;
  } catch {
    try {
      fs.copyFileSync(CONFIG_FILE, target);
      return target;
    } catch {
      return '';
    }
  }
}

function defaultModelsDir() {
  if (process.platform === 'win32') {
    // 先挑可用空间最大的固定盘，避免默认塞进系统盘。
    const roots = [];
    for (const letter of ['D', 'E', 'F', 'C']) {
      const root = letter + ':\\';
      try {
        if (!fs.existsSync(root)) continue;
        const st = fs.statfsSync(root);
        const free = Number(st.bavail) * Number(st.bsize);
        roots.push({ root, free });
      } catch {
        /* ignore */
      }
    }
    roots.sort((a, b) => b.free - a.free);
    if (roots.length) return path.join(roots[0].root, 'llama-models');
  }
  return path.join(os.homedir(), 'llama-models');
}

export function newApiKey(prefix = 'llm') {
  return prefix + '-' + crypto.randomBytes(16).toString('hex');
}

function hashApiKey(raw, salt) {
  return crypto.createHash('sha256').update(String(salt || '') + String(raw || '')).digest('hex');
}

function maskApiKey(raw) {
  const s = String(raw || '');
  return s ? s.slice(0, 3) + '••••' + s.slice(-4) : '';
}

function apiKeyEntry(raw, name = '迁移 Key') {
  const salt = crypto.randomBytes(16).toString('hex');
  return {
    id: 'key-' + crypto.randomBytes(3).toString('hex'),
    name,
    hash: hashApiKey(raw, salt),
    salt,
    prefix: String(raw).slice(0, 8),
    mask: maskApiKey(raw),
    scopes: ['chat', 'images', 'audio', 'admin'],
    quota: 0,
    enabled: true,
    createdAt: new Date().toISOString(),
  };
}

function randomKey() {
  return newApiKey('llm');
}

export function defaults() {
  return {
    version: 2,
    enabled: true,
    modelsDir: MODELS_DEFAULT,
    extraModelDirs: [],
    source: 'auto',
    hfToken: '',
    proxy: '',
    download: {
      concurrency: 3,
      dir: '',
      maxMBps: 0,
      nightUnlimited: false,
      schedule: { enabled: false, start: '22:00', end: '08:00' },
    },
    pins: [],
    memory: { enabled: false, facts: [] },
    compact: { strategy: 'trim' },
    modelAliases: {},
    favorites: [],
    modelNotes: {},
    modelLastUsed: {},
    runtime: {
      // llamacpp=常规 llama-server；diskinfer=磁盘流式引擎（权重留硬盘、arena 换入换出）；
      // stratum=分层 GGUF（按张量重要性分到显存/内存/磁盘，OpenAI 兼容服务）。
      engine: 'llamacpp',
      path: '',
      // 留空时自动找插件内置 assets/runtime/diskinfer，再找桌面版 diskinfer-desktop。
      diskinferPath: '',
      // 留空时自动找插件内置 assets/runtime/stratum、C:\sb 构建目录或环境变量。
      stratumPath: '',
      // 0=按模型体积自动（约 10%，512MB 起）；>=64 为固定 MiB。
      diskArenaMiB: 0,
      // MoE 专家快路径：只读 router 选中的专家，Qwen4-35B-A3B 必须开。
      diskMoe: true,
      // 磁盘流式默认 64K：Qwen4 的 KV 不随上下文线性涨，但 16GB 机器仍不宜 1M。
      diskMaxCtx: 65536,
      backend: 'auto',
      version: '',
      port: 18080,
      ctx: 1048576,
      modelContexts: {},
      // 按模型覆盖参数：{ [modelId]: { ctx, threads, ngl, kvCache } }。
      modelSettings: {},
      threads: 0,
      threadsBatch: 0,
      ngl: -1,
      tiered: true,
      // auto：没显式 ngl/ctx 时启用 llama.cpp --fit；on/off 可强制。
      fit: 'auto',
      // --fit 允许的最小上下文；默认 4096，避免小显存把窗口压到不可用。
      fitCtx: 4096,
      // 可选：每设备保留多少 MiB，逗号分隔，例如 "1024"。
      fitTarget: '',
      extraArgs: '',
      autoStart: false,
      pausedByUser: false,
      flashAttn: 'auto',
      kvCache: 'auto',
      batch: 1024,
      ubatch: 512,
      mmap: true,
      mlock: false,
      // W2-D2：auto 按显存分档（≥12GB→4、≥8GB→2、其余 1）；manual 用下面的 parallel。
      parallelMode: 'auto',
      parallel: 1,
      // W2-D3：auto 只对 Spark 等滑窗模型开 8 个 --ctx-checkpoints；manual 用下面的 0–64。
      ctxCheckpointsMode: 'auto',
      ctxCheckpoints: 8,
      cacheReuse: 256,
      cacheRam: 512,
      // Stratum 前缀 KV 复用在上下文变短后会报 inconsistent sequence positions，
      // 默认关闭保证能连续对话；需要极致速度时再显式打开。
      stratumCache: false,
      // 投机解码：Qwen3.8-2B 可用 Qwen3.5-0.8B 当草稿，但本机 4 核 CPU 实测
      // 8.9 → 8.5 tok/s，收益为负；默认关闭，只保留手动开关。
      speculative: false,
      // off | draft-simple | ngram-mod | auto；auto 跟随 speculative 开关。
      // 没有这一项时，旧版只挂草稿模型不挂 --spec-type，实际不会解码。
      specType: 'auto',
      // W2-D4：ngram-mod 的默认阈值与 llama.cpp 一致（48/64/24）。
      // 它是“长重复文本”档：普通对话不会命中，只在重复前缀足够长时才出草稿。
      ngramMin: 48,
      ngramMax: 64,
      ngramMatch: 24,
      draftModel: '',
      draftMax: 8,
      draftMin: 2,
      warmup: true,
      reasoningEffort: 'default',
      timeoutSec: 600,
      // GPU 初始化 OOM 时自动退回 CPU；不会把整个模型切换卡死。
      autoCpuFallback: true,
    },
    apiService: {
      // 给局域网里的手机 / 另一台电脑用；默认关闭，需要手动开启。
      enabled: false,
      allowLan: true,
      port: 18082,
      actualPort: 0,
      requireKey: true,
      apiKey: '',
      keys: [],
      keyMask: '',
      keyId: '',
      cors: '*',
      corsAllowlist: '',
      // 0 = 不限额；>0 时按天/月统计外部 API 请求，超限返回 429。
      dailyQuota: 0,
      monthlyQuota: 0,
      ratePerSec: 0,
      rateBurst: 0,
      maxConcurrent: 2,
      maxBodyMB: 32,
      requestTimeoutSec: 0,
      firstByteTimeoutSec: 120,
      ipWhitelist: '',
      modelWhitelist: [],
      https: false,
      httpsCert: '',
      httpsKey: '',
      logRetention: 200,
      idempotencyTtlSec: 600,
      hmacEnabled: false,
      hmacSecret: '',
      lastError: '',
    },
    // 2.0 实验室：所有开关默认保守，未验证的能力不自动改主链路。
    lab: {
      hotPoolSize: 2,
      kvDisk: true,
      kvDiskDir: '',
      kvDiskCapGB: 2,
      fairness: true,
      queueLimit: 8,
      replay: true,
      specAutoPair: true,
      degradation: 'auto',
      cpuTdpW: 0,
      electricityPrice: 0.55,
      cloudPricePer1k: 0.002,
      readOnly: false,
      wizardDone: false,
    },
    // 1000 点 A10：隐私与数据治理。所有开关默认保守：不联网、不遥测、不加密、不设保留期。
    privacy: {
      sensitiveWords: '',
      sensitiveFilter: false,
      telemetry: false,
      telemetryConsentAt: '',
      encryptLocal: false,
      offlineOnly: false,
      networkGuard: false,
      networkWhitelist: [],
      minorMode: false,
      aiMark: true,
      privacyMode: false,
      // 清理缓存时保留最近 N 小时的文件；0 表示全清。之前 keepRecentMs 没有配置入口，
      // 调用方也不传，等于死参数（BUG-11）。
      cacheKeepRecentHours: 0,
      retention: { logs: 0, media: 0, sessions: 0 },
      licensePromptSkip: [],
      lastBackupAt: '',
    },
    rag: {
      dir: '',
      k: 4,
      maxChars: 2400,
      autoInject: true,
    },
    repomap: {
      dir: '',
      enabled: false,
      maxChars: 1800,
    },
    audio: {
      whisperExe: '',
      whisperModel: '',
      piperExe: '',
      piperModel: '',
      ffmpegExe: '',
    },
    // 自更新 Ed25519 公钥；为空时回退旧版“只校验 sha256”。
    selfUpdate: {
      publicKey: '',
    },
    media: {
      // 生图/生视频权重由插件自己管理：默认落在数据目录 media/models。
      enabled: true,
      modelsDir: '',
      // 可选的 ffmpeg 绝对路径；为空时自动从 PATH / media/runtime/ffmpeg 查找。
      ffmpegPath: '',
      // 可选：固定 ffmpeg 包的 sha256；为空时只校验下载完整性（解压后能找到 ffmpeg.exe）。
      ffmpegSha256: '',
      // 云端媒体 API：默认关闭。地址要填到 /v1（例如 https://api.openai.com/v1），
      // 模型 id 按供应商叫法填。密钥也可以放在 DSH_MEDIA_API_KEY 环境变量里，避免写进配置。
      api: {
        enabled: false,
        baseURL: '',
        apiKey: '',
        imageModel: '',
        videoModel: '',
        imageSize: '1024x1024',
        videoSize: '1280x720',
        videoSeconds: 5,
        timeoutMs: 180000,
        pollMs: 2500,
        maxWaitMs: 900000,
        editTransport: 'auto',
        videoSubmitPath: '/videos',
        videoStatusPath: '/videos/{id}',
        videoContentPath: '/videos/{id}/content',
        videoImageField: 'image',
        videoSecondsField: 'seconds',
      },
      // Tela / MiniMax-H3 本地视频运行时：外部目录，不复制引擎和模型。
      // MX 系列 / GTX 10/16 系显卡不满足 sm_80+，只能启动与看状态，不能真实出片。
      tela: {
        enabled: false,
        path: '',
        port: 8770,
        pythonPath: '',
        autoStart: true,
        preset: 'auto',
        checkpoint: '',
        pollMs: 1200,
        timeoutMs: 1800000,
      },
      lastError: '',
    },
    gateway: {
      enabled: true,
      port: 18081,
      actualPort: 0,
      // 面向大众的通用默认：不固定按字符数触发精简，按真实上下文比例判断。
      // 小于 65% 上下文时保留完整系统提示、工具目录和历史；超过才压缩。
      leanPrompt: true,
      leanPromptRatio: 0.65,
      // 0 = 关闭旧的固定字符阈值；仍保留字段兼容旧配置。
      leanThresholdChars: 0,
      // 远低于窗口时不再每轮向 llama-server 发一次 input_tokens 探测；
      // 只有估算达到 ctx 的该比例，或小窗口/估算已失真时才精确计数。
      tokenProbeRatio: 0.5,
      maxSystemChars: 1500,
      maxConversationChars: 3000,
      // D4：三段独立预算。history 是 prefill 的主要来源，32000 字 ≈ 11K token，
      // 本机实测一轮要 84 秒；默认收到 12000 字（约 4K token，20–30 秒）。
      // 需要更长历史时在配置里调大 compactHistoryChars。
      compactSystemChars: 16000,
      compactHistoryChars: 12000,
      compactToolChars: 24000,
      // 历史压缩模式：head-tail = 保头 + 删中段（system 与最早几条不动，前缀可被
      // llama.cpp 的 LCP 复用）；drop-oldest = 旧行为，只留最近几轮。
      compactHistoryMode: 'head-tail',
      compactHeadShare: 0.5,
      // 压缩/精简后是否仍主动关掉 prompt cache。默认 false：保留缓存，
      // 只有真撞上 decode 失败才在 cacheDegradeSec 秒内降级。
      cacheBypassOnCompact: false,
      cacheDegradeSec: 120,
      // 是否把模型生成的 reasoning_content 原样透传给 Harness，显示“思考”折叠块。
      showThinking: true,
      // 思考预算：给 reasoning 留多少 token；超过后强制收束，避免正文被思考吃空。
      thinkingBudget: 512,
      // 输出上限：普通请求 32768，精简/压缩请求 16384（字段实际值如下）。
      // 实际生效值以字段为准，注释只说明量级；网关还会按上下文和已用 token 再收紧。
      maxOutputTokens: 32768,
      leanMaxOutputTokens: 16384,
      // 小模型/工具乱序时走“安全文件模式”：单步输出压到 6144 token，
      // 防止 0.8B 一次 write 生成几万 token，10 分钟都看不到结尾。
      safeMaxOutputTokens: 6144,
      // fast 档（0.8B/1.7B）普通请求也收一下；大模型仍用 maxOutputTokens。
      fastMaxOutputTokens: 8192,
      // 本地单卡默认排队；W2-D2 起 auto 跟随服务端 --parallel 槽位。
      // manual 时使用 maxConcurrent 的固定值。
      maxConcurrentMode: 'auto',
      maxConcurrent: 1,
      queueTimeoutMs: 30000,
      // 小模型没有原生 tool_calls 时，允许 Harness 用文本工具桥；插件只提供
      // 紧凑目录和严格解析，工具执行仍由 Harness 完成。
      toolBridge: true,
      toolBridgeMaxChars: 8000,
      // 指定模型强制走文本工具桥：只建议小模型/小显存用户手动开启。
      // 默认留空，保留 Harness 的原生工具目录和完整功能。
      forceToolBridgeModels: [],
      // 原生工具模型只保留 top N 个最相关工具；0 = 关闭（默认，面向大众）。
      maxNativeTools: 0,
      // 上下文超过预算时主动压缩；不是等 llama.cpp 报 CTX_OVERFLOW。
      autoCompact: true,
      compactionReserveTokens: 512,
      // 结构化输出由 Harness 提供 schema；插件只做透传和失败重试一次。
      structuredRetry: true,
    },
    supply: {
      // auto：按显存/内存自动选档；quality/balanced/lean 为手动覆盖。
      profile: 'auto',
      maxVramGB: 0,
      offlineOnly: false,
      allowCpuFallback: true,
    },
    harness: {
      autoConnect: true,      providerId: 'local-llm',
      reasoningEffort: 'medium',
      lastFingerprint: '',
      lastSyncAt: '',
      lastError: '',
      prevDefault: null,
    },
    pluginUpdate: {
      // 只允许 HTTPS；留空时设置页显示“未配置更新源”，不会误报“可更新”。
      url: '',
      autoCheckHours: 12,
    },
    apiKey: randomKey(),
    customModels: [],
    importedModels: [],
    placements: {},
    catalogAutoUpdate: true,
    catalogLastCheckAt: '',
  };
}

function isObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

/** 深合并，数组整体替换（自定义模型、导入模型都是数组）。 */
export function merge(base, patch) {
  if (!isObject(patch)) return base;
  const out = Array.isArray(base) ? patch.slice() : { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (isObject(v) && isObject(out[k])) out[k] = merge(out[k], v);
    else out[k] = v;
  }
  return out;
}

export function loadConfig() {
  const d = defaults();
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(CONFIG_FILE)) {
      // 首次安装不自动生成明文 Key；用户需要时在面板点“随机生成”，明文只展示一次。
      writeConfig(d);
      return d;
    }
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    const merged = merge(d, raw);
    if (!merged.apiKey) merged.apiKey = randomKey();
    if (!isObject(merged.apiService)) merged.apiService = d.apiService;
    if (!Array.isArray(merged.apiService.keys)) merged.apiService.keys = [];
    // B9-001：旧配置里的明文 Key 在第一次读取时迁移成 salt+hash，主配置不再落明文。
    // 迁移写盘不备份旧文件，写完再用“已脱敏”的新配置覆盖 .bak，避免备份里残留明文。
    if (merged.apiService.apiKey) {
      const legacy = String(merged.apiService.apiKey);
      const entry = apiKeyEntry(legacy);
      merged.apiService.keys = [...merged.apiService.keys, entry].slice(-10);
      merged.apiService.apiKey = '';
      merged.apiService.keyMask = merged.apiService.keyMask || entry.mask;
      merged.apiService.keyId = merged.apiService.keyId || entry.id;
      writeConfig(merged, { backup: false });
      backupConfigIfValid();
    }
    if (!isObject(merged.media)) merged.media = d.media;
    // 旧配置的媒体路径/地址不再使用；只在内存里清掉，下一次写配置时自然消失。
    delete merged.media.comfyDir;
    delete merged.media.comfyUrl;
    delete merged.media.autoStart;
    delete merged.media.backend;
    if (!Array.isArray(merged.importedModels)) merged.importedModels = [];
    if (!Array.isArray(merged.extraModelDirs)) merged.extraModelDirs = [];
    if (!isObject(merged.placements)) merged.placements = {};
    // 旧默认 4096/8192 会把 Spark 等模型卡在 8K，工具定义一进来就没输出空间。
    // 新语义：ctx 是“上限”，默认 1M；滑动窗口模型按真实 KV 估算后再决定是否下调。
    if (merged.runtime && [4096, 8192, 65536].includes(Number(merged.runtime.ctx))) {
      merged.runtime.ctx = 1048576;
      writeConfig(merged);
    }
    // W2-D4：旧默认 16/32/12 是为了让短对话也命中；现在 ngram-mod 定位为
    // “仅长重复文本有效”，默认回到 llama.cpp 的 48/64/24。只迁移完全等于
    // 旧默认的三元组，用户自己改过的值不碰。
    if (merged.runtime
      && Number(merged.runtime.ngramMin) === 16
      && Number(merged.runtime.ngramMax) === 32
      && Number(merged.runtime.ngramMatch) === 12) {
      merged.runtime.ngramMin = 48;
      merged.runtime.ngramMax = 64;
      merged.runtime.ngramMatch = 24;
      writeConfig(merged);
    }
    return merged;
  } catch (e) {
    // 配置损坏时不覆盖用户文件：优先读 .bak，再退默认值；坏文件改名留证。
    const broken = quarantineConfig(e.message);
    const backup = validConfigFile(CONFIG_BACKUP_FILE);
    if (backup) {
      try {
        const recovered = merge(defaults(), backup);
        if (!recovered.apiKey) recovered.apiKey = randomKey();
        if (!isObject(recovered.apiService)) recovered.apiService = defaults().apiService;
        if (!recovered.media) recovered.media = defaults().media;
        // 直接原子写回，避免 writeConfig 把损坏文件当成“上一份好配置”再备份。
        writeJsonAtomicSync(CONFIG_FILE, recovered);
        lastConfigRecovery = {
          at: new Date().toISOString(),
          reason: String(e.message || 'JSON.parse failed').slice(0, 240),
          source: 'backup',
          brokenFile: broken,
        };
        console.warn('[local-llm] 配置损坏，已从 .bak 恢复：' + e.message);
        return recovered;
      } catch (restoreError) {
        console.warn('[local-llm] .bak 恢复失败：' + restoreError.message);
      }
    }
    lastConfigRecovery = {
      at: new Date().toISOString(),
      reason: String(e.message || 'JSON.parse failed').slice(0, 240),
      source: 'defaults',
      brokenFile: broken,
    };
    console.warn('[local-llm] 读取配置失败，使用默认值：' + e.message);
    try { writeJsonAtomicSync(CONFIG_FILE, d); } catch { /* ignore */ }
    return d;
  }
}

/** 原子写文本：同目录临时文件 + fsync + rename；崩溃/断电时不留下半截 JSON。 */
export function writeFileAtomicSync(file, text, opts = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
  fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: opts.mode ?? 0o600 });
  try {
    const fd = fs.openSync(tmp, 'r+');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } catch { /* 部分 Windows 文件系统不支持 fsync */ }
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
}

export function writeJsonAtomicSync(file, value, opts = {}) {
  writeFileAtomicSync(file, JSON.stringify(value, null, opts.space ?? 2), opts);
}

export function writeConfig(cfg, opts = {}) {
  // 先把“当前可解析的配置”留成 .bak，再原子覆盖；这是 B4-012 的恢复源。
  // 迁移脱敏时可显式关闭，避免把旧明文 Key 复制进备份。
  if (opts.backup !== false) backupConfigIfValid();
  writeJsonAtomicSync(CONFIG_FILE, cfg);
  return cfg;
}

export function patchConfig(patch) {
  const next = merge(loadConfig(), patch);
  const d = defaults();
  // 基础卫生：端口/上下文落在合理区间，路径必须是绝对路径（允许 ~ 展开）。
  if (next.runtime) {
    next.runtime.port = clampInt(next.runtime.port, 1024, 65535, 18080);
    next.runtime.ctx = clampInt(next.runtime.ctx, 512, 1048576, 1048576);
    next.runtime.threads = clampInt(next.runtime.threads, 0, 128, 0);
    next.runtime.ngl = clampInt(next.runtime.ngl, -1, 999, -1);
    next.runtime.batch = clampInt(next.runtime.batch, 32, 4096, 512);
    next.runtime.ubatch = clampInt(next.runtime.ubatch, 16, 2048, 256);
    next.runtime.parallel = clampInt(next.runtime.parallel, 1, 8, 1);
    if (!['auto', 'manual'].includes(next.runtime.parallelMode)) next.runtime.parallelMode = 'auto';
    next.runtime.ctxCheckpoints = clampInt(next.runtime.ctxCheckpoints, 0, 64, 8);
    if (!['auto', 'manual'].includes(next.runtime.ctxCheckpointsMode)) next.runtime.ctxCheckpointsMode = 'auto';
    next.runtime.timeoutSec = clampInt(next.runtime.timeoutSec, 30, 1800, 600);
    if (!['auto', 'on', 'off'].includes(next.runtime.fit)) next.runtime.fit = 'auto';
    next.runtime.fitCtx = clampInt(next.runtime.fitCtx, 1024, 131072, 4096);
    if (typeof next.runtime.fitTarget !== 'string') next.runtime.fitTarget = '';
    if (!['auto', 'on', 'off'].includes(next.runtime.flashAttn)) next.runtime.flashAttn = 'auto';
    if (!['auto', 'f16', 'q8_0', 'q4_0'].includes(next.runtime.kvCache)) next.runtime.kvCache = 'auto';
    if (!isObject(next.runtime.modelContexts)) next.runtime.modelContexts = {};
    if (!['default', 'off', 'low', 'medium', 'high'].includes(next.runtime.reasoningEffort)) next.runtime.reasoningEffort = 'default';
    if (typeof next.runtime.autoCpuFallback !== 'boolean') next.runtime.autoCpuFallback = true;
  }
  if (next.apiService) {
    next.apiService.port = clampInt(next.apiService.port, 1024, 65535, 18082);
    next.apiService.allowLan = Boolean(next.apiService.allowLan);
    next.apiService.requireKey = next.apiService.requireKey !== false;
    if (!Array.isArray(next.apiService.keys)) next.apiService.keys = [];
    if (typeof next.apiService.cors !== 'string' || !next.apiService.cors.trim()) next.apiService.cors = '*';
  }
  if (next.media) {
    // 旧版配置里的媒体字段直接丢弃，避免公开配置和界面继续显示旧路径。
    delete next.media.comfyDir;
    delete next.media.comfyUrl;
    delete next.media.autoStart;
    delete next.media.backend;
    if (typeof next.media.modelsDir === 'string' && next.media.modelsDir) next.media.modelsDir = expandHome(next.media.modelsDir);
    if (!isObject(next.media.api)) next.media.api = d.media.api;
    const api = next.media.api;
    if (typeof api.baseURL === 'string') api.baseURL = api.baseURL.trim();
    if (api.baseURL && !/^https?:\/\//i.test(api.baseURL)) api.baseURL = '';
    if (typeof api.apiKey === 'string') api.apiKey = api.apiKey.trim().slice(0, 4096);
    for (const key of ['imageModel', 'videoModel', 'imageSize', 'videoSize']) {
      if (typeof api[key] !== 'string') api[key] = d.media.api[key];
      api[key] = api[key].trim().slice(0, 160);
    }
    if (!/^\d{2,5}x\d{2,5}$/i.test(api.imageSize)) api.imageSize = d.media.api.imageSize;
    if (!/^\d{2,5}x\d{2,5}$/i.test(api.videoSize)) api.videoSize = d.media.api.videoSize;
    api.videoSeconds = clampInt(api.videoSeconds, 1, 30, 5);
    api.timeoutMs = clampInt(api.timeoutMs, 10000, 600000, 180000);
    api.pollMs = clampInt(api.pollMs, 500, 30000, 2500);
    api.maxWaitMs = clampInt(api.maxWaitMs, 30000, 3600000, 900000);
    if (!['auto', 'edits', 'inline'].includes(api.editTransport)) api.editTransport = 'auto';
    for (const key of ['videoSubmitPath', 'videoStatusPath', 'videoContentPath']) {
      if (typeof api[key] !== 'string' || !api[key].trim()) api[key] = d.media.api[key];
      if (!/^https?:\/\//i.test(api[key]) && !api[key].startsWith('/')) api[key] = '/' + api[key];
    }
    api.videoImageField = typeof api.videoImageField === 'string' && api.videoImageField.trim() ? api.videoImageField.trim().slice(0, 64) : 'image';
    api.videoSecondsField = typeof api.videoSecondsField === 'string' && api.videoSecondsField.trim() ? api.videoSecondsField.trim().slice(0, 64) : 'seconds';
    api.enabled = api.enabled === true;
  }
  if (next.gateway) {
    next.gateway.port = clampInt(next.gateway.port, 1024, 65535, 18081);
    if (typeof next.gateway.showThinking !== 'boolean') next.gateway.showThinking = true;
    next.gateway.thinkingBudget = clampInt(next.gateway.thinkingBudget, 128, 4096, 512);
    next.gateway.maxOutputTokens = clampInt(next.gateway.maxOutputTokens, 1024, 32768, 32768);
    next.gateway.leanMaxOutputTokens = clampInt(next.gateway.leanMaxOutputTokens, 512, 32768, 16384);
    next.gateway.safeMaxOutputTokens = clampInt(next.gateway.safeMaxOutputTokens, 1024, 32768, 6144);
    next.gateway.fastMaxOutputTokens = clampInt(next.gateway.fastMaxOutputTokens, 1024, 32768, 8192);
    next.gateway.leanThresholdChars = clampInt(next.gateway.leanThresholdChars, 0, 1048576, 0);
    const leanRatio = Number(next.gateway.leanPromptRatio);
    next.gateway.leanPromptRatio = Number.isFinite(leanRatio) ? Math.max(0.3, Math.min(0.95, leanRatio)) : 0.65;
    const tokenProbeRatio = Number(next.gateway.tokenProbeRatio);
    next.gateway.tokenProbeRatio = Number.isFinite(tokenProbeRatio)
      ? Math.max(0.2, Math.min(0.9, tokenProbeRatio)) : 0.5;
    next.gateway.compactSystemChars = clampInt(next.gateway.compactSystemChars, 0, 1048576, 16000);
    next.gateway.compactHistoryChars = clampInt(next.gateway.compactHistoryChars, 0, 1048576, 12000);
    next.gateway.compactToolChars = clampInt(next.gateway.compactToolChars, 0, 1048576, 24000);
    if (!['head-tail', 'drop-oldest'].includes(next.gateway.compactHistoryMode)) next.gateway.compactHistoryMode = 'head-tail';
    const headShare = Number(next.gateway.compactHeadShare);
    next.gateway.compactHeadShare = Number.isFinite(headShare) ? Math.max(0, Math.min(0.8, headShare)) : 0.5;
    if (typeof next.gateway.cacheBypassOnCompact !== 'boolean') next.gateway.cacheBypassOnCompact = false;
    next.gateway.cacheDegradeSec = clampInt(next.gateway.cacheDegradeSec, 0, 3600, 120);
    next.gateway.maxNativeTools = clampInt(next.gateway.maxNativeTools, 0, 64, 0);
    next.gateway.forceToolBridgeModels = Array.isArray(next.gateway.forceToolBridgeModels)
      ? next.gateway.forceToolBridgeModels.map((x) => String(x)).filter(Boolean).slice(0, 32)
      : [];
    next.gateway.maxConcurrent = clampInt(next.gateway.maxConcurrent, 1, 8, 1);
    if (!['auto', 'manual'].includes(next.gateway.maxConcurrentMode)) next.gateway.maxConcurrentMode = 'auto';
    next.gateway.queueTimeoutMs = clampInt(next.gateway.queueTimeoutMs, 3000, 120000, 30000);
    if (typeof next.gateway.toolBridge !== 'boolean') next.gateway.toolBridge = true;
    next.gateway.toolBridgeMaxChars = clampInt(next.gateway.toolBridgeMaxChars, 800, 16000, 3200);
    if (typeof next.gateway.autoCompact !== 'boolean') next.gateway.autoCompact = true;
    next.gateway.compactionReserveTokens = clampInt(next.gateway.compactionReserveTokens, 128, 4096, 512);
    if (typeof next.gateway.structuredRetry !== 'boolean') next.gateway.structuredRetry = true;
  }
  if (next.supply) {
    if (!['auto', 'quality', 'balanced', 'lean'].includes(next.supply.profile)) next.supply.profile = 'auto';
    next.supply.maxVramGB = clampInt(next.supply.maxVramGB, 0, 256, 0);
    if (typeof next.supply.offlineOnly !== 'boolean') next.supply.offlineOnly = false;
    if (typeof next.supply.allowCpuFallback !== 'boolean') next.supply.allowCpuFallback = true;
  }
  if (next.privacy) {
    const p = next.privacy;
    for (const k of ['sensitiveFilter', 'telemetry', 'encryptLocal', 'offlineOnly', 'networkGuard', 'minorMode', 'aiMark', 'privacyMode']) {
      if (typeof p[k] !== 'boolean') p[k] = Boolean(d.privacy[k]);
    }
    if (typeof p.sensitiveWords !== 'string') p.sensitiveWords = '';
    p.sensitiveWords = p.sensitiveWords.slice(0, 4000);
    if (typeof p.telemetryConsentAt !== 'string') p.telemetryConsentAt = '';
    if (!Array.isArray(p.networkWhitelist)) p.networkWhitelist = [];
    p.networkWhitelist = p.networkWhitelist.map((x) => String(x).trim().toLowerCase()).filter(Boolean).slice(0, 64);
    if (!Array.isArray(p.licensePromptSkip)) p.licensePromptSkip = [];
    p.licensePromptSkip = p.licensePromptSkip.map(String).filter(Boolean).slice(0, 200);
    if (!isObject(p.retention)) p.retention = { ...d.privacy.retention };
    for (const k of ['logs', 'media', 'sessions']) p.retention[k] = clampInt(p.retention[k], 0, 3650, 0);
    p.cacheKeepRecentHours = clampInt(p.cacheKeepRecentHours, 0, 720, 0);
    if (typeof p.lastBackupAt !== 'string') p.lastBackupAt = '';
  }
  if (next.harness && !['off', 'low', 'medium', 'high'].includes(next.harness.reasoningEffort)) next.harness.reasoningEffort = 'medium';
  if (typeof next.modelsDir === 'string') next.modelsDir = expandHome(next.modelsDir);
  if (Array.isArray(next.extraModelDirs)) next.extraModelDirs = next.extraModelDirs.map(expandHome).filter(Boolean);
  if (!next.apiKey) next.apiKey = randomKey();
  writeConfig(next);
  return next;
}

export function clampInt(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

export function expandHome(p) {
  if (!p) return p;
  const s = String(p);
  if (s === '~') return os.homedir();
  if (s.startsWith('~/') || s.startsWith('~\\')) return path.join(os.homedir(), s.slice(2));
  return path.resolve(s);
}

export function ensureDir(p) {
  try {
    fs.mkdirSync(p, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

/** 面板展示用：不要把密钥原样打印给模型，掩码只留尾巴。 */
export function mask(v) {
  const s = String(v || '');
  if (!s) return '';
  if (s.length <= 8) return '••••';
  return s.slice(0, 3) + '••••' + s.slice(-4);
}

/** 给前端的配置视图（密钥掩码）。 */
export function publicConfig(cfg) {
  const api = cfg.apiService || {};
  const mediaApi = cfg.media?.api || {};
  return {
    ...cfg,
    // llama-server 的 key 不在前端使用；公开配置统一掩码，避免随快照外泄。
    apiKey: mask(cfg.apiKey),
    apiKeyMasked: mask(cfg.apiKey),
    hfTokenMasked: mask(cfg.hfToken),
    hfToken: cfg.hfToken ? mask(cfg.hfToken) : '',
    apiService: {
      ...api,
      apiKey: mask(api.apiKey),
      apiKeyMasked: mask(api.apiKey),
    },
    media: {
      ...(cfg.media || {}),
      api: {
        ...mediaApi,
        apiKey: '',
        apiKeyMasked: mask(mediaApi.apiKey),
        keySource: String(mediaApi.apiKey || '').trim()
          ? 'config'
          : (String(process.env.DSH_MEDIA_API_KEY || '').trim() ? 'env' : 'none'),
      },
    },
  };
}

export function configPath() {
  return CONFIG_FILE;
}

export function logDir() {
  const d = path.join(DATA_DIR, 'logs');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

export function readCatalogCache() {
  try {
    const raw = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
    return {
      updatedAt: raw.updatedAt || '',
      families: Array.isArray(raw.families) ? raw.families : [],
    };
  } catch {
    return { updatedAt: '', families: [] };
  }
}

export function writeCatalogCache(cache) {
  writeJsonAtomicSync(CATALOG_FILE, cache);
  return cache;
}
