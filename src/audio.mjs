// N18 本地转写 / TTS / 字幕时间轴：检测外部二进制，存在才执行。
// 不捆绑 whisper.cpp / piper 权重，避免再次把安装包吹到几百 MB；路径在设置里可填。

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DATA_DIR, ensureDir, loadConfig, expandHome } from './settings.mjs';

const OUT_DIR = path.join(DATA_DIR, 'audio');

function existsExe(p) {
  try { return Boolean(p) && fs.statSync(p).isFile(); } catch { return false; }
}

function candidate(cfg, key, names) {
  const direct = expandHome(String(cfg.audio?.[key] || '').trim());
  if (existsExe(direct)) return direct;
  const dirs = [path.join(DATA_DIR, 'audio', 'bin'), path.join(DATA_DIR, 'runtime', 'media', 'audio')];
  for (const dir of dirs) {
    for (const n of names) {
      const p = path.join(dir, n);
      if (existsExe(p)) return p;
    }
  }
  return '';
}

export function audioStatus(cfg = loadConfig()) {
  const whisper = candidate(cfg, 'whisperExe', ['whisper-cli.exe', 'whisper.exe', 'main.exe']);
  const piper = candidate(cfg, 'piperExe', ['piper.exe']);
  const ffmpeg = candidate(cfg, 'ffmpegExe', ['ffmpeg.exe']);
  // 包内 Runtime 带 llama-tts.exe，但缺少 llama-tts-impl.dll 时无法运行；不要把它
  // 当成“已就绪”，否则用户点合成只会拿到一个 DLL 缺失错误。
  const builtinDir = path.join(DATA_DIR, 'runtime', 'media', 'audio');
  const builtinExe = [path.join(builtinDir, 'llama-tts.exe'), path.join(DATA_DIR, 'audio', 'bin', 'llama-tts.exe')].find(existsExe) || '';
  const builtinDll = builtinExe ? path.join(path.dirname(builtinExe), 'llama-tts-impl.dll') : '';
  const builtinReady = Boolean(builtinExe && existsExe(builtinDll));
  return {
    whisper: { available: Boolean(whisper), exe: whisper, model: expandHome(String(cfg.audio?.whisperModel || '').trim()) },
    piper: { available: Boolean(piper), exe: piper, model: expandHome(String(cfg.audio?.piperModel || '').trim()) },
    builtinTts: {
      available: builtinReady,
      exe: builtinExe,
      reason: builtinExe && !builtinReady ? '找到 llama-tts.exe 但缺少 llama-tts-impl.dll；请改用 piper 或补齐 DLL' : (builtinReady ? '' : '未找到内置 llama-tts'),
    },
    ffmpeg: { available: Boolean(ffmpeg), exe: ffmpeg },
    note: 'whisper.cpp 与 piper 的二进制/模型需用户自备；插件只负责调用，不伪造转写结果。',
  };
}

function run(exe, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { windowsHide: true, cwd: opts.cwd || DATA_DIR });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error('音频任务超时'));
    }, Math.max(1000, Number(opts.timeoutMs) || 20 * 60 * 1000));
    child.stdout.on('data', (b) => { out += b.toString(); if (out.length > 4 * 1024 * 1024) out = out.slice(-2 * 1024 * 1024); });
    child.stderr.on('data', (b) => { err += b.toString(); if (err.length > 4 * 1024 * 1024) err = err.slice(-2 * 1024 * 1024); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error('退出码 ' + code + ': ' + err.slice(-400)));
      else resolve({ stdout: out, stderr: err });
    });
    if (opts.stdin) child.stdin.end(opts.stdin);
    else child.stdin.end();
  });
}

export async function transcribe(file, opts = {}) {
  const cfg = loadConfig();
  const st = audioStatus(cfg);
  if (!st.whisper.available) throw new Error('没有找到 whisper-cli.exe；到「音频」页填路径');
  const input = expandHome(String(file || '').trim());
  if (!fs.existsSync(input)) throw new Error('音频文件不存在：' + input);
  if (!st.whisper.model || !fs.existsSync(st.whisper.model)) throw new Error('缺少 whisper 模型文件；到「音频」页填 ggml 模型路径');
  ensureDir(OUT_DIR);
  const prefix = path.join(OUT_DIR, 'asr-' + Date.now().toString(36));
  await run(st.whisper.exe, ['-m', st.whisper.model, '-f', input, '-osrt', '-otxt', '-of', prefix], {
    timeoutMs: Number(opts.timeoutMs) || 60 * 60 * 1000,
  });
  const srt = prefix + '.srt';
  const txt = prefix + '.txt';
  let text = '';
  try { text = fs.readFileSync(txt, 'utf8'); } catch { /* ignore */ }
  return { ok: true, srt: fs.existsSync(srt) ? srt : '', txt: fs.existsSync(txt) ? txt : '', text: text.slice(0, 4000) };
}

export function audioOutputPath(name) {
  const base = path.basename(String(name || ''));
  if (!/^[\w.\-]+\.wav$/i.test(base)) return '';
  const p = path.join(OUT_DIR, base);
  return fs.existsSync(p) ? p : '';
}

export async function tts(text, opts = {}) {
  const cfg = loadConfig();
  const st = audioStatus(cfg);
  if (!st.piper.available) throw new Error('没有找到 piper.exe；到「音频」页填路径');
  if (!st.piper.model || !fs.existsSync(st.piper.model)) throw new Error('缺少 piper .onnx 模型；到「音频」页填模型路径');
  const content = String(text || '').trim();
  if (!content) throw new Error('TTS 文本为空');
  ensureDir(OUT_DIR);
  const out = path.join(OUT_DIR, 'tts-' + Date.now().toString(36) + '.wav');
  await run(st.piper.exe, ['--model', st.piper.model, '--output_file', out], {
    stdin: content,
    timeoutMs: Number(opts.timeoutMs) || 10 * 60 * 1000,
  });
  if (!fs.existsSync(out)) throw new Error('piper 没有生成 wav');
  return { ok: true, file: out, name: path.basename(out) };
}

/** 字幕整体平移/缩放：只做确定性换算，不猜语音对齐。 */
export function shiftSrt(src, offsetMs = 0, ratio = 1) {
  const input = expandHome(String(src || '').trim());
  if (!fs.existsSync(input)) throw new Error('SRT 不存在');
  ensureDir(OUT_DIR);
  const out = path.join(OUT_DIR, 'shift-' + Date.now().toString(36) + '.srt');
  const fmt = (ms) => {
    const x = Math.max(0, Math.round(ms));
    const h = Math.floor(x / 3600000);
    const m = Math.floor((x % 3600000) / 60000);
    const s = Math.floor((x % 60000) / 1000);
    const r = x % 1000;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(r).padStart(3, '0')}`;
  };
  const parse = (t) => {
    // 兼容 00:00:01,000 / 00:00:01.000 两种时间码；缺毫秒时按 0 处理。
    const m = String(t).match(/(\d+):(\d+):(\d+)(?:[,.](\d{1,3}))?/);
    if (!m) return 0;
    const ms = String(m[4] || '0').padEnd(3, '0').slice(0, 3);
    return Number(m[1]) * 3600000 + Number(m[2]) * 60000 + Number(m[3]) * 1000 + Number(ms);
  };
  const text = fs.readFileSync(input, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  // 用 2 个以上空行切块，兼容 BOM、CRLF 与没有结尾空行的 SRT。
  const shifted = text.split(/\n{2,}/).map((block) => block.replace(/(\d+:\d+:\d+[,.]\d+|\d+:\d+:\d+) --> (\d+:\d+:\d+[,.]\d+|\d+:\d+:\d+)/, (all, a, b) => {
    return fmt(parse(a) * ratio + offsetMs) + ' --> ' + fmt(parse(b) * ratio + offsetMs);
  })).join('\n\n');
  fs.writeFileSync(out, shifted, 'utf8');
  return { ok: true, file: out, name: path.basename(out), offsetMs, ratio };
}
