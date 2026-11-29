// 通用本地代码生成：识别语言、清洗模型输出、保存为真实源码文件。
// 这里只负责“把模型写的代码落盘并返回链接”，不执行代码，也不接管 Harness 的工具编排。

const LANGS = [
  { id: 'python', label: 'Python', ext: '.py', fence: 'python', re: /\b(python|py|pytest|pandas|numpy|flask|django|fastapi)\b|python/i },
  { id: 'typescript', label: 'TypeScript', ext: '.ts', fence: 'typescript', re: /\b(typescript|ts|tsx|deno)\b/i },
  { id: 'javascript', label: 'JavaScript', ext: '.js', fence: 'javascript', re: /\b(javascript|js|node\.js|nodejs|react|vue|npm)\b/i },
  { id: 'java', label: 'Java', ext: '.java', fence: 'java', re: /\b(java|spring|maven|gradle)\b/i },
  { id: 'cpp', label: 'C++', ext: '.cpp', fence: 'cpp', re: /(c\+\+|cpp|cmake|clang)/i },
  { id: 'c', label: 'C', ext: '.c', fence: 'c', re: /(c\s*语言|c\s*程序|c\s*代码|c\s*实现|\.c\b|gcc\b)(?!\+\+)/i },
  { id: 'csharp', label: 'C#', ext: '.cs', fence: 'csharp', re: /(c#|csharp|\.net|dotnet)/i },
  { id: 'rust', label: 'Rust', ext: '.rs', fence: 'rust', re: /\b(rust|cargo)\b/i },
  { id: 'go', label: 'Go', ext: '.go', fence: 'go', re: /(golang|go\s*语言|写个\s*go|go\s*(程序|代码|脚本|函数|服务))/i },
  { id: 'sql', label: 'SQL', ext: '.sql', fence: 'sql', re: /\b(sql|mysql|postgres|sqlite|数据库查询)\b/i },
  { id: 'powershell', label: 'PowerShell', ext: '.ps1', fence: 'powershell', re: /\b(powershell|pwsh|ps1)\b/i },
  { id: 'bash', label: 'Shell', ext: '.sh', fence: 'bash', re: /\b(bash|shell|sh|linux命令|终端脚本)\b/i },
  { id: 'php', label: 'PHP', ext: '.php', fence: 'php', re: /\bphp\b/i },
  { id: 'ruby', label: 'Ruby', ext: '.rb', fence: 'ruby', re: /\bruby\b/i },
  { id: 'kotlin', label: 'Kotlin', ext: '.kt', fence: 'kotlin', re: /\bkotlin\b/i },
  { id: 'swift', label: 'Swift', ext: '.swift', fence: 'swift', re: /\bswift\b/i },
  { id: 'r', label: 'R', ext: '.r', fence: 'r', re: /(r\s*语言|写个\s*r\b|r\s*(脚本|代码|统计|统计脚本|分析|做统计))/i },
];

const ACTION = /(生成|写|实现|创建|搭建|写个|做个|做一?个|帮我|给我|来一?段|来一?个|生成一?个|make|build|create|generate|write|implement|code)/i;
const CODE_NOUN = /(代码|源码|脚本|程序|函数|算法|类|接口|组件|项目|游戏|小游戏|爬虫|自动化|code|script|program|function|algorithm|component|game|project|api)/i;
const NEG = /(为什么|怎么|如何|解释|区别|报错|错误|有问题|不对|难看|看不懂|review|explain|difference|what is)/i;
const RETRY = /(重新生成|重新做|重做|再写|改一下|修改一下|修复|fix|regenerate|try again)/i;

export function detectLanguage(text) {
  const s = String(text || '');
  for (const l of LANGS) if (l.re.test(s)) return l;
  return { id: 'text', label: '代码', ext: '.txt', fence: 'text' };
}

export function isCodeRequest(text) {
  const s = String(text || '').trim();
  if (!s || s.length > 600) return false;
  if (/session title|conversation title|json array of human messages/i.test(s)) return false;
  if (/^\s*[\{\[]/.test(s) || /"messages"\s*:|"role"\s*:/i.test(s)) return false;
  if (NEG.test(s) && !RETRY.test(s)) return false;
  // “加入/支持/增加代码生成能力”是改插件需求，不是让模型现在写一段代码。
  if (/(加入|增加|支持|升级|插件|功能|能否|可不可以)/.test(s)) return false;
  if (!ACTION.test(s)) return false;
  if (!CODE_NOUN.test(s) && detectLanguage(s).id === 'text') return false;
  return true;
}

function isInjected(text) {
  const s = String(text || '').trim();
  return /^(<system-reminder>|Time sampled while preparing turn|Current working directory:|Current DSH file policy:|Elapsed since the preceding|Browser time zone|Background information:)/i.test(s)
    || /<\/?system-reminder>|<\/?current-date>/i.test(s);
}

function userText(m) {
  if (!m || m.role !== 'user') return '';
  if (typeof m.content === 'string') return m.content;
  if (Array.isArray(m.content)) return m.content.map((p) => (p && (p.type === 'text' || p.type === 'input_text') ? p.text : '')).filter(Boolean).join('\n');
  return '';
}

/** 重试时回溯最近一次真实代码请求，避免把“重新生成”当主题。 */
export function codePromptFromMessages(messages) {
  const list = Array.isArray(messages) ? messages : [];
  let last = null;
  let lastText = '';
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i];
    if (!m || m.role !== 'user' || isInjected(userText(m))) continue;
    last = m;
    lastText = userText(m).trim();
    break;
  }
  if (!last) return '';
  if (isCodeRequest(lastText)) return lastText;
  if (!RETRY.test(lastText)) return lastText;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i];
    if (!m || m.role !== 'user' || m === last || isInjected(userText(m))) continue;
    const t = userText(m).trim();
    if (isCodeRequest(t)) return t;
  }
  return lastText;
}

/** 从模型输出里取真正的代码：优先最长的 Markdown 代码块，否则取全文。 */
export function extractCode(raw) {
  const s = String(raw || '').replace(/^\uFEFF/, '').trim();
  const blocks = [...s.matchAll(/```(?:[a-zA-Z0-9_+-]+)?\s*([\s\S]*?)```/g)].map((m) => m[1].trim());
  if (blocks.length) {
    const longest = blocks.sort((a, b) => b.length - a.length)[0];
    if (longest) return longest;
  }
  return s
    .replace(/^以下是[^\n]*\n?/i, '')
    .replace(/^代码如下[：:]\s*\n?/i, '')
    .trim();
}

export function codeFileName(ts, lang) {
  const stamp = Number(ts || Date.now()).toString(36);
  const safe = String(lang?.ext || '.txt').replace(/[^a-z0-9.]/gi, '');
  return 'code-' + stamp + safe;
}

export function codePreview(code, maxChars = 5000, lang = null) {
  const s = String(code || '');
  if (s.length <= maxChars) return s;
  const comment = lang?.id === 'python' ? '# …代码较长，完整内容请下载文件' : '// …代码较长，完整内容请下载文件';
  return s.slice(0, maxChars) + '\n\n' + comment;
}

export const CODE_SYSTEM = '你是严谨的程序员。根据用户需求直接编写可运行代码。' +
  '只输出代码本身，不要解释、不要步骤、不要 Markdown 围栏、不要省略号或“此处省略”。' +
  '必须包含完整导入/依赖声明、完整函数/类/主程序入口，能直接保存运行；不要引用不存在的文件或网络资源。' +
  '如果用户指定语言就严格使用该语言；没有指定则用 Python。';

export const LANGUAGES = LANGS.map((x) => x.id);
