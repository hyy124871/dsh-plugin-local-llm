// 回归：Stratum 的 decode 失败可能以 \u 转义 JSON 返回，恢复逻辑必须认出来。
import { __testGateway, preparePayload } from '../src/gateway.mjs';
import { capabilitiesFor } from '../src/capabilities.mjs';
import { loadConfig } from '../src/settings.mjs';

let checks = 0;
function ok(cond, msg) {
  checks += 1;
  if (!cond) throw new Error('FAIL: ' + msg);
}

const {
  isDecodeFailureText,
  firstTokenBudgetSec,
  hasFirstTokenSignal,
  sensitiveGuard,
  shouldBypassCache,
  markCacheDegrade,
  cacheDegraded,
  clearCacheDegrade,
} = __testGateway;
ok(isDecodeFailureText('decode 失败'), 'plain Chinese');
ok(isDecodeFailureText('{"error":{"message":"decode \\u5931\\u8D25"}}'), 'escaped Chinese');
ok(isDecodeFailureText('decode failed: failed to initialize batch'), 'English');
ok(isDecodeFailureText('inconsistent sequence positions'), 'llama.cpp position error');
ok(!isDecodeFailureText('{"error":{"message":"model not found"}}'), 'unrelated error');
ok(!isDecodeFailureText(''), 'empty');

const small = { messages: [{ role: 'user', content: '你好' }] };
ok(firstTokenBudgetSec({ gateway: { firstTokenTimeoutSec: 60 } }, small, false) === 60, 'small prompt keeps 60s');
ok(firstTokenBudgetSec({ gateway: { firstTokenTimeoutSec: 60 } }, small, true) === 300, 'cold start gets 300s');
const big = { messages: [{ role: 'user', content: '字'.repeat(20000) }] };
ok(firstTokenBudgetSec({ gateway: { firstTokenTimeoutSec: 60 } }, big, false) > 60, 'large prompt extends budget');
const huge = { messages: [{ role: 'user', content: '字'.repeat(200000) }] };
ok(firstTokenBudgetSec({ gateway: { firstTokenTimeoutSec: 60 } }, huge, false) === 600, 'huge prompt caps at 600s');
// BUG-02：32 个工具 ≈ 6 万字节，预算必须跟着 tools 一起涨，不能还是 60 秒。
const tools = Array.from({ length: 32 }, (_, i) => ({ type: 'function', function: { name: 'tool' + i, description: 'y'.repeat(2000) } }));
const withTools = { messages: [{ role: 'user', content: 'hi' }], tools };
const toolsBudget = firstTokenBudgetSec({ gateway: { firstTokenTimeoutSec: 60 } }, withTools, false);
ok(toolsBudget > 60, 'tools 计入首 token 预算 | got=' + toolsBudget);
ok(toolsBudget >= 130, '32 工具预算足够覆盖长 prefill | got=' + toolsBudget);
// BUG-03：纯 tool_calls 流也必须被认成首 token。
ok(hasFirstTokenSignal({ content: 'x' }), '正文算首 token');
ok(hasFirstTokenSignal({ reasoning_content: '想' }), '思考算首 token');
ok(hasFirstTokenSignal({ tool_calls: [{ index: 0, function: { name: 'read' } }] }), '工具调用算首 token');
ok(!hasFirstTokenSignal({}), '空 delta 不算首 token');
ok(!hasFirstTokenSignal({ role: 'assistant' }), '角色帧不算首 token');
// BUG-07：敏感词/未成年人模式必须真的拦输入。
const guardMsgs = [{ role: 'user', content: '我的身份证号是 123' }];
ok(sensitiveGuard({ privacy: { sensitiveFilter: false } }, guardMsgs).blocked === false, '敏感词关闭时不拦');
ok(sensitiveGuard({ privacy: { sensitiveFilter: true, sensitiveWords: '身份证\n银行卡' } }, guardMsgs).blocked === true, '开启敏感词后拦截输入');
ok(sensitiveGuard({ privacy: { minorMode: true, sensitiveWords: '' } }, guardMsgs).blocked === true, '未成年人模式用默认词表拦截');
ok(sensitiveGuard({ privacy: { sensitiveFilter: true, sensitiveWords: '身份证' } }, [{ role: 'user', content: [{ type: 'text', text: '没有敏感内容' }] }]).blocked === false, 'content parts 正常放行');

// ---- cache_prompt 不再被压缩无条件关掉 ----
clearCacheDegrade();
ok(shouldBypassCache({}, { engine: 'llamacpp' }) === '', '默认保留缓存');
ok(shouldBypassCache({ gateway: {} }, null) === '', '无 server 状态也保留缓存');
ok(shouldBypassCache({ gateway: { cacheBypassOnCompact: true } }, { engine: 'llamacpp' }) === 'compaction', '显式开关恢复旧行为');
ok(shouldBypassCache({}, { engine: 'stratum' }) === 'stratum', 'Stratum 保守关缓存');
const stA = { engine: 'llamacpp', modelId: 'model-a', port: 18080 };
const stB = { engine: 'llamacpp', modelId: 'model-b', port: 18080 };
markCacheDegrade({ gateway: { cacheDegradeSec: 120 } }, stA);
ok(cacheDegraded(stA) === true, 'decode 失败后进入降级窗口');
ok(shouldBypassCache({}, stA) === 'decode-degrade', '降级窗口内关缓存');
ok(cacheDegraded(stB) === false, '降级窗口不跨模型泄漏');
ok(shouldBypassCache({}, stB) === '', '切到模型 B 后仍保留缓存');
markCacheDegrade({ gateway: { cacheDegradeSec: 0 } }, stA);
ok(cacheDegraded(stA) === false, '窗口设为 0 时不降级');
ok(shouldBypassCache({}, stA) === '', '窗口关闭后恢复缓存');
clearCacheDegrade();

// ---- 集成：压缩过的请求仍然带着 cache_prompt ----
{
  const base = loadConfig();
  const cfg = {
    ...base,
    gateway: {
      ...base.gateway,
      leanPrompt: true,
      compactSystemChars: 6000,
      compactHistoryChars: 12000,
      compactToolChars: 4000,
      cacheBypassOnCompact: false,
    },
  };
  const caps = capabilitiesFor(
    { name: 'Qwen3.5 2B', paramsB: 2, supportsTools: true },
    { id: 'Q4_K_M', bits: 4, gb: 1.2 },
    { modelId: 'local-2b', contextLength: 32768 },
  );
  const st = { modelName: 'local-2b', modelId: 'local-2b', ctx: 32768, capabilities: caps, engine: 'llamacpp' };
  const text = (n) => '字'.repeat(n);
  const messages = [{ role: 'system', content: text(1000) }];
  for (let i = 1; i <= 12; i += 1) {
    messages.push({ role: 'user', content: '旧问题' + i + ' ' + text(600) });
    messages.push({ role: 'assistant', content: '旧回答' + i + ' ' + text(600) });
  }
  messages.push({ role: 'user', content: '最后问题' });
  const out = preparePayload({ messages, max_tokens: 2048 }, cfg, st);
  ok(out.stats.compacted.history.compacted === true, '确实发生了 history 压缩');
  ok(out.payload.cache_prompt === true, '压缩后仍保留 cache_prompt | got=' + out.payload.cache_prompt);
  ok(!out.stats.cacheBypass, '没有记录 cacheBypass | got=' + out.stats.cacheBypass);
  const legacy = preparePayload({ messages, max_tokens: 2048 }, { ...cfg, gateway: { ...cfg.gateway, cacheBypassOnCompact: true } }, st);
  ok(legacy.payload.cache_prompt === false, '显式开关时压缩后关缓存');
  ok(legacy.stats.cacheBypass === 'compaction', '记录 bypass 原因');
  const stratumSt = preparePayload({ messages, max_tokens: 2048 }, cfg, { ...st, engine: 'stratum' });
  ok(stratumSt.payload.cache_prompt === false, 'Stratum 下压缩后关缓存');
}

console.log(JSON.stringify({ checks }));
console.log('GATEWAY RECOVERY TEST PASS');
