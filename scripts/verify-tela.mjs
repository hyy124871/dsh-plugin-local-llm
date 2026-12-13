// Tela 运行时接入验收：真实启动 D:\tela-runtime\app\server.py，读取健康状态，
// 并确认本机 MX250 sm_61 会在生成前被明确拒绝。不加载模型，不伪造生成成功。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-tela-'));
process.env.LOCAL_LLM_HOME = HOME;
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

try {
  const { defaults, writeConfig } = await import(pathToFileURL(path.join(ROOT, 'src', 'settings.mjs')).href);
  const tela = await import(pathToFileURL(path.join(ROOT, 'src', 'tela.mjs')).href);
  const cfg = defaults();
  cfg.media.tela.path = 'D:\\tela-runtime';
  cfg.media.tela.port = 8772;
  writeConfig(cfg);
  const before = await tela.telaStatus(cfg);
  assert(before.installed, 'Tela 未被检测到：' + before.blocked);
  assert(before.engineExe && fs.existsSync(before.engineExe), 'tela.exe 不存在');
  console.log('DETECT OK ' + before.path);

  const started = await tela.ensureTela(cfg, { timeoutMs: 30000 });
  assert(started.health?.ok === true, 'Tela /api/health 未返回 ok');
  assert(started.health.gpu?.arch === 'sm_61', '预期本机 arch=sm_61，实际 ' + started.health.gpu?.arch);
  assert(started.health.gpu?.supported === false, 'MX250 不应被 Tela 标为 supported');
  console.log('HEALTH OK ' + JSON.stringify({ engine: started.health.engineVersion, gpu: started.health.gpu?.name, arch: started.health.gpu?.arch, supported: started.health.gpu?.supported }));

  const after = await tela.telaStatus(cfg);
  assert(after.running, '启动后 telaStatus.running 应为 true');
  assert(after.installed && after.gpuSupported === false, '状态未反映显卡闸门');
  assert(after.blocked.includes('sm_80+'), 'blocked 文案没有说明 sm_80+');
  console.log('STATUS OK ' + after.blocked);

  let rejected = '';
  try {
    await tela.generateTelaMedia(cfg, { mode: 'video', prompt: '测试', width: 640, height: 384, frames: 16 }, path.join(HOME, 'out'));
  } catch (e) {
    rejected = String(e?.message || e);
  }
  assert(rejected.includes('sm_80+'), '生成前没有被硬件闸门拒绝，实际：' + rejected);
  console.log('GEN GATE OK ' + rejected);

  const stopped = await tela.stopTela(cfg);
  assert(stopped.ok, 'stopTela 返回失败');
  console.log('STOP OK ' + JSON.stringify(stopped));
  console.log('TELA VERIFY PASS');
} catch (e) {
  console.error('TELA VERIFY FAIL: ' + (e && e.stack || e));
  process.exitCode = 1;
} finally {
  try {
    const tela = await import(pathToFileURL(path.join(ROOT, 'src', 'tela.mjs')).href);
    await tela.stopTela({ media: { tela: { port: 8772 } } });
  } catch { /* ignore */ }
  await new Promise((r) => setTimeout(r, 300));
  try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* ignore */ }
}
