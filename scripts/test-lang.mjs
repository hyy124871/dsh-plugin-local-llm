// 语言识别回归：P1-12 C 语言、P2-14 Go/R 误判。
import { detectLanguage, isCodeRequest } from '../src/codegen.mjs';

let checks = 0;
function eq(a, b, label) {
  checks += 1;
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('FAIL: ' + label + ' got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b));
}

eq(detectLanguage('写个 C 程序').id, 'c', 'C 程序识别为 C');
eq(detectLanguage('用 C 实现一个链表').id, 'c', 'C 实现识别为 C');
eq(detectLanguage('写个 c++ 程序').id, 'cpp', 'C++ 不被 C 抢走');
eq(detectLanguage('写个 C# 程序').id, 'csharp', 'C# 不被 C 抢走');
eq(detectLanguage('go to the store').id, 'text', '英文 go 不误判');
eq(detectLanguage('请帮我 go to the store 买点东西').id, 'text', '英文句子不误判 Go');
eq(detectLanguage('写个 go 程序').id, 'go', '写个 go 程序识别为 Go');
eq(detectLanguage('我用 R 做统计').id, 'r', 'R 统计识别为 R');
eq(detectLanguage('写个 r 脚本').id, 'r', 'r 脚本识别为 R');
eq(detectLanguage('react 组件怎么写').id, 'javascript', 'react 仍是 JavaScript');
eq(detectLanguage('帮我看看这段 Java').id, 'java', 'Java 识别正确');
eq(isCodeRequest('写个 C 程序'), true, 'C 程序是代码请求');

console.log(JSON.stringify({ checks }));
console.log('LANG TEST PASS');
