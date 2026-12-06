// 正在生成的 write 工具信息：给 Harness 客户端底部“编写信息”卡用。
// 只记录 write 的增量参数，不复制整份文件；预览最多保留 600 字符。
const MAX_PREVIEW = 600;
const STATE = {
  active: false,
  status: 'idle',
  requestId: '',
  model: '',
  filePath: '',
  argChars: 0,
  contentChars: 0,
  preview: '',
  startedAt: 0,
  updatedAt: 0,
  maxTokens: 0,
  _args: '',
  _callIndex: undefined,
};

function decodeJsonFragment(raw) {
  try {
    return JSON.parse('"' + String(raw || '') + '"');
  } catch {
    return String(raw || '')
      .replace(/\\n/g, '\n')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
}

export function writeArgPreview(argsRaw) {
  const raw = String(argsRaw || '');
  const m = /"content"\s*:\s*"((?:\\.|[^"\\]){0,600})/.exec(raw);
  return m ? decodeJsonFragment(m[1]) : '';
}

export function writeArgPath(argsRaw) {
  const raw = String(argsRaw || '');
  const m = /"(?:file_path|path)"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(raw);
  return m ? decodeJsonFragment(m[1]) : '';
}

export function writeArgContentChars(argsRaw) {
  const raw = String(argsRaw || '');
  const start = raw.search(/"content"\s*:\s*"/);
  if (start < 0) return 0;
  const colon = raw.indexOf(':', start);
  if (colon < 0) return 0;
  const open = raw.indexOf('"', colon);
  if (open < 0) return 0;
  const body = raw.slice(open + 1);
  let count = 0;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === '"' && body[i - 1] !== '\\') break;
    if (ch === '\\') {
      i += 1;
      count += 1;
      continue;
    }
    count += 1;
  }
  return count;
}

export function resetWriteStatus(meta = {}) {
  STATE.active = false;
  STATE.status = 'idle';
  STATE.requestId = String(meta.requestId || '');
  STATE.model = String(meta.model || '');
  STATE.filePath = '';
  STATE.argChars = 0;
  STATE.contentChars = 0;
  STATE.preview = '';
  STATE.startedAt = Date.now();
  STATE.updatedAt = Date.now();
  STATE.maxTokens = Number(meta.maxTokens) || 0;
  STATE._args = '';
  STATE._callIndex = undefined;
}

export function feedWriteToolCall(tc) {
  if (!tc || !tc.function) return;
  const name = String(tc.function.name || '');
  const index = Number(tc.index) || 0;
  if (name && name !== 'write') return;
  if (name === 'write') STATE._callIndex = index;
  if (STATE._callIndex === undefined || index !== STATE._callIndex) return;
  if (!STATE.active) {
    STATE.active = true;
    STATE.status = 'streaming';
    STATE.startedAt = Date.now();
  }
  const args = String(tc.function.arguments || '');
  STATE._args += args;
  STATE.argChars = STATE._args.length;
  const filePath = writeArgPath(STATE._args);
  if (filePath) STATE.filePath = filePath;
  STATE.contentChars = writeArgContentChars(STATE._args);
  const preview = writeArgPreview(STATE._args);
  if (preview) STATE.preview = preview;
  STATE.updatedAt = Date.now();
}

export function finishWriteStatus() {
  if (!STATE.active) return;
  STATE.active = false;
  STATE.status = 'done';
  STATE.updatedAt = Date.now();
  STATE._args = '';
  STATE._callIndex = undefined;
}

export function failWriteStatus(status = 'error') {
  if (!STATE.active) return;
  STATE.active = false;
  STATE.status = String(status || 'error');
  STATE.updatedAt = Date.now();
  STATE._args = '';
  STATE._callIndex = undefined;
}

export function writeStatusSnapshot() {
  const now = Date.now();
  return {
    active: STATE.active,
    status: STATE.status,
    requestId: STATE.requestId,
    model: STATE.model,
    filePath: STATE.filePath,
    argChars: STATE.argChars,
    contentChars: STATE.contentChars,
    preview: STATE.preview,
    startedAt: STATE.startedAt,
    updatedAt: STATE.updatedAt,
    elapsedMs: STATE.startedAt ? Math.max(0, now - STATE.startedAt) : 0,
    maxTokens: STATE.maxTokens,
  };
}

export { MAX_PREVIEW };
