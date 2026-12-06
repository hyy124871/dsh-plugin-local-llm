// 5.2 排障诊断包：把状态、脱敏配置、日志尾部打成 zip，方便发给开发者。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DATA_DIR, ensureDir, writeJsonAtomicSync } from './settings.mjs';

const SECRET_KEYS = new Set(['apikey', 'hftoken', 'authorization', 'token', 'password', 'secret']);
const CONTENT_KEYS = new Set(['content', 'text', 'prompt', 'query', 'arguments', 'reasoning_content', 'tool_calls', 'messages']);

function redact(value, key = '') {
  if (value == null) return value;
  if (Array.isArray(value)) return value.map((x) => redact(x, key));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const low = k.toLowerCase();
      out[k] = SECRET_KEYS.has(low) ? '***' : CONTENT_KEYS.has(low) ? '[已脱敏]' : redact(v, k);
    }
    return out;
  }
  if (SECRET_KEYS.has(String(key).toLowerCase()) && typeof value === 'string') return value.slice(0, 3) + '***';
  return value;
}

function tail(file, maxLines = 200) {
  try {
    const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n').filter(Boolean);
    return text.slice(-maxLines).join('\n');
  } catch {
    return '';
  }
}

function redactJsonl(text) {
  return String(text || '').split('\n').filter(Boolean).map((line) => {
    try { return JSON.stringify(redact(JSON.parse(line))); } catch { return '[非 JSON 行已省略]'; }
  }).join('\n');
}

export function buildDiagnostics(snapshot) {
  const id = 'diag-' + new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(DATA_DIR, 'diagnostics', id);
  ensureDir(dir);
  writeJsonAtomicSync(path.join(dir, 'report.json'), redact(snapshot));
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'config.json'), 'utf8'));
    writeJsonAtomicSync(path.join(dir, 'config.redacted.json'), redact(cfg));
  } catch { /* ignore */ }
  const reqLog = path.join(DATA_DIR, 'logs', 'requests.jsonl');
  fs.writeFileSync(path.join(dir, 'requests-tail.jsonl'), redactJsonl(tail(reqLog, 400)), 'utf8');
  // 重放目录只写元信息，不把完整 messages 再复制进诊断包。
  try {
    const replayDir = path.join(DATA_DIR, 'replay');
    const rows = fs.readdirSync(replayDir).filter((n) => n.endsWith('.json')).slice(-50).map((n) => {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(replayDir, n), 'utf8'));
        return { id: j.id, at: j.at, model: j.payload?.model || '', messages: j.payload?.messages?.length || 0, tools: j.payload?.tools?.length || 0, stats: redact(j.stats || {}) };
      } catch { return { file: n, error: '解析失败' }; }
    });
    writeJsonAtomicSync(path.join(dir, 'replay-index.json'), rows);
  } catch { /* ignore */ }
  try { fs.copyFileSync(path.join(DATA_DIR, 'BUILD.json'), path.join(dir, 'BUILD.json')); } catch { /* ignore */ }
  const md = [
    '# 本地模型插件诊断包',
    '',
    '- 生成时间：' + new Date().toISOString(),
    '- 版本：' + (snapshot?.version || ''),
    '- 平台：' + (snapshot?.platform || ''),
    '- 服务器：' + (snapshot?.server?.status || '') + ' · ' + (snapshot?.server?.modelName || '') + ' · ctx ' + (snapshot?.server?.ctx || 0),
    '- 网关：' + (snapshot?.gateway?.running ? 'running' : 'stopped') + ' · 队列 ' + JSON.stringify(snapshot?.gateway?.queue || {}),
    '- 硬件：' + JSON.stringify(snapshot?.hardware || {}).slice(0, 1200),
    '',
    '配置里的 apiKey / hfToken / token 已脱敏为 ***。',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'README.md'), md, 'utf8');
  const zip = path.join(DATA_DIR, 'diagnostics', id + '.zip');
  const ps = spawnSync('powershell.exe', ['-NoProfile', '-Command', `Compress-Archive -Path '${dir.replace(/'/g, "''")}\\*' -DestinationPath '${zip.replace(/'/g, "''")}' -Force`], { windowsHide: true, encoding: 'utf8' });
  if (!fs.existsSync(zip)) {
    return { ok: false, dir, error: (ps.stderr || '').slice(0, 400) || '压缩失败' };
  }
  return { ok: true, dir, zip, bytes: fs.statSync(zip).size, name: path.basename(zip) };
}
