// 运行时适配层单测：Stratum 参数翻译 / 探针协议、Tela 检测、引擎归一化。
// 不启动真实模型；真实生命周期由 verify-stratum.mjs 与 verify-tela.mjs 覆盖。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
let fake = null;

try {
  const { defaults } = await import(pathToFileURL(path.join(ROOT, 'src', 'settings.mjs')).href);
  const disk = await import(pathToFileURL(path.join(ROOT, 'src', 'diskinfer.mjs')).href);
  const stratum = await import(pathToFileURL(path.join(ROOT, 'src', 'stratum.mjs')).href);
  const tela = await import(pathToFileURL(path.join(ROOT, 'src', 'tela.mjs')).href);
  const cfg = defaults();

  assert(disk.normalizeEngine('stratum') === 'stratum', 'normalizeEngine(stratum) 失败');
  assert(disk.normalizeEngine('Stratum-GGUF') === 'stratum', 'normalizeEngine 大小写/别名失败');
  assert(disk.normalizeEngine('disktui') === 'diskinfer', 'normalizeEngine(disktui) 回归失败');
  assert(disk.engineLabel('stratum').includes('Stratum'), 'engineLabel(stratum) 失败');
  assert(stratum.stratumSupportsModel({ familyId: 'qwen4-35b-a3b' }) === true, 'Qwen4-35B 应支持 Stratum');
  assert(stratum.stratumSupportsModel({ familyId: 'qwen3.8-flash-next' }) === true, 'Qwen3.8-Flash 应支持 Stratum');
  assert(stratum.stratumSupportsModel({ familyId: 'qwen3.8-2b-distill', path: 'Qwen3.8-2B-Q4_K_M.gguf' }) === false, 'Qwen3.8-2B 不应走 Stratum');
  // BUG-06：路径里的关键词不能参与白名单判定。
  assert(stratum.stratumSupportsModel({ name: '普通 0.8B', modelId: 'local-x', path: 'C:/tools/ling-3-helper/x.gguf' }) === false, '路径含 ling-3 不应误判');
  assert(stratum.stratumSupportsModel({ name: '普通 2B', modelId: 'local-y', path: 'C:/a/qwen4-a3b-tools/model.gguf' }) === false, '路径含 qwen4-a3b 不应误判');
  assert(stratum.stratumSupportsModel({ familyId: 'ling-3', path: 'D:/m/whatever.gguf' }) === true, '结构字段命中仍支持');

  const args = stratum.buildStratumArgs({
    modelPath: 'C:\\models\\a.gguf', port: 19001, ctx: 32768, parallel: 3, spec: true,
    cfg: { runtime: { kvCache: 'q4_0', flashAttn: 'off', cacheReuse: 0 } },
  });
  const has = (flag, value) => {
    const i = args.indexOf(flag);
    return i >= 0 && (value == null || String(args[i + 1]) === String(value));
  };
  assert(has('-m', 'C:\\models\\a.gguf'), '缺少 -m 模型');
  assert(has('--port', 19001), '缺少 --port');
  assert(has('-c', 32768), '缺少 -c');
  assert(has('--parallel', 3), '缺少 --parallel');
  assert(has('--spec'), '缺少 --spec');
  assert(has('--kv-q4'), 'kvCache=q4_0 缺少 --kv-q4');
  assert(has('--no-flash-attn'), 'flashAttn=off 缺少 --no-flash-attn');
  assert(has('--no-cache'), 'cacheReuse=0 缺少 --no-cache');
  // 默认必须关前缀缓存：Stratum 在上下文变短后会报 inconsistent sequence positions。
  const defaultArgs = stratum.buildStratumArgs({
    modelPath: 'C:\\models\\a.gguf', port: 19001, ctx: 4096, parallel: 1, cfg,
  });
  assert(defaultArgs.includes('--no-cache'), '默认配置缺少 --no-cache');
  const cacheArgs = stratum.buildStratumArgs({
    modelPath: 'C:\\models\\a.gguf', port: 19001, ctx: 4096, parallel: 1,
    cfg: { runtime: { stratumCache: true } },
  });
  assert(!cacheArgs.includes('--no-cache'), 'stratumCache=true 不应再加 --no-cache');
  assert(args.includes('--api-key') === false, 'Stratum 不应传 llama 的 --api-key');
  assert(args.includes('--fit') === false, 'Stratum 不应传 llama 的 --fit');

  // 模拟 Stratum 的 /health + /v1/models；确认没有 /props 时 nCtx=0 且走文本工具桥。
  const port = 19121;
  fake = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', model: 'fake-stratum.gguf', slots: 2, uptime_s: 1 }));
      return;
    }
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'fake-stratum.gguf', object: 'model' }] }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
  await new Promise((resolve) => fake.listen(port, '127.0.0.1', resolve));
  const ready = await stratum.stratumReady(port, 2000);
  assert(ready.ok && ready.slots === 2, 'stratumReady 未读到 slots=2: ' + JSON.stringify(ready));
  const probed = await stratum.probeStratum({ port, modelId: 'fake-stratum', modelPath: 'fake.gguf' });
  assert(probed.ok, 'probeStratum 失败: ' + probed.error);
  assert(probed.engine === 'stratum', 'probe.engine 不是 stratum');
  assert(probed.nCtx === 0 && probed.ctx === 0, 'probe 不应伪造 nCtx');
  assert(probed.totalSlots === 2, 'probe.totalSlots 不是 2');
  assert(probed.supportsTools === false, 'Stratum 不应声称 supportsTools=true');
  assert(probed.capabilities.toolPolicy === 'text-bridge', 'toolPolicy 不是 text-bridge');
  assert(probed.capabilities.bridge === 'text-json', 'bridge 不是 text-json');
  assert(Array.isArray(probed.capabilities.notes) && probed.capabilities.notes.some((n) => n.includes('文本工具桥')), '缺少工具桥说明');

  const t = tela.detectTela(cfg);
  assert(t.installed, '未检测到 Tela: ' + t.dir);
  assert(fs.existsSync(t.serverPy), 'Tela server.py 不存在');
  assert(fs.existsSync(t.engineExe), 'Tela engine/tela.exe 不存在');
  assert(t.port === 8770, 'Tela 默认端口不是 8770');
  assert(cfg.media.tela && cfg.media.tela.enabled === false, 'Tela 默认应关闭');
  assert(cfg.runtime.stratumPath === '' && cfg.runtime.engine === 'llamacpp', 'Stratum 默认配置被意外改动');
  const mediaEngine = await import(pathToFileURL(path.join(ROOT, 'src', 'media-engine.mjs')).href);
  assert(mediaEngine.mediaEngineStatus(cfg).tela.port === 8770, '媒体状态里的 Tela 端口被 0 覆盖');

  // Tela 任务桥：假服务只验证请求/轮询/落盘链路，不代表真实 GPU 生成。
  const telaPort = 19122;
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-tela-bridge-'));
  const fakeVideo = path.join(tmpOut, 'fake.mp4');
  fs.writeFileSync(fakeVideo, Buffer.from('fake-mp4-bytes'));
  let submitted = null;
  const fakeTela = http.createServer((req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/api/health') {
      send(200, { ok: true, engine: 'real', engineVersion: 'fake-tela', gpu: { name: 'Fake GPU', arch: 'sm_90', vramTotalMb: 8192, supported: true }, suggestedPreset: '8gb', jobs: 0 });
      return;
    }
    if (req.url === '/api/jobs' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        submitted = JSON.parse(raw);
        send(201, { ok: true, job: { id: 'abc123', status: 'queued', progress: 0, stage: '排队中', request: submitted } });
      });
      return;
    }
    if (req.url === '/api/jobs/abc123') {
      send(200, { id: 'abc123', status: 'completed', progress: 100, stage: '完成', request: submitted, outputPath: fakeVideo, outputName: 'fake.mp4', outputUrl: '/api/outputs/fake.mp4' });
      return;
    }
    send(404, { ok: false, error: 'not found' });
  });
  await new Promise((resolve) => fakeTela.listen(telaPort, '127.0.0.1', resolve));
  cfg.media.tela.port = telaPort;
  const generated = await tela.generateTelaMedia(cfg, {
    mode: 'video', prompt: '一只测试猫', width: 640, height: 384, frames: 16, steps: 6, seed: 7,
  }, path.join(tmpOut, 'outputs'));
  assert(submitted && submitted.mode === 'video', 'Tela 请求没有 mode=video');
  assert(submitted.width === 640 && submitted.height === 384 && submitted.frames === 16, 'Tela 尺寸/帧数映射错误');
  assert(submitted.prompt === '一只测试猫', 'Tela 提示词映射错误');
  assert(generated.backend === 'tela', 'Tela 结果 backend 不是 tela');
  assert(generated.name.endsWith('.mp4') && fs.existsSync(generated.outputPath), 'Tela 产物没有落到插件输出目录');
  await new Promise((resolve) => fakeTela.close(resolve));
  fs.rmSync(tmpOut, { recursive: true, force: true });

  console.log('RUNTIME ADAPTERS PASS ' + JSON.stringify({
    stratum: stratum.STRATUM_VERSION,
    stratumExe: stratum.detectStratum(cfg).installed,
    tela: t.dir,
    args: args.length,
  }));
} catch (e) {
  console.error('RUNTIME ADAPTERS FAIL: ' + (e && e.stack || e));
  process.exitCode = 1;
} finally {
  if (fake) await new Promise((resolve) => fake.close(resolve));
}
