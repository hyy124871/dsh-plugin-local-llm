// B10-014：打包前自检。校验 BUILD.json 声明的文件是否存在、src/lib/scripts/assets 数量是否漂移。
// 用法：node scripts/verify-pack.mjs [--strict]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { manifestDrift } from './lib/eng-tools.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const build = JSON.parse(fs.readFileSync(path.join(ROOT, 'BUILD.json'), 'utf8'));
const drift = manifestDrift(ROOT, build);

console.log(`BUILD.json：${build.version} ${build.builtAt || ''}`);
console.log(`声明文件：${build.files?.length || 0}；缺失：${drift.missingCount}`);
console.log(`实际数量：src ${drift.actual.srcFiles} / lib ${drift.actual.libFiles} / scripts ${drift.actual.scriptFiles} / assets ${drift.actual.assetFiles}`);
if (drift.missingCount) console.log('缺失示例：' + drift.missing.slice(0, 10).join('、'));
if (drift.drift.length) for (const line of drift.drift) console.log('数量漂移：' + line);
if (!drift.missingCount && !drift.drift.length) console.log('PACK MANIFEST OK');
if (process.argv.includes('--strict') && (drift.missingCount || drift.drift.length)) process.exitCode = 1;
