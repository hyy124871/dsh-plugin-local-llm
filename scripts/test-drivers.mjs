// 驱动设置回归：状态清单、zip 安装、缺可执行文件时拒绝覆盖、安装后可被检测。
// 用临时 LOCAL_LLM_HOME 隔离，不碰真实 ~/.dsh/local-llm。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsl-drivers-'));
const home = path.join(root, 'home');
fs.mkdirSync(home, { recursive: true });
process.env.LOCAL_LLM_HOME = home;

const { driverStatus, installDriver, detectMagnitude, swapInstall } = await import('../src/drivers.mjs');

function zip(name, files) {
  const src = path.join(root, name + '-src');
  fs.mkdirSync(src, { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(src, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  }
  const out = path.join(root, name + '.zip');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "Compress-Archive -Path '" + src.replace(/'/g, "''") + "\\*' -DestinationPath '" + out.replace(/'/g, "''") + "' -Force"], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('压缩失败：' + (r.stderr || r.stdout));
  if (!fs.existsSync(out) || fs.statSync(out).size < 100) throw new Error('压缩包为空：' + out);
  return out;
}

const checks = [];
function ok(cond, label) {
  checks.push([Boolean(cond), label]);
  if (!cond) throw new Error('FAIL: ' + label);
}

const status0 = driverStatus({});
ok(status0.total === 6, '固定 6 个驱动');
ok(status0.list.map((d) => d.id).join(',') === 'stratum,magnitude,llamacpp,media,ffmpeg,tela', '驱动顺序稳定');
ok(status0.list.every((d) => typeof d.name === 'string' && typeof d.desc === 'string'), '驱动字段齐全');
ok(/^master-1232/.test(status0.list.find((d) => d.id === 'media').version), '媒体驱动优先新版 sd.cpp');

const magZip = zip('magnitude', { 'magnitude-server.exe': 'fake', 'VERSION': '1.2.3-test' });
await installDriver({}, { id: 'magnitude', source: magZip });
const mag = detectMagnitude({});
ok(mag.installed && /magnitude-server\.exe$/i.test(mag.exe), 'Magnitude 安装后可检测');
ok(mag.version === '1.2.3-test', 'Magnitude 读取 VERSION');

const telaZip = zip('tela', { 'app/server.py': 'print(1)', 'engine/tela.exe': 'fake' });
await installDriver({}, { id: 'tela', source: telaZip });
const tela = driverStatus({}).list.find((d) => d.id === 'tela');
ok(tela.installed, 'Tela 安装后可检测');

const stratumZip = zip('stratum', { 'stratum-server.exe': 'fake' });
await installDriver({}, { id: 'stratum', source: stratumZip });
const st = driverStatus({}).list.find((d) => d.id === 'stratum');
ok(st.installed && /stratum-server\.exe$/i.test(st.path), 'Stratum 安装后可检测');

const badZip = zip('bad', { 'readme.txt': 'no exe' });
let rejected = false;
try { await installDriver({}, { id: 'magnitude', source: badZip }); } catch (e) { rejected = /没有找到/.test(e.message); }
ok(rejected, '缺可执行文件时拒绝覆盖');
ok(detectMagnitude({}).installed, '拒绝覆盖后旧版本仍在');

// BUG-04：原子换名。成功路径新版本就位；复制/校验中途失败时旧版本必须恢复，
// 不能出现“dest 是半成品、旧版本躺在 .old-* 里”的状态。
const swapDest = path.join(root, 'swap', 'magnitude');
fs.mkdirSync(swapDest, { recursive: true });
fs.writeFileSync(path.join(swapDest, 'magnitude-server.exe'), 'old');
fs.writeFileSync(path.join(swapDest, 'VERSION'), 'old');
const swapSrc = path.join(root, 'swap-src');
fs.mkdirSync(swapSrc, { recursive: true });
fs.writeFileSync(path.join(swapSrc, 'magnitude-server.exe'), 'new');
fs.writeFileSync(path.join(swapSrc, 'VERSION'), 'new');
swapInstall('magnitude', swapSrc, swapDest, 1001);
ok(fs.readFileSync(path.join(swapDest, 'VERSION'), 'utf8') === 'new', 'swapInstall 成功替换');
const badRoot = path.join(root, 'not-a-dir.txt');
fs.writeFileSync(badRoot, 'x');
let swapFailed = false;
try { swapInstall('magnitude', badRoot, swapDest, 1002); } catch { swapFailed = true; }
ok(swapFailed, 'swapInstall 复制失败会抛错');
ok(fs.readFileSync(path.join(swapDest, 'VERSION'), 'utf8') === 'new', '失败后旧版本恢复，dest 不是半成品');
ok(!fs.existsSync(swapDest + '.incoming-1002'), '失败后不残留 incoming');
ok(!fs.existsSync(swapDest + '.old-1002'), '失败后不残留 old 备份');

const passed = checks.filter((c) => c[0]).length;
console.log('DRIVERS TEST PASS (' + passed + ' checks)');
try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
