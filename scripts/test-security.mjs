// B9 安全纯函数测试：不启子进程、不碰真实配置，全部用临时目录。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  keyActive, isLoopbackHost, lanSafety, bodyLimitBytes, checkSpawn,
  toolSandboxPolicy, checkToolPath, readOnlyBlocked, privilegeInfo, uacAdvice,
  fileSha256, verifyRuntimeFile, privacyModePolicy, auditCsv, READ_ACTIONS,
  redactText, publicError, sniffFile, safeUploadName, parseCidrs, ipAllowed, rateCheck, resetRateBuckets,
} from '../src/security.mjs';

let n = 0;
function ok(cond, label) { n += 1; if (!cond) throw new Error('FAIL ' + label); }
function eq(a, b, label) { ok(a === b, label + '（实际 ' + JSON.stringify(a) + '）'); }

const now = Date.now();
ok(keyActive({ enabled: true }).ok, 'keyActive 正常');
eq(keyActive({ enabled: false }).reason, 'key_disabled', 'keyActive 禁用');
eq(keyActive({ enabled: true, expiresAt: new Date(now - 1000).toISOString() }, now).reason, 'key_expired', 'keyActive 过期');
eq(keyActive({ enabled: true, retireAt: new Date(now - 1000).toISOString() }, now).reason, 'key_retired', 'keyActive 轮换退休');

ok(isLoopbackHost('127.0.0.1') && isLoopbackHost('localhost') && isLoopbackHost('[::1]'), '回环地址识别');
ok(!isLoopbackHost('0.0.0.0') && !isLoopbackHost('192.168.1.2'), '非回环地址拒绝');

eq(lanSafety({ apiService: { enabled: false } }).exposed, false, '服务未开启不暴露');
eq(lanSafety({ apiService: { enabled: true, allowLan: false } }).reason, '仅回环', '默认仅回环');
eq(lanSafety({ apiService: { enabled: true, allowLan: true, lanConfirmed: true, requireKey: false } }).ok, false, '局域网必须 requireKey');
ok(lanSafety({ apiService: { enabled: true, allowLan: true, lanConfirmed: true, requireKey: true } }).ok, '局域网确认后放行');

eq(bodyLimitBytes({}), 32 * 1024 * 1024, '默认请求体 32MB');
eq(bodyLimitBytes({ apiService: { maxBodyMB: 9999 } }), 512 * 1024 * 1024, '请求体封顶 512MB');
eq(bodyLimitBytes({ apiService: { maxBodyMB: 0 } }), 1 * 1024 * 1024, '请求体下限 1MB');

ok(checkSpawn('llama-server', ['--port', '11434']).ok, '白名单命令放行');
eq(checkSpawn('C:\\tools\\llama-server.exe', ['--port', '1']).ok, false, '路径命令默认拒绝');
ok(checkSpawn('C:\\tools\\llama-server.exe', ['--port', '1'], { allowPaths: true }).ok, '显式 allowPaths 放行路径');
eq(checkSpawn('powershell.exe', ['-Command', 'dir']).ok, false, '非白名单命令拒绝');
eq(checkSpawn('ffmpeg', '-i a.mp4').reason, '参数必须是数组，禁止 shell 字符串', '字符串参数拒绝');
eq(checkSpawn('ffmpeg', ['a;rm -rf /']).ok, false, 'shell 元字符拒绝');
eq(checkSpawn('ffmpeg', ['a\nb']).ok, false, '控制字符拒绝');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-sec-'));
try {
  const models = path.join(tmp, 'models');
  const rag = path.join(tmp, 'rag');
  fs.mkdirSync(models); fs.mkdirSync(rag);
  const policy = toolSandboxPolicy({ modelsDir: models, rag: { dir: rag }, lab: { toolSandbox: true } });
  ok(policy.enabled && policy.roots.length === 2, '沙箱根目录');
  ok(checkToolPath(path.join(models, 'a.gguf'), policy).ok, '沙箱内放行');
  eq(checkToolPath(path.join(tmp, 'outside.txt'), policy).ok, false, '沙箱外拒绝');
  ok(checkToolPath(path.join(tmp, 'outside.txt'), { enabled: false }).ok, '沙箱关闭放行');

  eq(readOnlyBlocked({ lab: { readOnly: true } }, 'snapshot').blocked, false, '只读模式读操作放行');
  eq(readOnlyBlocked({ lab: { readOnly: true } }, 'privacyCleanCache').blocked, true, '只读模式拦截真实清理动作');
  eq(readOnlyBlocked({ lab: { readOnly: true } }, 'apiServiceCreateKey').blocked, true, '只读模式拦截真实建 Key 动作');
  eq(readOnlyBlocked({ lab: { readOnly: false } }, 'privacyCleanCache').blocked, false, '非只读不拦截');

  // BUG-01 回归：直接扫描 service.mjs 的真实 case，凡不在 READ_ACTIONS 的必须被拦。
  // 不再手写几个“看起来像”的动作名，避免白名单与真实入口再次脱节。
  const serviceSrc = fs.readFileSync(new URL('../src/service.mjs', import.meta.url), 'utf8');
  const caseNames = [...new Set([...serviceSrc.matchAll(/case '([A-Za-z0-9_]+)':/g)].map((m) => m[1]))];
  ok(caseNames.length > 100, '扫到真实动作列表（' + caseNames.length + ' 个）');
  const missing = [...READ_ACTIONS].filter((name) => !caseNames.includes(name));
  eq(missing.length, 0, 'READ_ACTIONS 不含不存在的动作：' + missing.join(','));
  const leaks = caseNames.filter((name) => name !== 'patch' && !READ_ACTIONS.has(name)
    && !readOnlyBlocked({ lab: { readOnly: true } }, name).blocked);
  eq(leaks.length, 0, '只读模式无漏拦动作：' + leaks.slice(0, 8).join(','));
  const readsOk = caseNames.filter((name) => READ_ACTIONS.has(name))
    .filter((name) => readOnlyBlocked({ lab: { readOnly: true } }, name).blocked);
  eq(readsOk.length, 0, '读取白名单全部放行：' + readsOk.join(','));

  const p = privilegeInfo();
  ok(typeof p.elevated === 'boolean' && typeof p.note === 'string', '权限探测结构');
  ok(uacAdvice(false).text.includes('不需要管理员'), 'UAC 普通权限说明');
  ok(uacAdvice(true).text.includes('管理员'), 'UAC 提权说明');

  const file = path.join(tmp, 'runtime.exe');
  fs.writeFileSync(file, 'hello');
  const sha = fileSha256(file);
  eq(sha.length, 64, '文件哈希长度');
  eq(verifyRuntimeFile(file, '').checked, false, '缺哈希明确未校验');
  ok(verifyRuntimeFile(file, sha).ok, '哈希一致');
  eq(verifyRuntimeFile(file, '0'.repeat(64)).ok, false, '哈希不一致拒绝');
  eq(verifyRuntimeFile(path.join(tmp, 'missing.exe'), sha).ok, false, '文件缺失拒绝');

  const pm = privacyModePolicy({ privacy: { privacyMode: true } });
  ok(pm.enabled && !pm.persistRequest && !pm.persistParams, '隐私模式关闭持久化');
  eq(privacyModePolicy({}).enabled, false, '默认非隐私模式');

  const csv = auditCsv([{ at: 't', event: 'e', pid: 1, source: 's', ip: '127.0.0.1' }]);
  ok(csv.split('\n')[0] === 'at,event,pid,source,ip' && csv.includes('"127.0.0.1"'), '审计 CSV');
  ok(auditCsv([{ at: 'a"b' }]).includes('"a""b"'), '审计 CSV 引号转义');

  ok(!redactText('Authorization: Bearer sk-abcdefghijklmnop').includes('abcdefghijklmnop'), '日志脱敏 Authorization');
  eq(publicError({ message: 'C:\\Users\\x\\secret.txt ECONNREFUSED' }).message.includes('C:\\Users'), false, '错误脱敏绝对路径');

  ok(sniffFile(Buffer.from('89504e470d0a1a0a0000', 'hex'), 'a.png').ok, 'PNG 魔数');
  eq(sniffFile(Buffer.from('4d5a9000', 'hex'), 'a.exe').ok, false, '伪装 exe 拒绝');
  eq(safeUploadName('../../etc/passwd').includes('..'), false, '上传文件名去穿越');

  ok(parseCidrs('192.168.1.0/24').length === 1, 'CIDR 解析');
  ok(ipAllowed('192.168.1.9', { apiService: { ipWhitelist: '192.168.1.0/24' } }), 'CIDR 命中');
  eq(ipAllowed('10.0.0.1', { apiService: { ipWhitelist: '192.168.1.0/24' } }), false, 'CIDR 未命中');

  resetRateBuckets();
  ok(rateCheck('k', 2, 2, now).ok, '限流首请求');
  ok(rateCheck('k', 2, 2, now + 1).ok, '限流第二请求');
  eq(rateCheck('k', 2, 2, now + 2).ok, false, '限流超限拒绝');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('SECURITY PASS (' + n + ' checks)');
