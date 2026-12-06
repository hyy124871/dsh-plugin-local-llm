// N21 便携包：把插件 + 内置运行时复制成可直接拷到另一台 Windows 的目录。
// 只复制运行所需文件，不打包用户模型（模型通常几十 GB，应单独放外置盘）。
// 用法：node scripts/portable.mjs [目标目录]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || path.join(root, 'dist', 'portable'));
const skip = new Set(['node_modules', 'dist', '.git', '.github', 'docs']);

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    if (skip.has(name)) continue;
    if (/\.zip$/i.test(name) || name === 'BUILD.json') continue;
    const src = path.join(from, name);
    const dst = path.join(to, name);
    const st = fs.lstatSync(src);
    if (st.isDirectory()) copyDir(src, dst);
    else if (st.isFile()) { fs.copyFileSync(src, dst); }
  }
}

fs.rmSync(out, { recursive: true, force: true });
copyDir(root, path.join(out, 'plugin'));
const data = path.join(out, 'data');
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(data, 'README.txt'), '这个目录是便携数据目录：模型、配置、日志都写在这里，不碰用户主目录。\n', 'utf8');
fs.writeFileSync(path.join(out, 'START-PORTABLE.cmd'), [
  '@echo off',
  'setlocal',
  'set "LOCAL_LLM_HOME=%~dp0data"',
  'echo 本地模型插件便携包',
  'echo 1. 把 plugin 目录作为 dsh-plugin-local-llm 放进 Harness 的 node_modules，或复制到 profile 的插件目录。',
  'echo 2. 启动 Harness；本插件会使用 %LOCAL_LLM_HOME% 作为数据目录。',
  'echo 3. 模型请放到 data\\models 或用界面里的“导入”选择外置盘。',
  'echo.',
  'echo 当前数据目录：%LOCAL_LLM_HOME%',
  'pause',
].join('\r\n'), 'utf8');
fs.writeFileSync(path.join(out, 'PORTABLE.json'), JSON.stringify({
  builtAt: new Date().toISOString(),
  dataDir: 'data',
  runtimeBundled: fs.existsSync(path.join(root, 'assets', 'runtime')),
  note: '模型不随包复制；运行时已包含 CPU/Vulkan/SD/diskinfer。',
}, null, 2), 'utf8');
const size = (function walk(dir) {
  let n = 0;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    n += st.isDirectory() ? walk(p) : st.size;
  }
  return n;
})(out);
console.log('PORTABLE PASS · ' + out + ' · ' + (size / 1024 / 1024).toFixed(1) + ' MiB');
