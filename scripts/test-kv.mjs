// KV 估算/推荐档回归：P0-5、P0-6。用 GGUF 元数据口径断言数值量级。
import { estimateKvGB, profilePlan } from '../src/supply.mjs';

let checks = 0;
function ok(cond, label) {
  checks += 1;
  if (!cond) throw new Error('FAIL: ' + label);
}

// 1.7B / 1M / q4_0：4 层全注意力 + 24 层 4K 滑窗，KV 应落在 3–5GB。
const spark25 = [false, false, false, false, ...Array(24).fill(true)];
const sparkMeta = {
  blockCount: 28, headCount: 24, headCountKv: 6, embeddingLength: 1536,
  keyLength: 128, slidingWindow: 4096, slidingWindowPattern: spark25,
};
const kv1m = estimateKvGB({ paramsB: 1.7, ...sparkMeta }, 1048576, 'q4_0');
ok(kv1m >= 3 && kv1m <= 5, '1.7B/1M/q4_0 应 3–5GB | got=' + kv1m);

// 2B / 64K / f16：混合注意力，KV 应落在 1.5–2.5GB。
const qwen2 = {
  blockCount: 28, headCount: 24, headCountKv: 4, embeddingLength: 2048,
  keyLength: 128, fullAttentionInterval: 2,
};
const kv64k = estimateKvGB({ paramsB: 2, ...qwen2 }, 65536, 'f16');
ok(kv64k >= 1.5 && kv64k <= 2.5, '2B/64K/f16 应 1.5–2.5GB | got=' + kv64k);

// 无元数据时 GQA 折算也必须显著低于旧公式（旧值 94.5GB）。
const fallback = estimateKvGB(1.7, 1048576, 'q4_0');
ok(fallback < 30, '无元数据时不再高估到 94.5GB | got=' + fallback);

const plan = profilePlan({ modelGB: 1.19, paramsB: 2, ctx: 65536, vramGB: 2, ramGB: 15.8, meta: qwen2 });
ok(plan.recommended.id === 'lean', '2GB 显存推荐 lean | got=' + plan.recommended.id);
ok(plan.recommended.note.includes('CPU 推理'), '推荐档 note 注明 CPU 推理');
ok(plan.profiles[2].ctx === 16384 && plan.profiles[2].kvCache === 'q4_0', 'lean = 16K + q4_0');

console.log(JSON.stringify({ checks, kv1m, kv64k, fallback, recommended: plan.recommended.id }));
console.log('KV TEST PASS');
