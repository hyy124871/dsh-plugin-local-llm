// B10-020/021：模块循环依赖与边界检查。默认只读，不修改代码。
// 用法：node scripts/check-boundaries.mjs [--json]

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importGraph, findCycles, boundaryViolations } from './lib/eng-tools.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const graph = importGraph(path.join(ROOT, 'src'));
const cycles = findCycles(graph);

const rules = [
  { from: 'settings', deny: ['runtime', 'gateway', 'service', 'api-service', 'media-engine'] },
  { from: 'security', deny: ['runtime', 'gateway', 'service', 'api-service'] },
  { from: 'privacy', deny: ['runtime', 'gateway', 'service', 'api-service', 'media-engine'] },
  { from: 'gateway', deny: ['service'] },
];
const violations = boundaryViolations(graph, rules);

const result = {
  files: graph.size,
  edges: [...graph.values()].reduce((n, deps) => n + deps.length, 0),
  cycles: cycles.map((c) => c.cycle.map((f) => path.relative(ROOT, f))),
  violations: violations.map((v) => ({ from: v.from, to: v.to, file: path.relative(ROOT, v.file) })),
};

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`模块：${result.files} 个，导入边：${result.edges} 条`);
  if (!result.cycles.length) console.log('循环依赖：0');
  else for (const c of result.cycles) console.log('循环：' + c.join(' -> '));
  if (!result.violations.length) console.log('边界违规：0');
  else for (const v of result.violations) console.log(`边界违规：${v.from} -> ${v.to}（${v.file}）`);
}
if (result.cycles.length || result.violations.length) process.exitCode = 1;
