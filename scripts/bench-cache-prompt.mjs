// 2026-12-14：验证 cache_prompt 前缀复用的真实 prefill 收益。
// 用法：node scripts/bench-cache-prompt.mjs <port>
const port = Number(process.argv[2] || 18099);
const base = `http://127.0.0.1:${port}`;
const key = 'llm-local';

const pad = (n, tag) => `${tag} ` + '这是一段用于撑长前缀的测试文本。'.repeat(n);

const sys = { role: 'system', content: pad(60, '系统提示：') };
const history = [];
for (let i = 1; i <= 8; i += 1) {
  history.push({ role: 'user', content: pad(20, `第${i}轮问题：`) });
  history.push({ role: 'assistant', content: pad(20, `第${i}轮回答：`) });
}

async function ask(messages, cachePrompt, nPredict = 16) {
  const t0 = Date.now();
  const res = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: 'local',
      messages,
      max_tokens: nPredict,
      temperature: 0,
      stream: false,
      cache_prompt: cachePrompt,
    }),
  });
  const text = await res.text();
  const wall = Date.now() - t0;
  if (!res.ok) return { ok: false, status: res.status, text: text.slice(0, 300), wall };
  let data = {};
  try { data = JSON.parse(text); } catch { /* ignore */ }
  const t = data.timings || {};
  return {
    ok: true,
    wall,
    prompt_n: Number(t.prompt_n) || 0,
    prompt_ms: Math.round(Number(t.prompt_ms) || 0),
    prompt_per_s: Number(t.prompt_per_second) || 0,
    predicted_n: Number(t.predicted_n) || 0,
    predicted_ms: Math.round(Number(t.predicted_ms) || 0),
    usage_prompt: Number(data.usage?.prompt_tokens) || 0,
  };
}

const rows = [];
const baseMessages = [sys, ...history];

// A：关缓存，全量 prefill
rows.push(['A cache_prompt=false 全量', await ask(baseMessages, false)]);
// B：开缓存，冷启动第一轮（仍然全量）
rows.push(['B cache_prompt=true 冷启动', await ask(baseMessages, true)]);
// C：开缓存，追加一轮（应复用前缀）
rows.push(['C cache_prompt=true 追加一轮', await ask([...baseMessages, { role: 'user', content: '追加问题：' + pad(3, '') }], true)]);
// D：开缓存，再追加一轮
rows.push(['D cache_prompt=true 再追加', await ask([...baseMessages,
  { role: 'user', content: '追加问题：' + pad(3, '') },
  { role: 'assistant', content: '追加回答：好的。' },
  { role: 'user', content: '第二轮追加：' + pad(3, '') },
], true)]);
// E：关缓存，同样长度（对照：没有复用时的代价）
rows.push(['E cache_prompt=false 同长度', await ask([...baseMessages,
  { role: 'user', content: '追加问题：' + pad(3, '') },
  { role: 'assistant', content: '追加回答：好的。' },
  { role: 'user', content: '第二轮追加：' + pad(3, '') },
], false)]);
// F：开缓存，但这一轮 prompt 比上一轮短很多（旧代码就是因为怕这个才关缓存）
rows.push(['F cache_prompt=true 变短', await ask([sys, history[0], history[1], { role: 'user', content: '变短后的问题' }], true)]);
// G：同样变短，但关缓存（对照）
rows.push(['G cache_prompt=false 变短', await ask([sys, history[0], history[1], { role: 'user', content: '变短后的问题' }], false)]);
// H：变短之后又变长，确认 slot 没被写坏
rows.push(['H cache_prompt=true 再次变长', await ask([...baseMessages, { role: 'user', content: '再问一次' }], true)]);

for (const [label, r] of rows) {
  if (!r.ok) { console.log(`${label.padEnd(30)} HTTP ${r.status} ${r.text}`); continue; }
  console.log(`${label.padEnd(30)} prompt_n=${String(r.prompt_n).padStart(5)} prompt_ms=${String(r.prompt_ms).padStart(6)} wall=${String(r.wall).padStart(6)}ms predicted_n=${r.predicted_n}`);
}
