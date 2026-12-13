// 1000 条升级点台账：从原始清单解析编号，合并人工状态，生成 Markdown 与 CSV。
// 只陈述有代码/测试/文档证据的状态；没有证据的一律标“未开始”。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = path.join(ROOT, 'docs', '升级点1000-2026-12-07.md');
const STATUS = path.join(ROOT, 'docs', 'iteration', '1000-status.json');
const OUT_MD = path.join(ROOT, 'docs', 'iteration', '1000-ledger.md');
const OUT_CSV = path.join(ROOT, 'docs', 'iteration', '1000-ledger.csv');

const LABEL = { done: '已完成', partial: '部分完成', todo: '未开始' };

function parseSource() {
  const lines = fs.readFileSync(SOURCE, 'utf8').split(/\r?\n/);
  const items = [];
  let section = '未分组';
  let sectionTotal = 0;
  for (const line of lines) {
    const h = line.match(/^## ([A-Z]\d+)\s+(.+?)（(\d+)\s*条）/);
    if (h) { section = h[1]; sectionTotal = Number(h[3]); continue; }
    const m = line.match(/^- \*\*([A-Z]\d+-\d{3})\s+(.+?)\*\*｜(.*)$/);
    if (m) items.push({ section, id: m[1], title: m[2].trim(), desc: m[3].trim() });
  }
  const bySection = {};
  for (const it of items) bySection[it.section] = (bySection[it.section] || 0) + 1;
  const bad = Object.entries(bySection).filter(([s, n]) => {
    const h = lines.find((l) => l.startsWith('## ' + s + ' '));
    const expect = Number((h || '').match(/（(\d+)\s*条）/)?.[1] || 0);
    return expect && n !== expect;
  });
  if (items.length !== 1000) throw new Error('解析到 ' + items.length + ' 条，预期 1000 条');
  if (bad.length) throw new Error('章节条数不一致：' + bad.map(([s, n]) => s + '=' + n).join(', '));
  return items;
}

const items = parseSource();
const status = JSON.parse(fs.readFileSync(STATUS, 'utf8'));
const known = new Set(items.map((x) => x.id));
for (const bucket of ['done', 'partial', 'todo']) {
  for (const id of Object.keys(status[bucket] || {})) {
    if (!known.has(id)) throw new Error('状态表含不存在的编号：' + id);
  }
}
const stateOf = (id) => (status.done[id] ? 'done' : status.partial[id] ? 'partial' : 'todo');
const noteOf = (id) => status.done[id] || status.partial[id] || status.todo[id] || '';

const counts = { done: 0, partial: 0, todo: 0 };
const sections = [];
for (const it of items) {
  it.state = stateOf(it.id);
  it.note = noteOf(it.id);
  counts[it.state] += 1;
  let sec = sections.find((s) => s.id === it.section);
  if (!sec) { sec = { id: it.section, total: 0, done: 0, partial: 0, todo: 0, items: [] }; sections.push(sec); }
  sec.total += 1;
  sec[it.state] += 1;
  sec.items.push(it);
}

const pct = (n) => (n / 10).toFixed(1) + '%';
const lines = [];
lines.push('# 1000 条升级点台账');
lines.push('');
lines.push('> 原始清单：`docs/升级点1000-2026-12-07.md`；实施方案：`docs/升级点1000-实施方案-2026-12-09.md`。');
lines.push('> 本台账只记录有代码、测试或文档证据的条目；“部分完成”表示已有实现但验收条件未全部满足；其余为未开始。');
lines.push('> 状态更新：' + (status.updatedAt || '') + '。总数 1000 条，不是一次性可交付清单。');
lines.push('');
lines.push('## 总览');
lines.push('');
lines.push('| 状态 | 条数 | 占比 |');
lines.push('| --- | ---: | ---: |');
for (const k of ['done', 'partial', 'todo']) lines.push('| ' + LABEL[k] + ' | ' + counts[k] + ' | ' + pct(counts[k]) + ' |');
lines.push('| 合计 | ' + items.length + ' | 100.0% |');
lines.push('');
lines.push('## 分模块');
lines.push('');
lines.push('| 模块 | 总数 | 已完成 | 部分完成 | 未开始 |');
lines.push('| --- | ---: | ---: | ---: | ---: |');
for (const sec of sections) lines.push('| ' + sec.id + ' | ' + sec.total + ' | ' + sec.done + ' | ' + sec.partial + ' | ' + sec.todo + ' |');
lines.push('');
for (const sec of sections) {
  lines.push('## ' + sec.id + '（' + sec.total + ' 条）');
  lines.push('');
  lines.push('| 编号 | 条目 | 状态 | 证据 / 缺口 |');
  lines.push('| --- | --- | --- | --- |');
  for (const it of sec.items) {
    lines.push('| ' + it.id + ' | ' + it.title.replace(/\|/g, '\\|') + ' | ' + LABEL[it.state] + ' | ' + String(it.note).replace(/\|/g, '\\|') + ' |');
  }
  lines.push('');
}
const mdText = lines.join('\n');
const esc = (s) => '"' + String(s).replace(/"/g, '""') + '"';
const csv = ['\uFEFF编号,模块,条目,状态,证据/缺口'];
for (const it of items) csv.push([it.id, it.section, it.title, LABEL[it.state], it.note].map(esc).join(','));
const csvText = csv.join('\r\n');

if (process.argv.includes('--check')) {
  const same = (file, text, crlf) => {
    if (!fs.existsSync(file)) return false;
    const old = fs.readFileSync(file, 'utf8');
    return (crlf ? old.replace(/\r\n/g, '\n') : old) === (crlf ? text.replace(/\r\n/g, '\n') : text);
  };
  const mdOk = same(OUT_MD, mdText, false);
  const csvOk = same(OUT_CSV, csvText, true);
  if (!mdOk || !csvOk) {
    console.error('LEDGER CHECK FAIL：台账未同步，请运行 node scripts/ledger.mjs');
    process.exit(1);
  }
  console.log('LEDGER CHECK OK 1000 条；已完成 ' + counts.done + '，部分完成 ' + counts.partial + '，未开始 ' + counts.todo);
  process.exit(0);
}

fs.writeFileSync(OUT_MD, mdText, 'utf8');
fs.writeFileSync(OUT_CSV, csvText, 'utf8');

console.log('LEDGER OK 1000 条；已完成 ' + counts.done + '，部分完成 ' + counts.partial + '，未开始 ' + counts.todo);
console.log('输出：' + path.relative(ROOT, OUT_MD) + ' / ' + path.relative(ROOT, OUT_CSV));
