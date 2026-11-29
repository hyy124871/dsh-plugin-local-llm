// 代码生成通道回归：语言识别、意图识别、重试回溯、代码块清洗、文件名。
import { isCodeRequest, detectLanguage, codePromptFromMessages, extractCode, codeFileName, CODE_SYSTEM } from '../src/codegen.mjs';

let checks = 0;
function ok(v, label) { checks += 1; if (!v) throw new Error('FAIL: ' + label); }
function eq(a, b, label) { ok(JSON.stringify(a) === JSON.stringify(b), label + ' got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b)); }

ok(isCodeRequest('用 Python 写一个批量重命名文件的脚本'), 'python 代码请求');
ok(isCodeRequest('写一个 JavaScript 函数，把数组去重'), 'js 代码请求');
ok(isCodeRequest('实现一个快速排序算法'), '通用算法请求');
ok(isCodeRequest('写一个贪吃蛇小游戏'), '游戏代码请求');
ok(!isCodeRequest('加入可以生成代码'), '插件需求不误判');
ok(!isCodeRequest('这段代码为什么报错？'), '排错问题不误判');
ok(!isCodeRequest('介绍一下 Python 的历史'), '普通问答不误判');

eq(detectLanguage('用 Python 写脚本').id, 'python', 'Python 识别');
eq(detectLanguage('写个 TypeScript 组件').ext, '.ts', 'TS 扩展名');
eq(detectLanguage('写一段 SQL 查询').id, 'sql', 'SQL 识别');
eq(detectLanguage('写一个 PowerShell 脚本').ext, '.ps1', 'PowerShell 扩展名');
eq(detectLanguage('写个 C++ 程序').id, 'cpp', 'C++ 识别');
eq(detectLanguage('写个 go 服务').id, 'go', 'Go 识别');

const retry = codePromptFromMessages([
  { role: 'user', content: '用 Python 写一个爬虫脚本' },
  { role: 'assistant', content: '本地代码已生成。' },
  { role: 'user', content: '重新生成，刚才有问题' },
]);
eq(retry, '用 Python 写一个爬虫脚本', '重试回溯原始代码请求');

eq(codePromptFromMessages([{ role: 'user', content: '介绍你自己' }]), '介绍你自己', '普通消息原样返回');
eq(extractCode('```python\nprint("hi")\n```'), 'print("hi")', '清洗 Python 代码块');
eq(extractCode('以下是代码：\nfor i in range(3):\n    print(i)'), 'for i in range(3):\n    print(i)', '清洗前置说明');
ok(extractCode('```js\nconst x = 1;\nconsole.log(x);\n```').includes('const x'), 'JS 代码块');
ok(codeFileName(1234567890, { ext: '.py' }).startsWith('code-'), '文件名前缀');
ok(codeFileName(1234567890, { ext: '.py' }).endsWith('.py'), '文件扩展名');
ok(CODE_SYSTEM.includes('只输出代码本身'), '系统提示要求只输出代码');

console.log(JSON.stringify({ checks, languages: 17 }));
console.log('CODEGEN TEST PASS');
