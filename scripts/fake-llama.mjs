// B10-032：可复用的假 llama-server。支持流式、工具调用、超时、断流、500、OOM。
// 只用于测试，不加载任何模型。

import http from 'node:http';

const MODES = new Set(['normal', 'stream', 'tool', 'error500', 'oom', 'cut', 'slow']);

export function startFakeLlama(opts = {}) {
  const mode = MODES.has(opts.mode) ? opts.mode : 'normal';
  const delayMs = Math.max(0, Number(opts.delayMs) || 0);
  const stats = { requests: 0, chat: 0, lastBody: null, startedAt: Date.now() };
  const server = http.createServer((req, res) => {
    stats.requests += 1;
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/health') return json(res, 200, { status: 'ok' });
    if (url.pathname === '/props') return json(res, 200, { total_slots: 1, default_generation_settings: { n_ctx: 4096 } });
    if (url.pathname === '/metrics') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end([
        '# HELP llamacpp:spec_decode_num_draft_tokens_total draft tokens',
        'llamacpp:spec_decode_num_draft_tokens_total 64',
        'llamacpp:spec_decode_num_accepted_tokens_total 32',
        'llamacpp:spec_decode_num_drafts_total 8',
        '',
      ].join('\n'));
    }
    if (url.pathname === '/v1/models') {
      return json(res, 200, { object: 'list', data: [{ id: 'fake-local', object: 'model', created: 0, owned_by: 'local' }] });
    }
    if (url.pathname === '/v1/chat/completions' && req.method === 'POST') {
      stats.chat += 1;
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        try { stats.lastBody = JSON.parse(raw || '{}'); } catch { stats.lastBody = { raw }; }
        const body = stats.lastBody || {};
        if (mode === 'error500') return json(res, 500, { error: { message: 'fake upstream exploded' } });
        if (mode === 'oom') return json(res, 500, { error: { message: 'failed to allocate 8.00 GiB of device memory' } });
        if (mode === 'tool') {
          return json(res, 200, {
            id: 'chatcmpl-fake', object: 'chat.completion', created: 1, model: body.model || 'fake-local',
            choices: [{ index: 0, message: { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }] }, finish_reason: 'tool_calls' }],
            usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
          });
        }
        const stream = mode === 'stream' || mode === 'cut' || body.stream === true;
        if (!stream) {
          const timer = setTimeout(() => json(res, 200, completion(body, '你好，我是假引擎。')), mode === 'slow' ? Math.max(delayMs, 3000) : delayMs);
          timer.unref?.();
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        const pieces = ['你', '好', '，', '假', '引', '擎', '。'];
        let i = 0;
        const tick = setInterval(() => {
          if (mode === 'cut' && i === 2) { clearInterval(tick); res.destroy(); return; }
          if (i >= pieces.length) {
            clearInterval(tick);
            res.write(`data: ${JSON.stringify({ id: 'chatcmpl-fake', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
            return;
          }
          res.write(`data: ${JSON.stringify({ id: 'chatcmpl-fake', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: pieces[i] }, finish_reason: null }] })}\n\n`);
          i += 1;
        }, Math.max(5, delayMs || 10));
        res.on('close', () => clearInterval(tick));
      });
      return;
    }
    return json(res, 404, { error: { message: 'not found' } });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port || 0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        server, port, mode, stats,
        baseURL: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => {
          try { server.closeAllConnections?.(); } catch { /* ignore */ }
          server.close(r);
        }),
      });
    });
  });
}

function completion(body, text) {
  return {
    id: 'chatcmpl-fake', object: 'chat.completion', created: 1, model: body.model || 'fake-local',
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 5, completion_tokens: text.length, total_tokens: 5 + text.length },
  };
}

function json(res, code, value) {
  const text = JSON.stringify(value);
  res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

if (process.argv[1] && process.argv[1].endsWith('fake-llama.mjs')) {
  const mode = process.argv[2] || 'normal';
  startFakeLlama({ mode, port: Number(process.argv[3]) || 18099 }).then((s) => {
    console.log(`FAKE LLAMA ${mode} http://127.0.0.1:${s.port}`);
    process.on('SIGINT', async () => { await s.close(); process.exit(0); });
  }).catch((e) => { console.error(e); process.exit(1); });
}
