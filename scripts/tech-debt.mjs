// B10-040：扫描 TODO/FIXME/HACK，生成技术债清单。
// 用法：node scripts/tech-debt.mjs [--check]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFiles, scanDebt } from './lib/eng-tools.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dirs = ['src', 'lib', 'scripts'];
const rows = [];
for (const dir of dirs) {
  for (const file of listFiles(path.join(ROOT, dir), (f) => /\.(mjs|js)$/.test(f))) {
    rows.push(...scanDebt(fs.readFileSync(file, 'utf8'), path.relative(ROOT, file)));
  }
}
rows.sort((a, b) => a.file.localeCompare(b.file) || a.index - b.index);
const byKind = rows.reduce((m, r) => { m[r.kind] = (m[r.kind] || 0) + 1; return m; }, {});
const md = [
  '# 技术债清单',
  '',
  `> 由 \`node scripts/tech-debt.mjs\` 扫描 TODO / FIXME / HACK / XXX 生成。当前 ${rows.length} 条。`,
  '',
  `按类型：${Object.entries(byKind).map(([k, v]) => `${k} ${v}`).join('，') || '无'}`,
  '',
  '| 文件 | 类型 | 内容 |',
  '| --- | --- | --- |',
  ...rows.map((r) => `| \`${r.file}\` | ${r.kind} | ${String(r.text).replace(/\|/g, '\\|')} |`),
  '',
].join('\n');

const out = path.join(ROOT, 'docs', 'tech-debt.md');
if (process.argv.includes('--check')) {
  const old = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
  const same = old.split('\n').filter((x) => !x.startsWith('> 由')).join('\n') === md.split('\n').filter((x) => !x.startsWith('> 由')).join('\n');
  console.log(same ? 'TECH DEBT OK' : 'TECH DEBT DRIFT');
  if (!same) process.exitCode = 1;
} else {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, md, 'utf8');
  console.log(`TECH DEBT WROTE ${path.relative(ROOT, out)} (${rows.length} 条)`);
}
