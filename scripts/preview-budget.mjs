// D5 收：用同一套 budgetView 生成三水位（30% / 70% / 95%）预览图。
// DSH 未运行时无法截真实面板，这里输出设计预览 SVG，数值与面板同源，不手填。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { budgetView, formatTokenCount } from '../src/budget.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TOTAL = 65536;
const cases = [
  { label: '30% 水位', used: 19660, output: 4096 },
  { label: '70% 水位', used: 45875, output: 4096 },
  { label: '95% 水位', used: 62259, output: 4096 },
];
const COLORS = { ok: '#22a06b', watch: '#d9911f', bad: '#e5484d', over: '#e5484d', unknown: '#8a8a8a' };
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const views = cases.map((c) => ({ ...c, view: budgetView({ usedTokens: c.used, outputTokens: c.output, contextLimit: TOTAL }) }));
const cardW = 368;
const cardH = 236;
const gap = 24;
const left = 32;
const top = 96;

const cards = views.map((c, i) => {
  const v = c.view;
  const x = left + i * (cardW + gap);
  const y = top;
  const color = COLORS[v.level] || COLORS.unknown;
  const barX = x + 20;
  const barY = y + 150;
  const barW = cardW - 40;
  const usedW = Math.round((Math.min(100, v.usedPct) / 100) * barW);
  const resW = Math.round((Math.min(100 - Math.min(100, v.usedPct), v.reservedPct) / 100) * barW);
  const advice = v.advice
    ? '<text x="' + (x + 20) + '" y="' + (y + 206) + '" font-size="12" fill="#e5484d">' + esc(v.advice) + '</text>'
    : '<text x="' + (x + 20) + '" y="' + (y + 206) + '" font-size="12" fill="#8a8a8a">未到 80%，不需要换会话</text>';
  return [
    '<g>',
    '<rect x="' + x + '" y="' + y + '" width="' + cardW + '" height="' + cardH + '" rx="12" fill="#ffffff" stroke="#e6e8ef"/>',
    '<text x="' + (x + 20) + '" y="' + (y + 30) + '" font-size="13" fill="#5a6070">最近一次请求 · ' + esc(c.label) + '</text>',
    '<circle cx="' + (x + cardW - 22) + '" cy="' + (y + 25) + '" r="6" fill="' + color + '"/>',
    '<text x="' + (x + 20) + '" y="' + (y + 72) + '" font-size="30" font-weight="700" fill="' + color + '">' + formatTokenCount(v.used) + '</text>',
    '<text x="' + (x + 106) + '" y="' + (y + 70) + '" font-size="12" fill="#8a8a8a">已用 / ' + formatTokenCount(v.total) + ' · ' + v.usedPct + '%</text>',
    '<text x="' + (x + 20) + '" y="' + (y + 104) + '" font-size="13" fill="#3f4552">剩余 ' + formatTokenCount(v.remaining) + '</text>',
    '<text x="' + (x + 150) + '" y="' + (y + 104) + '" font-size="13" fill="#3f4552">预测输出 ' + formatTokenCount(v.reserved) + '</text>',
    '<rect x="' + barX + '" y="' + barY + '" width="' + barW + '" height="9" rx="4.5" fill="#eceef4"/>',
    usedW > 0 ? '<rect x="' + barX + '" y="' + barY + '" width="' + usedW + '" height="9" rx="4.5" fill="' + color + '"/>' : '',
    resW > 0 ? '<rect x="' + (barX + usedW) + '" y="' + barY + '" width="' + resW + '" height="9" fill="rgba(128,128,128,0.42)"/>' : '',
    '<text x="' + (x + 20) + '" y="' + (y + 182) + '" font-size="12" fill="#5a6070">水位 ' + v.usedPct + '% · ' + (v.squeezed ? '输入+输出超上限，输出已收紧' : (v.tokenSource === 'exact' ? '精确计数' : '估算 1.7 字/token')) + '</text>',
    advice,
    '</g>',
  ].join('');
}).join('\n');

const svg = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<svg xmlns="http://www.w3.org/2000/svg" width="' + (left * 2 + cardW * 3 + gap * 2) + '" height="392" viewBox="0 0 ' + (left * 2 + cardW * 3 + gap * 2) + ' 392">',
  '<rect width="100%" height="100%" fill="#f5f6fa"/>',
  '<text x="' + left + '" y="38" font-family="system-ui, Segoe UI, Microsoft YaHei" font-size="20" font-weight="700" fill="#20232a">上下文预算 · 三水位预览（30% / 70% / 95%）</text>',
  '<text x="' + left + '" y="62" font-family="system-ui, Segoe UI, Microsoft YaHei" font-size="12" fill="#6b7280">同一 budgetView 计算 · 上限 ' + formatTokenCount(TOTAL) + '（运行时实际 n_ctx）· 预测输出 ' + formatTokenCount(cases[0].output) + '</text>',
  cards,
  '<text x="' + left + '" y="374" font-family="system-ui, Segoe UI, Microsoft YaHei" font-size="11" fill="#8a8a8a">设计预览：DSH 未运行，非面板实拍；数字直接来自 src/budget.mjs，不手填。</text>',
  '</svg>',
].join('\n');

const out = path.join(root, 'docs', 'iteration', 'budget-levels.svg');
fs.writeFileSync(out, svg, 'utf8');
for (const c of views) {
  const v = c.view;
  console.log(c.label + ' used=' + v.used + ' remaining=' + v.remaining + ' reserved=' + v.reserved + ' pct=' + v.usedPct + ' level=' + v.level + ' advice=' + (v.advice || '—'));
}
console.log('SVG ' + out);
