// diskinfer 磁盘流式引擎回归：参数翻译、双 GGUF（Qwen4 engram）、arena 上限、
// /health + /v1/models 探测，以及 Qwen4-35B-A3B 目录条目。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { FAMILIES } from '../src/catalog.mjs';
import { pickMainGguf } from '../src/download.mjs';
import { preparePayload } from '../src/gateway.mjs';
import {
  DISKINFER_VERSION,
  DISKINFER_DEFAULT_CTX,
  normalizeEngine,
  detectDiskinfer,
  resetDiskinferCache,
  diskArenaMiB,
  diskContextCap,
  findPleShards,
  buildDiskArgs,
  describeDiskArgs,
  probeDiskinfer,
  diskReady,
} from '../src/diskinfer.mjs';

let checks = 0;
function ok(cond, label) {
  checks += 1;
  if (!cond) throw new Error('FAIL: ' + label);
}

const tmpRoot = path.join(os.tmpdir(), 'dsh-disktui-test-' + process.pid);
fs.mkdirSync(tmpRoot, { recursive: true });

// ---- 引擎名归一化 ----
ok(normalizeEngine('diskinfer') === 'diskinfer', 'diskinfer 原样');
ok(normalizeEngine('disk') === 'diskinfer', 'disk → diskinfer');
ok(normalizeEngine('disktui') === 'diskinfer', 'disktui → diskinfer');
ok(normalizeEngine('llama.cpp') === 'llamacpp', 'llama.cpp → llamacpp');
ok(normalizeEngine('auto') === 'llamacpp', 'auto 默认走 llamacpp');
ok(normalizeEngine(undefined) === 'llamacpp', '缺省走 llamacpp');

// ---- 内置驱动检测 ----
// --stratum-only 默认包不带 diskinfer 运行时，这里明确 SKIP，不伪造通过；
// with-runtime 包必须真的检测到（release-check 会按运行时是否存在决定是否强制）。
resetDiskinferCache();
const detected = detectDiskinfer({ runtime: {} }, true);
if (detected.installed) {
  ok(detected.engine === 'diskinfer', '检测结果 engine=diskinfer');
  ok(detected.version === DISKINFER_VERSION, '版本 1.1.0 | got=' + detected.version);
  ok(/disktui\.exe$/i.test(detected.exe), 'exe 是 disktui.exe | got=' + detected.exe);
  ok(fs.existsSync(detected.exe), '检测到的 exe 真实存在');
} else {
  console.log('DISKTUI SKIP · 当前包未内置 diskinfer 运行时（stratum-only）');
}

// 显式目录也能找到
const fakeDir = path.join(tmpRoot, 'fake-disk');
fs.mkdirSync(fakeDir, { recursive: true });
fs.writeFileSync(path.join(fakeDir, 'disktui.exe'), '');
resetDiskinferCache();
const explicit = detectDiskinfer({ runtime: { diskinferPath: fakeDir } }, true);
ok(explicit.installed === true && /fake-disk/i.test(explicit.exe), '显式目录下能找到 disktui.exe');

// ---- arena：自动/显式/边界 ----
const arenaAuto = diskArenaMiB({ runtime: {} }, { gb: 36.2 }, { ramGB: 15.8 });
ok(arenaAuto >= 2048 && arenaAuto <= 4096, '36GB 模型自动 arena 在 2–4GB | got=' + arenaAuto);
ok(arenaAuto % 128 === 0, 'arena 按 128MB 对齐 | got=' + arenaAuto);
ok(diskArenaMiB({ runtime: { diskArenaMiB: 640 } }, { gb: 36.2 }, { ramGB: 15.8 }) === 640, '显式 arena 640 生效');
ok(diskArenaMiB({ runtime: { diskArenaMiB: 99999 } }, { gb: 1.7 }, { ramGB: 16 }) === 16384, 'arena 上限 16384');
ok(diskArenaMiB({ runtime: { diskArenaMiB: 1 } }, { gb: 1.7 }, { ramGB: 16 }) === 64, 'arena 下限 64');

// ---- 上下文上限 ----
ok(diskContextCap({ runtime: {} }, { contextLength: 1048576 }) === DISKINFER_DEFAULT_CTX, '默认 64K 上下文');
ok(diskContextCap({ runtime: { diskMaxCtx: 32768 } }, { contextLength: 1048576 }) === 32768, '显式 32K');
ok(diskContextCap({ runtime: { diskMaxCtx: 1048576 } }, { contextLength: 131072 }) === 131072, '不超过模型原生 128K');
ok(diskContextCap({ runtime: { diskMaxCtx: 1 } }, { contextLength: 1048576 }) === 2048, '上下文下限 2048');

// ---- 参数翻译 ----
const main = 'D:\\models\\qwen4-35b-a3b\\UD-IQ2_XXS\\Qwen4-35B-A3B-UD-IQ2_XXS.gguf';
const args = buildDiskArgs({
  modelPath: main, port: 18090, ctx: 65536, threads: 4, ubatch: 512,
  arenaMiB: 2048, moe: true,
});
ok(args[0] === '--api-only', '第一个参数是 --api-only');
ok(args.includes('--host') && args[args.indexOf('--host') + 1] === '127.0.0.1', '绑定 127.0.0.1');
ok(args[args.indexOf('--port') + 1] === '18090', '端口 18090');
ok(args[args.indexOf('-m') + 1] === main, '模型路径原样传入');
ok(args[args.indexOf('-c') + 1] === '65536', '上下文 65536');
ok(args[args.indexOf('-t') + 1] === '4', '线程 4');
ok(args[args.indexOf('-ub') + 1] === '512', '微批 512');
ok(args[args.indexOf('--arena') + 1] === '2048', 'arena 2048');
ok(args.includes('--moe'), 'MoE 开启时带 --moe');
ok(!args.includes('--ple') && !args.includes('--shard'), 'disktui 没有 --ple/--shard，不能传');
ok(!args.some((a) => a.startsWith('--spec') || a === '--flash-attn' || a === '--cache-type-k'), '不把 llama-server 投机/KV 参数塞给 disktui');

const noMoe = buildDiskArgs({ modelPath: main, port: 18090, ctx: 4096, threads: 2, ubatch: 256, arenaMiB: 512, moe: false });
ok(!noMoe.includes('--moe'), 'moe=false 时不带 --moe');
ok(!noMoe.includes('--ple'), '任何情况下都不带 --ple');
ok(noMoe[noMoe.indexOf('-ub') + 1] === '256', '微批可自定义');

const desc = describeDiskArgs({ modelPath: main, port: 18090, ctx: 65536, threads: 4, ubatch: 512, arenaMiB: 2048, moe: true, shards: ['a'] });
ok(desc.engine === 'diskinfer', 'describeDiskArgs engine');
ok(desc.diskStream === true, 'describeDiskArgs 标记 diskStream');
ok(desc.note.includes('arena'), '描述里说明 arena');

// ---- 双 GGUF：主模型 + engram ----
const quantDir = path.join(tmpRoot, 'qwen4-quant');
fs.mkdirSync(quantDir, { recursive: true });
const mainFile = path.join(quantDir, 'Qwen4-35B-A3B-UD-IQ2_XXS.gguf');
const engramFile = path.join(quantDir, 'Qwen4-35B-A3B-UD-IQ2_XXS-engram.gguf');
const mmprojFile = path.join(quantDir, 'mmproj-BF16.gguf');
fs.writeFileSync(mainFile, Buffer.alloc(80 * 1024));
fs.writeFileSync(engramFile, Buffer.alloc(50 * 1024));
fs.writeFileSync(mmprojFile, Buffer.alloc(5 * 1024));
const picked = pickMainGguf([engramFile, mainFile, mmprojFile]);
ok(picked === mainFile, 'pickMainGguf 不会把 engram 当主模型 | got=' + path.basename(picked));
const shards = findPleShards({ path: mainFile, familyId: 'qwen4-35b-a3b' });
ok(shards.length === 1 && shards[0] === engramFile, 'findPleShards 找到 engram、排除 mmproj | got=' + shards.map((x) => path.basename(x)).join(','));
ok(!shards.includes(mmprojFile), 'mmproj 不当作 PLE');

// Unsloth 实际是 split 命名：-00001-of-00002 / -00002-of-00002
const split1 = path.join(quantDir, 'Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf');
const split2 = path.join(quantDir, 'Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf');
fs.writeFileSync(split1, Buffer.alloc(70 * 1024));
fs.writeFileSync(split2, Buffer.alloc(90 * 1024)); // 故意让第二分片更大
ok(pickMainGguf([split2, split1]) === split1, 'split 模型永远挑 -00001-of-00002，不按体积挑第二片');
const splitShards = findPleShards({ path: split1, familyId: 'qwen4-35b-a3b' });
ok(splitShards.length >= 1 && splitShards.includes(split2), 'findPleShards 识别第二分片 | got=' + splitShards.map((x) => path.basename(x)).join(','));

// 非 Qwen4 模型即使多一个 GGUF 也不乱认 PLE
const otherDir = path.join(tmpRoot, 'other');
fs.mkdirSync(otherDir, { recursive: true });
const otherMain = path.join(otherDir, 'DeepSeek-R1-Q4_K_M.gguf');
fs.writeFileSync(otherMain, Buffer.alloc(10));
fs.writeFileSync(path.join(otherDir, 'notes.gguf'), Buffer.alloc(10));
const otherShards = findPleShards({ path: otherMain, familyId: 'deepseek-r1-14b' });
ok(otherShards.length === 0, '非 Qwen4 不把随便的 GGUF 当 PLE');

// ---- /health + /v1/models 探测 ----
function mockServer(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}
const mock = await mockServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', model: 'Qwen4-35B-A3B-UD-IQ2_XXS', busy: false, port: 18090 }));
  } else if (req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'Qwen4-35B-A3B-UD-IQ2_XXS' }] }));
  } else {
    res.writeHead(404);
    res.end('{}');
  }
});
const probe = await probeDiskinfer({
  port: mock.port,
  modelId: 'local-qwen4-35b-a3b-ud-iq2_xxs',
  modelPath: mainFile,
  baseCapabilities: { nativeContextLength: 1048576, supportsTools: true, notes: ['原能力表'] },
  timeoutMs: 1000,
});
ok(probe.ok === true, 'mock /health 可达，探测成功');
ok(probe.source === 'diskinfer', 'source=diskinfer');
ok(probe.engine === 'diskinfer', 'engine=diskinfer');
ok(probe.nCtx === 0 && probe.ctx === 0, '不伪造 n_ctx（0 表示未知）');
ok(probe.contextLength === 0, '不返回假 contextLength');
ok(probe.buildInfo.includes('diskinfer'), 'buildInfo 带 diskinfer');
ok(probe.supportsTools === false, 'diskinfer API 不宣称原生工具');
ok(probe.capabilities.supportsTools === false, '能力对象 supportsTools=false');
ok(probe.capabilities.toolPolicy === 'text-bridge', '工具走文本桥');
ok(probe.capabilities.bridge === 'text-json', 'bridge=text-json');
ok(probe.capabilities.source === 'diskinfer', 'capability source=diskinfer');
ok(probe.capabilities.supportsVision === false, '不宣称视觉（API 只处理文本）');
ok(probe.inputModalities.length === 1 && probe.inputModalities[0] === 'text', '输入只有 text');
ok(probe.modelId === 'Qwen4-35B-A3B-UD-IQ2_XXS', '从 /v1/models 读模型 id | got=' + probe.modelId);
ok(probe.modelStatus === 'loaded', 'busy=false → loaded');
ok(probe.capabilities.notes.some((n) => n.includes('文本工具桥')), '能力说明里标明工具桥');

// Harness 内置工具目录必须能注入到 diskinfer 的文本工具桥里
const bridgeCfg = {
  gateway: {
    toolBridge: true, toolBridgeMaxChars: 5000, maxOutputTokens: 4096, leanMaxOutputTokens: 4096,
    leanThresholdChars: 18000, leanPrompt: true, autoCompact: true, compactSystemChars: 6000,
    compactHistoryChars: 12000, compactToolChars: 8000, showThinking: false, thinkingBudget: 512,
  },
  harness: { reasoningEffort: 'none' },
};
const harnessTools = [
  { type: 'function', function: { name: 'read_file', description: '读取文件', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'write_file', description: '写入文件', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } } },
  { type: 'function', function: { name: 'run_command', description: '执行命令', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } } },
];
const bridged = preparePayload({
  messages: [{ role: 'user', content: '读一下 README' }],
  tools: harnessTools,
  stream: false,
}, bridgeCfg, { modelName: 'disk-qwen4', ctx: 65536, capabilities: probe.capabilities });
ok(bridged.stats.toolBridge === true, 'diskinfer 启用文本工具桥');
ok(bridged.payload.tools === undefined, '移除 diskinfer 不支持的原生 tools 字段');
for (const t of harnessTools) {
  ok(bridged.payload.messages[0].content.includes(t.function.name), '工具桥包含 Harness 工具 ' + t.function.name);
}

// /health 不可达 -> 明确失败，不伪造成功
const dead = await probeDiskinfer({ port: 65534, timeoutMs: 300, baseCapabilities: {} });
ok(dead.ok === false, '不可达时 ok=false');
ok(dead.reason === 'network' || dead.reason === 'http-error', '失败原因明确 | got=' + dead.reason);
ok(dead.capabilities.supportsTools === false, '失败时仍不宣称原生工具');

// 模型加载失败时 disktui 仍会起 API：/health ok 但 /v1/models 为空，不能当就绪
const emptyMock = await mockServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  if (req.url === '/health') res.end(JSON.stringify({ status: 'ok', model: '', busy: false }));
  else res.end(JSON.stringify({ data: [] }));
});
const emptyProbe = await probeDiskinfer({ port: emptyMock.port, timeoutMs: 1000, baseCapabilities: {} });
ok(emptyProbe.ok === false && emptyProbe.reason === 'no-model', '空模型 API 不伪装成功 | got=' + emptyProbe.reason);
ok((await diskReady(emptyMock.port, 500)).ok === false, 'diskReady 要求 model id 非空');
try { emptyMock.srv.close(); } catch { /* ignore */ }

// ---- Qwen4 目录条目 ----
const qwen4 = FAMILIES.find((f) => f.id === 'qwen4-35b-a3b');
ok(Boolean(qwen4), '目录里有 qwen4-35b-a3b');
ok(qwen4.repo === 'unsloth/Qwen4-35B-A3B-GGUF', '仓库指向 Unsloth | got=' + qwen4.repo);
ok(qwen4.sourceRepo === 'Qwen/Qwen4-35B-A3B', '官方源仓库');
ok(qwen4.mode === 'moe' && qwen4.arch.includes('qwen4exp'), 'MoE / qwen4exp');
ok(qwen4.paramsB === 35, '35B');
ok(qwen4.contextLength === 1048576, '原生 1M 上下文');
ok(qwen4.diskStream === true && qwen4.pleRequired === true, '标记磁盘流式 + 双文件');
ok(qwen4.quants.length === 7, '7 个量化档 | got=' + qwen4.quants.length);
ok(qwen4.quants[0].id === 'UD-IQ2_XXS' && qwen4.quants[0].gb === 23.4, '最小档 IQ2_XXS 23.4GB');
ok(qwen4.quants.some((q) => q.id === 'UD-Q4_K_XL' && q.gb === 36.2), 'Q4_K_XL 36.2GB');
ok(qwen4.quants.every((q) => q.match && q.match.startsWith('UD-')), '每档都有仓库目录 match');
ok(qwen4.note.includes('23.4GB') && qwen4.note.includes('diskinfer'), '说明体积与磁盘流式');
ok(qwen4.note.includes('engram'), '说明第二个 engram 文件');

// 清理临时目录
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
try { mock.srv.close(); } catch { /* ignore */ }

console.log('DISKTUI TEST PASS · ' + checks + ' checks');
