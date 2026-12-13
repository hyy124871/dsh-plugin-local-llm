// B10-022：从 errors.mjs 生成错误码清单，并扫描源码里散落的字符串错误码。
// 用法：node scripts/error-catalog.mjs [--check]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ERROR_CODES } from '../src/errors.mjs';
import { listFiles } from './lib/eng-tools.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'docs', 'error-codes.md');
const files = listFiles(path.join(ROOT, 'src'), (f) => f.endsWith('.mjs'));

const codeRe = /\b(code|errorCode|type)\s*:\s*['"]([A-Z][A-Z0-9_]{3,})['"]/g;
const found = new Map();
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  let m;
  while ((m = codeRe.exec(text))) {
    const code = m[2];
    if (!found.has(code)) found.set(code, new Set());
    found.get(code).add(path.relative(ROOT, file));
  }
}

const known = Object.keys(ERROR_CODES);
const unknown = [...found.keys()].filter((c) => !known.includes(c)).sort();
const rows = known.map((code) => {
  const d = ERROR_CODES[code];
  return `| \`${code}\` | ${d.http} | ${d.retryable ? '是' : '否'} | ${d.suggestion.replace(/\|/g, '\\|')} |`;
});
const md = [
  '# 错误码清单',
  '',
  '> 由 `node scripts/error-catalog.mjs` 从 `src/errors.mjs` 自动生成，请勿手改。',
  '',
  '| 错误码 | HTTP | 可重试 | 用户建议 |',
  '| --- | ---: | --- | --- |',
  ...rows,
  '',
  '## 源码中出现的其他大写错误码',
  '',
  unknown.length ? unknown.map((c) => `- \`${c}\`：${[...found.get(c)].join('、')}`).join('\n') : '无。',
  '',
  `生成时间：${new Date().toISOString()}`,
  '',
].join('\n');

const check = process.argv.includes('--check');
if (check) {
  const old = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  const same = old.split('\n').filter((x) => !x.startsWith('生成时间：')).join('\n') === md.split('\n').filter((x) => !x.startsWith('生成时间：')).join('\n');
  console.log(same ? 'ERROR CATALOG OK' : 'ERROR CATALOG DRIFT');
  if (!same) process.exitCode = 1;
} else {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, md, 'utf8');
  console.log(`ERROR CATALOG WROTE ${path.relative(ROOT, OUT)} (${known.length} 条，未知 ${unknown.length} 条)`);
}
