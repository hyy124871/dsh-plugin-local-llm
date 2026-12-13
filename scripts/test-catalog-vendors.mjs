// 目录厂商回归：新厂商、量化档和关键字段必须真实可解析。
import assert from 'node:assert/strict';
import { FAMILIES, allFamilies, findFamily } from '../src/catalog.mjs';
import { pickQuantFiles } from '../src/download.mjs';

let checks = 0;
function ok(value, message) {
  assert.ok(value, message);
  checks += 1;
}

const ids = new Set();
for (const f of FAMILIES) {
  ok(f.id && !ids.has(f.id), `family id 重复或为空：${f.id}`);
  ids.add(f.id);
  ok(f.vendor && f.name && f.repo, `${f.id} 缺少 vendor/name/repo`);
  ok(Array.isArray(f.quants) && f.quants.length > 0, `${f.id} 没有量化档`);
  for (const q of f.quants) {
    ok(q.id && q.match, `${f.id} 的量化档缺少 id/match`);
    ok(Number(q.gb) > 0, `${f.id}/${q.id} 的体积必须大于 0`);
    ok(Number(q.bits) > 0, `${f.id}/${q.id} 的 bits 必须大于 0`);
  }
}

const openai = FAMILIES.filter((f) => f.vendor === 'OpenAI');
ok(openai.length >= 2, 'OpenAI 至少要有 20B 与 120B 两档');
ok(openai.every((f) => /^ggml-org\/gpt-oss-/.test(f.repo)), 'OpenAI 目录应指向 ggml-org 官方 GGUF');
ok(openai.some((f) => f.id === 'gpt-oss-20b' && f.quants.some((q) => q.id === 'MXFP4' && q.gb > 10)), '缺少 gpt-oss-20b MXFP4');
ok(openai.some((f) => f.id === 'gpt-oss-120b' && f.quants.some((q) => q.id === 'MXFP4' && q.gb > 50)), '缺少 gpt-oss-120b MXFP4');

const gemma = FAMILIES.filter((f) => f.vendor === 'Google');
ok(gemma.length >= 4, 'Gemma 4 至少要有 E2B/E4B/12B/31B 四档');
ok(gemma.every((f) => /^google\/gemma-4-/.test(f.repo)), 'Gemma 目录应指向 Google 官方 QAT GGUF');
ok(gemma.every((f) => f.quants.every((q) => q.id === 'Q4_0')), 'Gemma 官方档当前应使用 Q4_0');
ok(findFamily('gemma-4-12b', [], [])?.contextLength === 262144, 'Gemma 4 12B 应标记 256K 上下文');

const oss = findFamily('gpt-oss-20b', [], []);
const ossFiles = [
  { path: 'eagle3-gpt-oss-20b-BF16.gguf' },
  { path: 'eagle3-gpt-oss-20b-Q8_0.gguf' },
  { path: 'gpt-oss-20b-MXFP4.gguf' },
];
const ossPick = pickQuantFiles(ossFiles, oss.quants[0], oss);
ok(ossPick.length === 1 && ossPick[0].path === 'gpt-oss-20b-MXFP4.gguf', 'gpt-oss 匹配器应只命中 MXFP4 主文件，不能命中 eagle3 草稿');
const gemma12 = findFamily('gemma-4-12b', [], []);
const gemmaPick = pickQuantFiles([
  { path: 'gemma-4-12B-it-qat-q4_0.gguf' },
  { path: 'gemma-4-12B-it-qat-q4_0-mmproj.gguf' },
], gemma12.quants[0], gemma12);
ok(gemmaPick.length === 1 && gemmaPick[0].path === 'gemma-4-12B-it-qat-q4_0.gguf', 'Gemma 匹配器应排除 mmproj，只选主权重');

ok(allFamilies([], []).length === FAMILIES.length, 'allFamilies 默认应返回全部内置系列');

console.log(`CATALOG VENDORS PASS (${checks} checks, ${FAMILIES.length} families)`);
