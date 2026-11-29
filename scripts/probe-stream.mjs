// 流式 TTFT 现场探针：测网关首个 delta 到达时间，并读 /stats 的 ttftMs。
const base = 'http://127.0.0.1:18081';
const model = process.argv[2] || 'local-qwen3.5-0.8b-q4_k_m';
const prompt = process.argv[3] || ('请分段解释什么是本地推理。' + '这是用于拉长预填充的测试段落。'.repeat(40));
const started = Date.now();
const res = await fetch(base + '/v1/chat/completions', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    model,
    stream: true,
    max_tokens: 48,
    temperature: 0,
    messages: [{ role: 'user', content: prompt }],
  }),
});
console.log('http', res.status, res.headers.get('content-type'));
let first = 0;
let chunks = 0;
let text = '';
const reader = res.body.getReader();
const dec = new TextDecoder();
while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  chunks += 1;
  const s = dec.decode(value, { stream: true });
  if (!first && /"delta"\s*:\s*\{[^}]*"(content|reasoning_content)"\s*:\s*"[^"]/.test(s)) first = Date.now() - started;
  for (const line of s.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') continue;
    try { text += JSON.parse(raw)?.choices?.[0]?.delta?.content || ''; } catch { /* ignore */ }
  }
}
console.log(JSON.stringify({ status: res.status, firstDeltaMs: first, totalMs: Date.now() - started, chunks, textChars: text.length }));
await new Promise((r) => setTimeout(r, 1200));
const stats = await (await fetch(base + '/stats')).json();
const row = (stats.recent || [])[0] || {};
console.log(JSON.stringify({ gatewayTtftMs: row.ttftMs, gatewayTotalMs: row.totalMs, firstTokenAt: row.firstTokenAt, completionTokens: row.completionTokens }));
