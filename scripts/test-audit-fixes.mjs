// 2.1.0 审查修复回归：schema $ref、RAG 倒排/文件列表、RepoMap 缓存、SRT、KV/GGUF 状态。
// 用临时数据目录，不污染真实 ~/.dsh/local-llm。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-audit-'));
process.env.LOCAL_LLM_HOME = root;

const { validateJsonSchema } = await import('../src/supply.mjs');
const { buildRagIndex, retrieve, ragStatus, clearRagIndex } = await import('../src/rag.mjs');
const { buildRepoMap } = await import('../src/repomap.mjs');
const { shiftSrt } = await import('../src/audio.mjs');
const { kvSlotsStatus, clearKvSlots } = await import('../src/runtime.mjs');
const { ggufStatus } = await import('../src/gguf-tools.mjs');
const { saveReplay, listReplay } = await import('../src/replay.mjs');

let checks = 0;
function ok(cond, label) {
  checks += 1;
  if (!cond) throw new Error('FAIL: ' + label);
}

// 1. schema $ref / JSON Pointer / 不支持关键字透传
const schema = {
  $defs: { reply: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } } },
  $ref: '#/$defs/reply',
};
ok(validateJsonSchema({ text: 'ok' }, schema).ok, '$ref 本地定义通过');
const badRef = validateJsonSchema({ text: 1 }, schema);
ok(!badRef.ok && badRef.errors.length > 0, '$ref 类型错误被拒');
ok(validateJsonSchema({ x: 1 }, { oneOf: [{ type: 'object' }] }).supported === false, 'oneOf 标记 unsupported');

// 2. RAG：offset 行号、倒排检索、文件列表、耗时
const docs = path.join(root, 'docs');
fs.mkdirSync(docs, { recursive: true });
fs.writeFileSync(path.join(docs, 'a.md'), '# 标题\n第一段\n本地模型 RAG 关键词\n', 'utf8');
fs.writeFileSync(path.join(docs, 'b.md'), '另一份文档\n完全不同的内容\n', 'utf8');
const built = buildRagIndex({ dir: docs, maxFiles: 20 });
ok(built.chunks >= 2, 'RAG 建立片段');
ok(ragStatus().filesList.includes('a.md'), 'RAG 文件列表包含 a.md');
const hits = retrieve('本地模型 关键词', 4);
ok(hits.length > 0 && hits[0].file === 'a.md', 'RAG 倒排命中 a.md');
ok(Number(hits[0].line) >= 1, 'RAG 行号由 offset 计算');
ok(ragStatus().elapsedMs >= 0, 'RAG 暴露构建耗时');
clearRagIndex();

// 3. RepoMap 缓存：第二次必须 cached=true
const repo = path.join(root, 'repo');
fs.mkdirSync(repo, { recursive: true });
fs.writeFileSync(path.join(repo, 'x.mjs'), 'export function alpha() { return 1 }\nexport const beta = 2\n', 'utf8');
fs.writeFileSync(path.join(repo, 'y.mjs'), 'import { alpha } from "./x.mjs"\nexport function gamma() { return alpha() + 2 }\n', 'utf8');
const first = buildRepoMap(repo);
const second = buildRepoMap(repo);
ok(first.rows.length >= 2, 'RepoMap 抽到符号');
ok(second.cached === true, 'RepoMap 第二次命中缓存');

// 4. SRT：BOM + CRLF + 点号毫秒 + 无毫秒
const srt = path.join(root, 'a.srt');
fs.writeFileSync(srt, '\uFEFF1\r\n00:00:01.500 --> 00:00:03.000\r\n你好\r\n\r\n2\r\n00:00:03 --> 00:00:05\r\n世界\r\n', 'utf8');
const shifted = shiftSrt(srt, 1000, 1);
ok(fs.existsSync(shifted.file), 'SRT 生成输出');
const text = fs.readFileSync(shifted.file, 'utf8');
ok(text.includes('00:00:02,500 --> 00:00:04,000'), 'SRT 点号毫秒 + offset 正确');
ok(text.includes('00:00:04,000 --> 00:00:06,000'), 'SRT 无毫秒 + offset 正确');

// 5. KV / GGUF 状态可读（不启动进程）
const kv = kvSlotsStatus();
ok(typeof kv.dir === 'string' && Array.isArray(kv.files), 'KV 槽状态结构');
ok(clearKvSlots().ok, 'KV 清空可调用');
const gguf = ggufStatus();
ok(typeof gguf.available === 'boolean', 'GGUF 工具状态结构');

// 6. Replay 强制写入异步落盘；列表最终可见
const id = saveReplay({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }, { force: true }, { force: true });
ok(Boolean(id), 'Replay 强制返回 id');
await new Promise((r) => setTimeout(r, 80));
const listed = listReplay(20).find((x) => x.id === id);
ok(Boolean(listed), 'Replay 异步写盘后可列出');
ok(listed.messages >= 1, 'Replay 元信息含消息数');

fs.rmSync(root, { recursive: true, force: true });
console.log('AUDIT FIXES PASS (' + checks + ' checks)');
