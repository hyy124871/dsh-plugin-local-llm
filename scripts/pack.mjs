#!/usr/bin/env node
/**
 * D6 打包自检。
 *
 * 用法：
 *   node scripts/pack.mjs --with-runtime
 *   node scripts/pack.mjs --without-runtime
 *   node scripts/pack.mjs --with-runtime --no-zip   # 只做清单/依赖自检
 *
 * 四道主校验：
 *   1. package.json 的 main 入口存在
 *   2. 从入口出发的 import 图闭合，且覆盖 src 下全部模块
 *   3. 源目录 src 文件数与打包/解压后的 src 文件数一致
 *   4. assets/runtime 文件数 >= 50（withRuntime 时）
 *
 * 打包后还会：
 *   - 生成 BUILD.json（version / builtAt / commit / files[].sha256 / withRuntime）
 *   - 解压到临时目录，逐文件校验 sha256
 *   - 在解压目录里真实执行 import('./src/index.mjs')
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(ROOT, 'src');
const RUNTIME_DIR = path.join(ROOT, 'assets', 'runtime');
const MEDIA_RUNTIME_DIR = path.join(RUNTIME_DIR, 'media');
const ROOT_FILES = ['package.json', 'README.md', 'INSTALL.md', 'RELEASE_NOTES.md', 'CHANGELOG.md', 'LICENSE', 'cordis.patch.yml'];
const ROOT_DIRS = ['src', 'lib', 'scripts', 'docs/iteration', 'assets'];

function fail(message) {
  throw new Error(`PACK CHECK FAILED: ${message}`);
}

function relOf(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function walkDir(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  function visit(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else if (entry.isFile()) {
        out.push(full);
      }
    }
  }
  visit(dir);
  return out;
}

function hasFileNamed(dir, name) {
  return walkDir(dir).some((file) => path.basename(file).toLowerCase() === name.toLowerCase());
}

function parseArgs(argv) {
  const opts = { withRuntime: false, zip: true, out: null, expectSrc: null };
  for (const arg of argv) {
    if (arg === '--with-runtime') opts.withRuntime = true;
    else if (arg === '--without-runtime') opts.withRuntime = false;
    else if (arg === '--no-zip') opts.zip = false;
    else if (arg.startsWith('--out=')) opts.out = arg.slice('--out='.length);
    else if (arg.startsWith('--expect-src=')) opts.expectSrc = Number(arg.slice('--expect-src='.length));
    else if (arg === '--help' || arg === '-h') {
      console.log('用法: node scripts/pack.mjs [--with-runtime|--without-runtime] [--no-zip] [--out=xxx.zip]');
      process.exit(0);
    } else {
      fail(`未知参数 ${arg}`);
    }
  }
  if (opts.expectSrc !== null && (!Number.isInteger(opts.expectSrc) || opts.expectSrc <= 0)) {
    fail('--expect-src 必须是正整数');
  }
  return opts;
}

function gitCommit() {
  const headFile = path.join(ROOT, '.git', 'HEAD');
  if (!fs.existsSync(headFile)) return 'unknown';
  const head = fs.readFileSync(headFile, 'utf8').trim();
  if (/^[0-9a-f]{40}$/i.test(head)) return head.toLowerCase();
  if (head.startsWith('ref: ')) {
    const refFile = path.join(ROOT, '.git', head.slice(5).trim());
    if (fs.existsSync(refFile)) return fs.readFileSync(refFile, 'utf8').trim().toLowerCase();
  }
  const packedFile = path.join(ROOT, '.git', 'packed-refs');
  if (fs.existsSync(packedFile)) {
    const ref = head.startsWith('ref: ') ? head.slice(5).trim() : '';
    for (const line of fs.readFileSync(packedFile, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^([0-9a-f]{40})\s+(\S+)$/i);
      if (match && match[2] === ref) return match[1].toLowerCase();
    }
  }
  return 'unknown';
}

function resolveImport(fromFile, spec) {
  const raw = spec.split(/[?#]/)[0];
  if (!raw.startsWith('.')) return { external: true, target: null };
  const base = path.resolve(path.dirname(fromFile), raw);
  const candidates = [base, `${base}.mjs`, `${base}.js`, `${base}.json`, path.join(base, 'index.mjs'), path.join(base, 'index.js')];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return { external: false, target: candidate };
  }
  return { external: false, target: null };
}

function assertImportGraph(entry) {
  const allSrc = walkDir(SRC_DIR).filter((file) => file.endsWith('.mjs'));
  if (!allSrc.length) fail('src 下没有 .mjs 模块');
  const seen = new Set();
  const pending = [entry];
  const missing = [];
  const importRe = /(?:import|export)\s+(?:[\s\S]{0,300}?\sfrom\s*)?['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]/g;

  while (pending.length) {
    const file = pending.pop();
    const normalized = path.resolve(file);
    if (seen.has(normalized)) continue;
    if (!fs.existsSync(normalized)) {
      missing.push(`${relOf(normalized)} (不存在)`);
      continue;
    }
    seen.add(normalized);
    const text = fs.readFileSync(normalized, 'utf8');
    let match;
    while ((match = importRe.exec(text))) {
      const spec = (match[1] || match[2] || '').trim();
      if (!spec) continue;
      const resolved = resolveImport(normalized, spec);
      if (resolved.external) continue;
      if (!resolved.target) {
        missing.push(`${relOf(normalized)} -> ${spec}`);
        continue;
      }
      if (resolved.target.startsWith(SRC_DIR + path.sep)) pending.push(resolved.target);
    }
  }

  if (missing.length) fail(`import 图不闭合:\n- ${missing.join('\n- ')}`);
  const unseen = allSrc.filter((file) => !seen.has(path.resolve(file)));
  if (unseen.length) fail(`入口未覆盖以下 src 模块:\n- ${unseen.map(relOf).join('\n- ')}`);
  return { modules: allSrc.length, seen: seen.size };
}

function collectFiles(withRuntime) {
  const files = [];
  for (const name of ROOT_FILES) {
    const full = path.join(ROOT, name);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) files.push(full);
  }
  for (const name of ROOT_DIRS) {
    const full = path.join(ROOT, name);
    if (!fs.existsSync(full)) continue;
    for (const file of walkDir(full)) {
      if (!withRuntime && file.startsWith(RUNTIME_DIR + path.sep)) continue;
      files.push(file);
    }
  }
  return [...new Set(files)].sort((a, b) => relOf(a).localeCompare(relOf(b)));
}

function buildManifest(pkg, entry, withRuntime, files, srcCount, runtimeCount) {
  const fileEntries = files.map((file) => ({
    path: relOf(file),
    bytes: fs.statSync(file).size,
    sha256: sha256(file),
  }));
  return {
    name: pkg.name,
    version: pkg.version,
    displayName: pkg.displayName || pkg.name,
    builtAt: new Date().toISOString(),
    // 没有 git 命令/未提交时不能把旧 HEAD 冒充当前源码；后缀标出这是本地工作树构建。
    commit: (() => { const c = gitCommit(); return c === 'unknown' ? c : c + '-local'; })(),
    withRuntime,
    entry: relOf(entry),
    srcFiles: srcCount,
    runtimeFiles: runtimeCount,
    // totalFiles 与 files 清单同口径：BUILD.json 自身不参与 sha256 清单。
    totalFiles: fileEntries.length,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    files: fileEntries,
  };
}

function treeRel(treeRoot, file) {
  return path.relative(treeRoot, file).split(path.sep).join('/');
}

function verifyTree(treeRoot, manifest, label) {
  const all = walkDir(treeRoot).filter((file) => treeRel(treeRoot, file) !== 'BUILD.json');
  if (all.length !== manifest.files.length) {
    fail(`${label}: 文件数 ${all.length} != BUILD.json 记录 ${manifest.files.length}`);
  }
  for (const entry of manifest.files) {
    const full = path.join(treeRoot, entry.path);
    if (!fs.existsSync(full)) fail(`${label}: 缺少 ${entry.path}`);
    if (sha256(full) !== entry.sha256) fail(`${label}: sha256 不匹配 ${entry.path}`);
  }
  const srcFiles = all.filter((file) => treeRel(treeRoot, file).startsWith('src/'));
  if (srcFiles.length !== manifest.srcFiles) fail(`${label}: src 文件数 ${srcFiles.length} != ${manifest.srcFiles}`);
  const runtimeFiles = all.filter((file) => treeRel(treeRoot, file).startsWith('assets/runtime/'));
  if (manifest.withRuntime) {
    if (runtimeFiles.length < 130) fail(`${label}: assets/runtime 仅 ${runtimeFiles.length} 个文件，要求 >= 130`);
    if (runtimeFiles.length !== manifest.runtimeFiles) fail(`${label}: runtime 文件数 ${runtimeFiles.length} != ${manifest.runtimeFiles}`);
  } else if (runtimeFiles.length) {
    fail(`${label}: no-runtime 包仍含 assets/runtime（${runtimeFiles.length} 个）`);
  }
  return { total: all.length, src: srcFiles.length, runtime: runtimeFiles.length };
}

function importCheck(treeRoot, entryRel) {
  const entry = path.join(treeRoot, entryRel);
  if (!fs.existsSync(entry)) fail(`解压后入口不存在 ${entryRel}`);
  const code = `import(${JSON.stringify(pathToFileURL(entry).href)}).then(() => console.log('import ok')).catch((error) => { console.error(error); process.exit(1); })`;
  execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: treeRoot, stdio: 'inherit' });
}

function copyTree(files, dest, pkg, manifest) {
  for (const file of files) {
    const target = path.join(dest, relOf(file));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(file, target);
  }
  fs.writeFileSync(path.join(dest, 'BUILD.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

function zipDir(src, out) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (fs.existsSync(out)) fs.rmSync(out, { force: true });
  if (process.platform === 'win32') {
    const psQuote = (value) => `'${value.replace(/'/g, "''")}'`;
    const script = `$ErrorActionPreference = 'Stop'; Compress-Archive -Path ${psQuote(path.join(src, '*'))} -DestinationPath ${psQuote(out)} -CompressionLevel Optimal -Force`;
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'inherit' });
    return;
  }
  try {
    execFileSync('zip', ['-qr', out, '.'], { cwd: src, stdio: 'inherit' });
  } catch (error) {
    fail(`当前平台没有可用的 zip 命令；请安装 zip，或加 --no-zip 只做自检。${error.message}`);
  }
}

function unzipDir(zip, dest) {
  fs.mkdirSync(dest, { recursive: true });
  if (process.platform === 'win32') {
    const psQuote = (value) => `'${value.replace(/'/g, "''")}'`;
    const script = `$ErrorActionPreference = 'Stop'; Expand-Archive -LiteralPath ${psQuote(zip)} -DestinationPath ${psQuote(dest)} -Force`;
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'inherit' });
    return;
  }
  try {
    execFileSync('unzip', ['-q', zip, '-d', dest], { stdio: 'inherit' });
  } catch (error) {
    fail(`当前平台没有可用的 unzip 命令：${error.message}`);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const pkg = readJson(path.join(ROOT, 'package.json'));
  const entryRel = pkg.main || 'src/index.mjs';
  const entry = path.resolve(ROOT, entryRel);
  if (!fs.existsSync(entry) || !fs.statSync(entry).isFile()) fail(`入口不存在：${entryRel}`);

  const graph = assertImportGraph(entry);
  const srcCount = walkDir(SRC_DIR).filter((file) => file.endsWith('.mjs')).length;
  if (opts.expectSrc !== null && srcCount !== opts.expectSrc) fail(`src 文件数 ${srcCount} != --expect-src ${opts.expectSrc}`);
  if (opts.withRuntime) {
    const runtimeCount = walkDir(RUNTIME_DIR).length;
    if (runtimeCount < 130) fail(`assets/runtime 仅 ${runtimeCount} 个文件，要求 >= 130（CPU + Vulkan + 媒体引擎）`);
    if (!hasFileNamed(path.join(RUNTIME_DIR, 'win-cpu'), 'llama-server.exe')) {
      fail('assets/runtime/win-cpu 缺少 llama-server.exe');
    }
    if (!hasFileNamed(path.join(RUNTIME_DIR, 'win-vulkan'), 'llama-server.exe')) {
      fail('assets/runtime/win-vulkan 缺少 llama-server.exe');
    }
    if (!hasFileNamed(MEDIA_RUNTIME_DIR, 'sd-cli.exe')) {
      fail('assets/runtime/media 缺少 sd-cli.exe');
    }
    if (!hasFileNamed(path.join(MEDIA_RUNTIME_DIR, 'sd-legacy'), 'sd-cli.exe')) {
      fail('assets/runtime/media/sd-legacy 缺少 sd-cli.exe');
    }
    if (!fs.existsSync(path.join(RUNTIME_DIR, 'diskinfer', 'win-x64', 'disktui.exe'))) {
      fail('assets/runtime 缺少 diskinfer/win-x64/disktui.exe');
    }
  }

  const files = collectFiles(opts.withRuntime);
  if (!files.length) fail('没有可打包文件');
  const runtimeCount = opts.withRuntime ? walkDir(RUNTIME_DIR).length : 0;
  const out = path.resolve(ROOT, opts.out || `dsh-plugin-local-llm-${pkg.version}-${opts.withRuntime ? 'with-runtime' : 'no-runtime'}.zip`);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pack-stage-'));
  const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pack-extract-'));

  try {
    const manifest = buildManifest(pkg, entry, opts.withRuntime, files, srcCount, runtimeCount);
    fs.writeFileSync(path.join(ROOT, 'BUILD.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    copyTree(files, staging, pkg, manifest);
    const stagingStats = verifyTree(staging, manifest, 'staging');
    importCheck(staging, entryRel);
    console.log(`[1/4] 入口 ${entryRel} OK`);
    console.log(`[2/4] import 图闭合 ${graph.modules}/${graph.modules} 模块`);
    console.log(`[3/4] src ${stagingStats.src}/${srcCount} 文件，BUILD.json ${manifest.files.length} 条 sha256`);
    console.log(`[4/4] runtime ${stagingStats.runtime} 文件${opts.withRuntime ? '（>=130）' : '（no-runtime）'}`);

    if (!opts.zip) {
      console.log(`PACK CHECK PASS (no-zip) staging=${staging}`);
      return;
    }

    zipDir(staging, out);
    unzipDir(out, extractDir);
    const extractStats = verifyTree(extractDir, manifest, 'extract');
    importCheck(extractDir, entryRel);
    const zipBytes = fs.statSync(out).size;
    console.log(`PACK PASS`);
    console.log(`zip=${out}`);
    console.log(`zipBytes=${zipBytes}`);
    console.log(`src=${extractStats.src} runtime=${extractStats.runtime} files=${extractStats.total}+BUILD.json`);
    console.log(`BUILD.json builtAt=${manifest.builtAt} commit=${manifest.commit}`);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
    fs.rmSync(extractDir, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(error?.stack || error?.message || error);
  process.exit(1);
}
