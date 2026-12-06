// D2 精确 token 计数自测：触发条件、缓存、失败回退、偏差自适应与预算收紧。
// 全部跑在临时 mock llama-server 上，不接触任何真实模型。
import assert from 'node:assert/strict';
import http from 'node:http';

const {
  countTokens, resolveTokenCount, applyPreciseTokens, shouldCountExactly,
  shouldProbeForContext, tokenState, resetTokenState, clearTokenCache, tokenChars,
  PRECISE_CHAR_THRESHOLD, BIAS_THRESHOLD_PCT,
} = await import('../src/tokens.mjs');
const { estimateTokens } = await import('../src/capabilities.mjs');
const { preparePayload } = await import('../src/gateway.mjs');
const { loadConfig } = await import('../src/settings.mjs');

let checks = 0;
function ok(cond, label) {
  checks += 1;
  if (!cond) throw new Error('FAIL: ' + label);
}

// ---------- mock llama-server ----------
let mode = 'ok';
let hits = 0;
let lastBody = null;
let exactFor = () => 100;
const srv = http.createServer((req, res) => {
  if (req.url === '/v1/chat/completions/input_tokens') {
    hits += 1;
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try { lastBody = JSON.parse(raw); } catch { lastBody = null; }
      if (mode === 'slow') {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ input_tokens: exactFor() }));
          }
        }, 800);
        return;
      }
      if (mode === '500') {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('boom');
        return;
      }
      if (mode === 'bad') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"nope":1}');
        return;
      }
      if (mode === 'notjson') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('not json');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ input_tokens: exactFor() }));
    });
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end('{"error":"not found"}');
});
await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
const port = srv.address().port;
const apiKey = 'test-key';

try {
  // ---------- 1. 触发条件 ----------
  ok(shouldCountExactly({ chars: 100, tools: 3 }) === true, '带 tools 一律精确计数');
  ok(shouldCountExactly({ chars: PRECISE_CHAR_THRESHOLD + 1, tools: 0 }) === true, '超过 8000 字切精确');
  ok(shouldCountExactly({ chars: 1000, tools: 0 }) === false, '短输入不额外往返');
  ok(shouldCountExactly({ chars: 1000, tools: 0, bias: { unreliable: true } }) === true, '偏差过大后 1000 字也精确');
  ok(shouldProbeForContext({ ctx: 65536, estimate: 8855 }) === false, '64K 窗口、8.8K 输入不额外探测');
  ok(shouldProbeForContext({ ctx: 65536, estimate: 50000 }) === true, '接近 64K 窗口时探测');
  ok(shouldProbeForContext({ ctx: 8192, estimate: 100 }) === true, '小窗口始终精确');
  ok(shouldProbeForContext({ ctx: 65536, estimate: 1200, bias: { unreliable: true } }) === true, '估算失真后即使很远也探测');

  // ---------- 2. countTokens 成功 ----------
  resetTokenState();
  exactFor = () => 321;
  let r = await countTokens({ port, apiKey, messages: [{ role: 'user', content: '你好' }], tools: [] });
  ok(r.ok === true && r.tokens === 321, 'countTokens 读取 input_tokens | got=' + JSON.stringify(r));
  ok(lastBody && Array.isArray(lastBody.messages), '请求体带 messages');

  // ---------- 3. 带 tools 走精确并写缓存 ----------
  resetTokenState();
  mode = 'ok';
  hits = 0;
  exactFor = () => 900;
  const tools = [{ type: 'function', function: { name: 'read', description: '读文件', parameters: { type: 'object', properties: {} } } }];
  const messages = [{ role: 'user', content: '请读一下配置文件' }];
  r = await resolveTokenCount({ port, apiKey, modelId: 'm1', messages, tools });
  ok(r.source === 'exact' && r.tokens === 900, '带 tools 返回精确值 | got=' + JSON.stringify(r));
  ok(hits === 1, '首次精确计数发一次请求 | hits=' + hits);
  const st1 = tokenState();
  ok(st1.exactCount === 1 && st1.lastSource === 'exact', '状态记录精确计数');

  // ---------- 4. 30 秒缓存命中 ----------
  r = await resolveTokenCount({ port, apiKey, modelId: 'm1', messages, tools });
  ok(r.cached === true && hits === 1, '同内容 30 秒内命中缓存，不再发请求 | hits=' + hits);
  ok(tokenState().cacheHits === 1, '缓存命中计数');

  // 缓存过期后重新请求
  clearTokenCache();
  hits = 0;
  r = await resolveTokenCount({ port, apiKey, modelId: 'm1', messages, tools, ttlMs: 120 });
  ok(r.cached === false && hits === 1, '清缓存后重新发请求 | hits=' + hits);
  r = await resolveTokenCount({ port, apiKey, modelId: 'm1', messages, tools, ttlMs: 120 });
  ok(r.cached === true && hits === 1, 'ttl 内立即命中新缓存 | hits=' + hits);
  await new Promise((resolve) => setTimeout(resolve, 200));
  r = await resolveTokenCount({ port, apiKey, modelId: 'm1', messages, tools, ttlMs: 120 });
  ok(r.cached === false && hits === 2, 'ttl=120ms 过期后重新发请求 | hits=' + hits);

  // ---------- 5. 短输入不请求运行时 ----------
  resetTokenState();
  hits = 0;
  r = await resolveTokenCount({ port, apiKey, modelId: 'm1', messages: [{ role: 'user', content: '你好' }], tools: [] });
  ok(r.source === 'estimate' && r.reason === 'below-threshold', '短输入走估算');
  ok(hits === 0, '短输入不发请求 | hits=' + hits);

  // ---------- 6. 失败回退 ----------
  resetTokenState();
  mode = '500';
  r = await resolveTokenCount({ port, apiKey, modelId: 'm1', messages, tools, force: true });
  ok(r.source === 'estimate' && r.reason === 'http-error', 'HTTP 500 回退估算 | got=' + r.reason);

  mode = 'notjson';
  r = await resolveTokenCount({ port, apiKey, modelId: 'm1', messages, tools, force: true });
  ok(r.source === 'estimate' && r.reason === 'non-json', '非 JSON 回退估算 | got=' + r.reason);

  mode = 'bad';
  r = await resolveTokenCount({ port, apiKey, modelId: 'm1', messages, tools, force: true });
  ok(r.source === 'estimate' && r.reason === 'bad-payload', '缺 input_tokens 回退估算 | got=' + r.reason);

  mode = 'slow';
  r = await resolveTokenCount({ port, apiKey, modelId: 'm1', messages: tools.map(() => ({})), tools, force: true, timeoutMs: 120 });
  ok(r.source === 'estimate' && r.reason === 'timeout', '超时回退估算 | got=' + r.reason);

  mode = 'ok';
  r = await countTokens({ port: 9, apiKey, messages: [], tools: [] });
  ok(r.ok === false && (r.reason === 'not-started' || r.reason === 'network'), '端口未监听返回 not-started | got=' + r.reason);
  ok(tokenState().fallbackCount >= 3, '回退次数被记录 | got=' + tokenState().fallbackCount);

  // ---------- 7. 验收：中英混排 1000 字，偏差 > 15% 自动切精确 ----------
  resetTokenState();
  hits = 0;
  mode = 'ok';
  const mixed = ('本地模型把上下文说真话，token 计数必须来自运行时。' + 'The quick brown fox jumps over the lazy dog. ').repeat(20);
  ok(mixed.length >= 1000 && mixed.length < PRECISE_CHAR_THRESHOLD, '构造 1000 字级中英混排 | chars=' + mixed.length);
  const mixedMsgs = [{ role: 'user', content: mixed }];
  const estimated = estimateTokens({ messages: mixedMsgs, tools: [] });
  const exact = Math.round(estimated * 1.35); // 模拟真实模板比估算多 35% token
  exactFor = () => exact;
  r = await resolveTokenCount({ port, apiKey, modelId: 'm1', messages: mixedMsgs, tools: [], force: true });
  ok(r.source === 'exact' && r.tokens === exact, '校准样本采用实测值');
  ok(Math.abs(r.deltaPct) > BIAS_THRESHOLD_PCT, '偏差超过 15% | delta=' + r.deltaPct + '%');
  // 新策略：同一模型连续 3 次偏差才标记不可信，避免单次长文档偶然偏差误伤。
  await resolveTokenCount({ port, apiKey, modelId: 'm1', messages: mixedMsgs, tools: [], force: true });
  await resolveTokenCount({ port, apiKey, modelId: 'm1', messages: mixedMsgs, tools: [], force: true });
  ok(tokenState().unreliable === true, '连续偏差后标记估算不可信');
  // 再次请求：即使只有 1000 字、没有 tools，也自动精确
  const before = hits;
  r = await resolveTokenCount({ port, apiKey, modelId: 'm1', messages: mixedMsgs, tools: [] });
  ok(r.source === 'exact', '偏差过大后 1000 字自动切精确 | got=' + r.source);
  ok(hits === before, '同内容命中缓存，不重复请求');

  // ---------- 8. applyPreciseTokens 收紧输出预算 ----------
  resetTokenState();
  mode = 'ok';
  hits = 0;
  exactFor = () => 7800; // 8K 窗口几乎占满
  const prepared = {
    payload: { messages: [{ role: 'user', content: '长输入'.repeat(3000) }], tools: [], max_tokens: 4096, max_completion_tokens: 4096 },
    stats: { ctx: 8192, lean: false, maxTokens: 4096 },
  };
  const cfg = { gateway: { leanMaxOutputTokens: 4096 } };
  await applyPreciseTokens(prepared, { port, apiKey, modelId: 'm1', cfg });
  ok(prepared.stats.tokenSource === 'exact', '二次校准记录 tokenSource=exact');
  ok(prepared.payload.max_tokens === 256, '精确输入挤占后输出预算收紧到 256 | got=' + prepared.payload.max_tokens);
  ok(prepared.payload.max_completion_tokens === 256, 'max_completion_tokens 同步收紧');
  ok(prepared.stats.rebudgetedByTokens === true, '标记按精确 token 重算预算');
  ok(prepared.stats.estimatedTokens === 7800, 'stats 采用精确 token 数');

  // ---------- 8b. 大众档：64K 窗口的普通请求不能被 leanCap/ctx-4 二次压回 16K ----------
  resetTokenState();
  mode = 'ok';
  hits = 0;
  exactFor = () => 8855;
  const publicPrepared = {
    payload: { messages: [{ role: 'user', content: 'x'.repeat(9000) }], tools: [], max_tokens: 20000, max_completion_tokens: 20000 },
    stats: { ctx: 65536, lean: false, maxTokens: 20000, thinking: false },
  };
  await applyPreciseTokens(publicPrepared, {
    port,
    apiKey,
    modelId: 'm-public',
    cfg: { gateway: { maxOutputTokens: 32768, leanMaxOutputTokens: 16384 } },
  });
  ok(publicPrepared.payload.max_tokens === 20000, '64K 普通请求保留 20000 输出预算 | got=' + publicPrepared.payload.max_tokens);
  ok(hits === 0, '64K 普通短请求跳过 input_tokens 探测 | hits=' + hits);
  ok(publicPrepared.stats.probeSkipped === true, '记录跳过探测');
  ok(publicPrepared.stats.tokenSource === 'estimate', '跳过探测时标记估算来源');
  const leanPrepared = {
    payload: { messages: [{ role: 'user', content: 'x'.repeat(9000) }], tools: [], max_tokens: 20000, max_completion_tokens: 20000 },
    stats: { ctx: 65536, lean: true, maxTokens: 20000, thinking: false },
  };
  await applyPreciseTokens(leanPrepared, {
    port,
    apiKey,
    modelId: 'm-public-lean',
    cfg: { gateway: { maxOutputTokens: 32768, leanMaxOutputTokens: 16384 } },
  });
  ok(leanPrepared.payload.max_tokens === 16384, '精简请求按 leanCap 收紧到 16384 | got=' + leanPrepared.payload.max_tokens);

  // ---------- 9. preparePayload 采用精确值做溢出判定 ----------
  resetTokenState();
  const baseCfg = loadConfig();
  const leanCfg = {
    ...baseCfg,
    gateway: { ...baseCfg.gateway, leanPrompt: true, leanThresholdChars: 999999, maxConversationChars: 100000, maxSystemChars: 100000, maxOutputTokens: 32768, leanMaxOutputTokens: 4096 },
  };
  const caps = (await import('../src/capabilities.mjs')).capabilitiesFor(
    { name: 'Qwen3.5 2B', paramsB: 2, supportsTools: true }, { id: 'Q4_K_M', bits: 4, gb: 1.2 }, { modelId: 'm2', contextLength: 8192 },
  );
  const bodyShort = { messages: [{ role: 'user', content: '你好' }], max_tokens: 1024 };
  const plain = preparePayload(bodyShort, leanCfg, { modelName: 'm2', modelId: 'm2', ctx: 8192, capabilities: caps });
  ok(plain.stats.autoCompact === false, '无精确值时短请求不触发压缩');
  const overflow = preparePayload(bodyShort, leanCfg, {
    modelName: 'm2', modelId: 'm2', ctx: 8192, capabilities: caps,
    tokenProbe: { source: 'exact', tokens: 7000, estimate: 300, deltaPct: 95 },
  });
  ok(overflow.stats.autoCompact === true, '精确 7000 token 触发 autoCompact');
  ok(overflow.stats.lean === true, '精确值超 80% 触发精简');
  ok(overflow.stats.tokenSource === 'exact', 'stats 标记精确来源');
  ok(overflow.stats.routeTags.includes('exact-token'), '路由标签包含 exact-token');
  ok(overflow.stats.preCompactTokens === 7000, '压缩前 token 记录精确值 | got=' + overflow.stats.preCompactTokens);
  ok(overflow.stats.estimatedTokens < 7000, '精简后按新输入重算 token（不再是压缩前值）');

  // ---------- 10. tokenChars 口径 ----------
  ok(tokenChars([{ role: 'user', content: 'abc' }], []) > 0, '字符规模可计算');

  console.log(JSON.stringify({ checks, exactCount: tokenState().exactCount }));
  console.log('TOKEN TEST PASS');
} finally {
  srv.close();
}
