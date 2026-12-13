#!/usr/bin/env node
/**
 * 把内置运行时按引擎拆成独立离线包，方便只下载需要的引擎。
 *
 * 用法：node scripts/pack-engines.mjs
 * 输出：dist/engines/dsh-plugin-local-llm-<version>-engine-<id>.zip
 *
 * 每个包只含 assets/runtime/<引擎>，解压到插件根目录即可合并；不包含插件源码。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'dist', 'engines');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version;

const ENGINES = [
  {
    id: 'stratum',
    dir: 'assets/runtime/stratum',
    exe: 'stratum-server.exe',
    title: 'Strata / Stratum',
    note: '分层 GGUF 文本推理，适合 MoE 大模型；插件默认包已内置这一套。',
  },
  {
    id: 'llamacpp-cpu',
    dir: 'assets/runtime/win-cpu',
    exe: 'llama-server.exe',
    title: 'llama.cpp CPU (b12606)',
    note: '纯 CPU 文本推理，兼容性最好；没有可用 Vulkan 显卡时使用。',
  },
  {
    id: 'llamacpp-vulkan',
    dir: 'assets/runtime/win-vulkan',
    exe: 'llama-server.exe',
    title: 'llama.cpp Vulkan (b12606)',
    note: 'Vulkan GPU 文本推理；显存不足或驱动不支持时请改用 CPU 包。',
  },
  {
    id: 'sdcpp',
    dir: 'assets/runtime/media/sd',
    exe: 'sd-cli.exe',
    title: 'sd.cpp 新版（生图 / 生视频）',
    note: '支持 HunyuanVideo 1.5、Ming-Image 0.2、SenseNova U1 Lite 等新模型的媒体引擎。',
  },
  {
    id: 'sdcpp-legacy',
    dir: 'assets/runtime/media/sd-legacy',
    exe: 'sd-cli.exe',
    title: 'sd.cpp 旧版（兼容兜底）',
    note: '只有新版 sd.cpp 缺失时才回退使用；新模型请优先装 sdcpp 包。',
  },
  {
    id: 'disktui',
    dir: 'assets/runtime/diskinfer',
    exe: 'disktui.exe',
    title: 'diskinfer / disktui 磁盘流式',
    note: '权重留在硬盘、按需读取，适合 16GB 内存跑 20GB+ 的大模型。',
  },
];

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function zipDir(src, out) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (fs.existsSync(out)) fs.rmSync(out, { force: true });
  const psQuote = (value) => `'${value.replace(/'/g, "''")}'`;
  const script = `$ErrorActionPreference = 'Stop'; Compress-Archive -Path ${psQuote(path.join(src, '*'))} -DestinationPath ${psQuote(out)} -CompressionLevel Optimal -Force`;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'inherit' });
}

function verifyZip(zip, engine) {
  const psQuote = (value) => `'${value.replace(/'/g, "''")}'`;
  const script = `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; $z=[System.IO.Compression.ZipFile]::OpenRead(${psQuote(zip)}); $names=$z.Entries.FullName; $z.Dispose(); if(-not ($names -match ${psQuote('(^|/)' + engine.exe + '$')})){ throw 'missing ${engine.exe}' }; if(-not ($names -match ${psQuote('^assets/runtime/')})){ throw 'missing assets/runtime root' }; Write-Output ("entries=" + $names.Count)`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).trim();
  return out;
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const results = [];
  for (const engine of ENGINES) {
    const source = path.join(ROOT, engine.dir);
    if (!fs.existsSync(source)) throw new Error(`缺少引擎目录：${engine.dir}`);
    const files = walk(source);
    if (!files.some((file) => path.basename(file).toLowerCase() === engine.exe.toLowerCase())) {
      throw new Error(`${engine.dir} 缺少 ${engine.exe}`);
    }
    const staging = fs.mkdtempSync(path.join(os.tmpdir(), `dsh-engine-${engine.id}-`));
    try {
      const manifestFiles = [];
      for (const file of files) {
        const rel = path.relative(ROOT, file).split(path.sep).join('/');
        const target = path.join(staging, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(file, target);
        manifestFiles.push({ path: rel, bytes: fs.statSync(file).size, sha256: sha256(file) });
      }
      const readme = [
        `DSH 本地模型插件 ${VERSION} · ${engine.title}`,
        '',
        `安装位置：插件根目录 / ${engine.dir.replace(/\//g, '\\')}`,
        `目标可执行文件：${engine.exe}`,
        `用途：${engine.note}`,
        '',
        '安装方法：',
        '1. 退出 DeepSeek Harness。',
        '2. 把本压缩包解压到插件根目录（与 package.json 同一层），选择“合并 / 覆盖”。',
        '3. 重新打开 Harness，在「设置 → 本地模型 → 驱动设置」确认已识别。',
        '',
        '说明：本包只有运行时，不含插件源码；插件请另下 core 或 stratum 默认包。',
        '',
      ].join('\r\n');
      fs.writeFileSync(path.join(staging, 'ENGINE-README.txt'), readme, 'utf8');
      const manifest = {
        name: pkg.name,
        version: VERSION,
        engine: engine.id,
        title: engine.title,
        target: engine.dir,
        builtAt: new Date().toISOString(),
        files: manifestFiles,
      };
      fs.writeFileSync(path.join(staging, 'BUILD-ENGINE.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      const out = path.join(OUT_DIR, `${pkg.name}-${VERSION}-engine-${engine.id}.zip`);
      zipDir(staging, out);
      const check = verifyZip(out, engine);
      const size = fs.statSync(out).size;
      results.push({ id: engine.id, out, size, check, files: files.length });
      console.log(`PACK ENGINE ${engine.id} ${(size / 1024 / 1024).toFixed(1)}MB ${check} files=${files.length}`);
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
  return results;
}

try {
  const results = main();
  console.log(`\nENGINE PACKS OK：${results.length} 个，输出目录 ${OUT_DIR}`);
} catch (error) {
  console.error(`ENGINE PACK FAILED: ${error.message}`);
  process.exit(1);
}
