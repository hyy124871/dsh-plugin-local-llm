// BUG-5 fixture：只测纯函数，不碰真实 Harness 配置。
import { compactionModelLineMatches, __test } from '../src/harness.mjs';

let pass = 0;
let fail = 0;
function check(name, ok) {
  if (ok) { pass += 1; console.log('  ok  ' + name); } else { fail += 1; console.log('  FAIL ' + name); }
}

const block = `
- id: compaction-basic
  config:
    provider: local-llm
    models:
      model: local-qwen3.5-2b
        maxTokens: 4096
      model: local-qwen3.5
        maxTokens: 8192
`;
check('精确匹配 2b 行', compactionModelLineMatches(block, 'local-qwen3.5-2b'));
check('短 id 不会误命中长 id 行', !compactionModelLineMatches('  model: local-qwen3.5-2b\n', 'local-qwen3.5'));
check('前缀不同的 id 不命中', !compactionModelLineMatches(block, 'local-qwen3.5-2'));
check('带 \r 的行仍按行匹配', compactionModelLineMatches('  model: local-x\r\n', 'local-x'));
check('普通正则特殊字符被转义', compactionModelLineMatches('  model: a.b+c\n', 'a.b+c'));
check('媒体模型显式 maxTokens 保留 512', __test.modelOutputLimit({ contextWindow: 32768, maxTokens: 512 }) === 512);
check('普通文本模型按窗口分档', __test.modelOutputLimit({ contextWindow: 32768 }) === 10922);
check('大窗口文本输出封顶 32768', __test.modelOutputLimit({ contextWindow: 65536 }, 1024) === 32768);

console.log(`\n${pass} checks PASS, ${fail} FAIL`);
if (fail) process.exit(1);
