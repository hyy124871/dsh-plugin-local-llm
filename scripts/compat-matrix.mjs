// B10-012：生成兼容矩阵。当前机器信息来自 os，不做性能承诺。
// 用法：node scripts/compat-matrix.mjs

import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cpus = os.cpus();
const physical = new Set(cpus.map((c) => c.model)).size ? Math.max(1, Math.round(cpus.length / 2)) : 1;
const gb = (n) => Math.round((n / 1024 / 1024 / 1024) * 10) / 10;

const rows = [
  ['Windows 10 22H2', 'Node 22 LTS', '无独显 / 集显', 'CPU 后端，ngl=0', '已验证（当前机器同代）'],
  ['Windows 11 23H2+', 'Node 22 / 24', 'NVIDIA 2GB+', 'CUDA 优先，OOM 自动回 CPU', '部分验证（MX250 2GB）'],
  ['Windows 11', 'Node 24', 'AMD / Intel 集显', 'Vulkan 优先', '未实测，按 vendor 映射'],
  ['macOS 13+', 'Node 22', 'Apple Silicon', 'Metal', '未实测（无设备）'],
  ['Linux x64', 'Node 22', 'CPU', 'CPU 后端', '未实测（无设备）'],
];

const md = [
  '# 兼容矩阵',
  '',
  `> 当前机器：${os.platform()} ${os.release()} / Node ${process.version} / ${cpus.length} 线程（约 ${physical} 物理核）/ ${gb(os.totalmem())} GB 内存`,
  '',
  '| 系统 | Node | 显卡 | 后端策略 | 状态 |',
  '| --- | --- | --- | --- | --- |',
  ...rows.map((r) => `| ${r.join(' | ')} |`),
  '',
  '## 说明',
  '',
  '- 状态只描述仓库内测试与实测覆盖，不代表官方认证。',
  '- 未实测的组合按硬件厂商映射给出建议，首次启动仍会做 `/health` 与 `/props` 探测。',
  '- 2GB 显存机器建议 0.8B–4B Q4 量化；7B 以上优先 CPU 或磁盘流式。',
  '',
  `生成时间：${new Date().toISOString()}`,
  '',
].join('\n');
const out = path.join(ROOT, 'docs', 'compat-matrix.md');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, md, 'utf8');
console.log(`COMPAT MATRIX WROTE ${path.relative(ROOT, out)}`);
