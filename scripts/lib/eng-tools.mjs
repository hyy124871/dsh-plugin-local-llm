// B10 工程化工具的纯函数库：导入图、循环依赖、边界规则、技术债、V8 覆盖率、清单漂移。
// 只使用 Node 内置模块；脚本和测试共用，避免每个脚本各写一套正则。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function listFiles(root, filter = () => true) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (['node_modules', '.git', 'dist', 'build'].includes(ent.name)) continue;
        stack.push(full);
      } else if (ent.isFile() && filter(full)) out.push(full);
    }
  }
  return out.sort();
}

/** 提取静态 import / export from / 动态 import('...') 的相对说明符。 */
export function parseImports(source) {
  const text = String(source || '');
  const specs = new Set();
  const patterns = [
    /\bimport\s+[^'"]*from\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bexport\s+[^'"]*from\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(text))) specs.add(m[1]);
  }
  return [...specs];
}

/** graph: Map<file, string[]>；返回 [{cycle:[...]}]，每个环只报一次。 */
export function findCycles(graph) {
  const visiting = new Set();
  const visited = new Set();
  const stack = [];
  const cycles = [];
  const seen = new Set();

  function dfs(node) {
    if (visiting.has(node)) {
      const idx = stack.indexOf(node);
      const cycle = stack.slice(idx).concat(node);
      const key = [...new Set(cycle)].sort().join('|');
      if (!seen.has(key)) { seen.add(key); cycles.push({ cycle }); }
      return;
    }
    if (visited.has(node)) return;
    visiting.add(node);
    stack.push(node);
    for (const next of graph.get(node) || []) dfs(next);
    stack.pop();
    visiting.delete(node);
    visited.add(node);
  }

  for (const node of graph.keys()) dfs(node);
  return cycles;
}

/** rules: [{from:'settings', deny:['runtime','gateway']}]；返回违规边。 */
export function boundaryViolations(graph, rules = []) {
  const out = [];
  for (const [file, deps] of graph.entries()) {
    const from = path.basename(file, path.extname(file));
    for (const rule of rules) {
      if (rule.from !== from) continue;
      for (const dep of deps) {
        const to = path.basename(dep, path.extname(dep));
        if ((rule.deny || []).includes(to)) out.push({ from, to, file, dep });
      }
    }
  }
  return out;
}

/** 从 src 目录构建相对导入图；只保留仓库内文件。 */
export function importGraph(srcDir) {
  const files = listFiles(srcDir, (f) => f.endsWith('.mjs'));
  const known = new Set(files.map((f) => path.resolve(f)));
  const graph = new Map();
  for (const file of files) {
    const deps = [];
    for (const spec of parseImports(fs.readFileSync(file, 'utf8'))) {
      if (!spec.startsWith('.')) continue;
      const target = path.resolve(path.dirname(file), spec);
      if (known.has(target)) deps.push(target);
    }
    graph.set(path.resolve(file), deps);
  }
  return graph;
}

export function scanDebt(source, file = '') {
  const rows = [];
  const re = /\b(TODO|FIXME|HACK|XXX)\b[：:\s-]{0,3}(.{0,160})/g;
  let m;
  while ((m = re.exec(String(source || '')))) {
    rows.push({ file, kind: m[1], text: m[2].trim(), index: m.index });
  }
  return rows;
}

/** V8 覆盖率：目录由 NODE_V8_COVERAGE 生成，按函数是否执行统计（字节覆盖率会把模块顶层算成 100%，不适合做质量门槛）。 */
export function coverageSummary(coverageDir, srcDir) {
  const srcRoot = path.resolve(srcDir) + path.sep;
  const files = new Map();
  const jsons = listFiles(coverageDir, (f) => f.endsWith('.json'));
  for (const json of jsons) {
    let data;
    try { data = JSON.parse(fs.readFileSync(json, 'utf8')); } catch { continue; }
    for (const row of data.result || []) {
      let file = '';
      try { file = fileURLToPath(row.url); } catch { continue; }
      if (!path.resolve(file).startsWith(srcRoot)) continue;
      if (!files.has(file)) files.set(file, new Map());
      const fns = files.get(file);
      for (const fn of row.functions || []) {
        const key = `${fn.functionName || '(anonymous)'}@${fn.ranges?.[0]?.startOffset ?? 0}`;
        const hit = (fn.ranges || []).some((r) => Number(r.count) > 0);
        const prev = fns.get(key);
        fns.set(key, { name: fn.functionName || '(anonymous)', hit: hit || Boolean(prev?.hit), start: fn.ranges?.[0]?.startOffset ?? 0 });
      }
    }
  }
  const rows = [];
  let allFns = 0;
  let allHit = 0;
  for (const [file, fns] of files.entries()) {
    const list = [...fns.values()];
    const hit = list.filter((f) => f.hit).length;
    allFns += list.length;
    allHit += hit;
    rows.push({
      file: path.relative(srcDir, file),
      functions: list.length,
      hit,
      percent: list.length ? Math.round((hit / list.length) * 1000) / 10 : 0,
      missed: list.filter((f) => !f.hit).slice(0, 20).map((f) => f.name),
    });
  }
  rows.sort((a, b) => a.percent - b.percent);
  return { files: rows, totalPercent: allFns ? Math.round((allHit / allFns) * 1000) / 10 : 0, functions: allFns, hitFunctions: allHit };
}

/** BUILD.json 与工作区实际文件对比；返回缺失、数量漂移。 */
export function manifestDrift(root, build) {
  const missing = [];
  for (const row of build?.files || []) {
    if (!fs.existsSync(path.join(root, row.path))) missing.push(row.path);
  }
  const count = (dir) => listFiles(path.join(root, dir)).filter((f) => !f.includes(`${path.sep}node_modules${path.sep}`)).length;
  const actual = { srcFiles: count('src'), libFiles: count('lib'), scriptFiles: count('scripts'), assetFiles: count('assets') };
  return {
    missing: missing.slice(0, 50),
    missingCount: missing.length,
    declared: { srcFiles: build?.srcFiles ?? null, runtimeFiles: build?.runtimeFiles ?? null, totalFiles: build?.totalFiles ?? null },
    actual,
    drift: [
      build?.srcFiles != null && build.srcFiles !== actual.srcFiles ? `src: BUILD ${build.srcFiles} / 实际 ${actual.srcFiles}` : '',
      build?.totalFiles != null && build.totalFiles < actual.srcFiles + actual.libFiles + actual.scriptFiles ? `total: BUILD ${build.totalFiles} / 实际源码+脚本 ${actual.srcFiles + actual.libFiles + actual.scriptFiles}` : '',
    ].filter(Boolean),
  };
}
