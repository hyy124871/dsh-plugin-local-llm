// A1-039 模型健康检查：只做可验证的本地检查，缺项给 warn，不伪造 fail。
import fs from 'node:fs';
import path from 'node:path';

function readHeader(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(24);
    const n = fs.readSync(fd, buf, 0, 24, 0);
    if (n < 8) return { ok: false, reason: '文件过短' };
    const magic = buf.subarray(0, 4).toString('ascii');
    const version = buf.readUInt32LE(4);
    let tensorCount = 0;
    if (n >= 16) {
      const lo = buf.readUInt32LE(8);
      const hi = buf.readUInt32LE(12);
      tensorCount = hi * 4294967296 + lo;
    }
    return { ok: magic === 'GGUF', magic, version, tensorCount };
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

function shardGap(files) {
  const names = files.map((x) => path.basename(x));
  const numbered = names.map((x) => {
    const m = x.match(/-(\d{5})-of-(\d{5})\.gguf$/i);
    return m ? { index: Number(m[1]), total: Number(m[2]), name: x } : null;
  }).filter(Boolean);
  if (!numbered.length) return { ok: true, detail: '单文件' };
  const total = numbered[0].total;
  const got = new Set(numbered.map((x) => x.index));
  const missing = [];
  for (let i = 1; i <= total; i += 1) if (!got.has(i)) missing.push(i);
  return { ok: missing.length === 0, detail: missing.length ? '缺分片 ' + missing.join(',') : '分片连续' };
}

export function modelHealth(rec) {
  const file = rec.firstGguf || rec.path;
  const out = { modelId: rec.modelId || rec.id || '', ok: true, checks: {} };
  try {
    const st = fs.statSync(file);
    out.checks.file = { status: 'ok', detail: '存在 ' + st.size + ' 字节' };
  } catch (e) {
    out.checks.file = { status: 'fail', detail: e.code === 'ENOENT' ? '主权重不存在' : e.message };
    out.ok = false;
    return out;
  }
  try {
    const h = readHeader(file);
    if (!h.ok) {
      out.checks.gguf = { status: 'fail', detail: 'magic=' + h.magic + '，不是 GGUF' };
      out.ok = false;
    } else if (![2, 3].includes(h.version)) {
      out.checks.gguf = { status: 'warn', detail: 'GGUF v' + h.version + ' 非 2/3，引擎可能不支持' };
    } else if (!(h.tensorCount > 0)) {
      out.checks.gguf = { status: 'warn', detail: 'tensorCount=0，可能被截断' };
    } else {
      out.checks.gguf = { status: 'ok', detail: 'GGUF v' + h.version + ' · ' + h.tensorCount + ' tensors' };
    }
  } catch (e) {
    out.checks.gguf = { status: 'fail', detail: '读取失败：' + e.message };
    out.ok = false;
  }
  const shards = Array.isArray(rec.shards) ? rec.shards : [];
  const files = [file, ...shards];
  const gap = shardGap(files);
  out.checks.shards = { status: gap.ok ? 'ok' : 'fail', detail: gap.detail };
  if (!gap.ok) out.ok = false;

  const mmproj = rec.mmprojPath || rec.mmproj;
  if (mmproj) {
    out.checks.mmproj = fs.existsSync(mmproj)
      ? { status: 'ok', detail: path.basename(mmproj) }
      : { status: 'warn', detail: '配置了 mmproj 但文件不存在' };
  } else {
    out.checks.mmproj = { status: 'ok', detail: '未使用视觉投影（不需要）' };
  }

  if (rec.contextLength) {
    out.checks.ctx = { status: 'ok', detail: '声明上下文 ' + rec.contextLength };
  } else {
    out.checks.ctx = { status: 'warn', detail: '未读到 contextLength' };
  }
  return out;
}
