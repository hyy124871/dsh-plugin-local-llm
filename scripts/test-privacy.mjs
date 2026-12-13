// A10 隐私合规 + B9 安全剩余切口的纯函数/本地文件测试。
// 不启动 llama-server，不联网；全部在临时目录完成。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  zonesFromConfig, dirStats, scanZones, classifyFile, cacheCleanTargets, cleanCache,
  parseWordList, scanSensitive, encryptBuffer, decryptBuffer, encryptJson, decryptJson,
  telemetryPolicy, offlineActionAllowed, hostAllowed, checkOutbound, recordNetwork, networkAudit,
  licenseInfo, commercialPrompt, aiMetadata, insertPngText, minorPolicy, retentionPolicies, retentionPlan,
  createBackupBundle, restoreBackupBundle, migrationBundle, privacyStatement, fileModeFor, hardenPermissions,
  confirmPhrase, confirmMatches, buildInventory, secureErase, thirdPartyNotices, thirdPartyNoticesMarkdown,
  auditCsv, DEFAULT_HOST_WHITELIST,
} from '../src/privacy.mjs';
import {
  keyActive, isLoopbackHost, lanSafety, bodyLimitBytes, checkSpawn, toolSandboxPolicy, checkToolPath,
  readOnlyBlocked, privilegeInfo, uacAdvice, privacyModePolicy, verifyRuntimeFile, auditCsv as auditCsv2,
} from '../src/security.mjs';

let checks = 0;
function ok(cond, name) {
  checks += 1;
  if (!cond) { console.error('FAIL:', name); process.exitCode = 1; throw new Error(name); }
  console.log('  ok', name);
}
function eq(a, b, name) { ok(JSON.stringify(a) === JSON.stringify(b), `${name} (${JSON.stringify(a)})`); }

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsl-privacy-'));
const models = path.join(root, 'models');
const cache = path.join(root, 'cache');
const logs = path.join(root, 'logs');
const media = path.join(root, 'media');
for (const d of [models, cache, logs, media]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(models, 'a.gguf'), Buffer.alloc(2048));
fs.writeFileSync(path.join(cache, 'tmp.bin'), Buffer.alloc(512));
fs.writeFileSync(path.join(logs, 'server.log'), 'hello');
fs.writeFileSync(path.join(media, 'out.png'), Buffer.alloc(128));

try {
  // A10-001/002：目录统计与分区聚合
  const ds = dirStats(models);
  ok(ds.exists && ds.bytes === 2048 && ds.files === 1, 'A10-001 dirStats 真实字节');
  const zones = [
    { id: 'models', label: '模型', paths: [models] },
    { id: 'cache', label: '缓存', paths: [cache] },
    { id: 'media', label: '生成物', paths: [media] },
  ];
  const usage = scanZones(zones);
  ok(usage.totalBytes === 2048 + 512 + 128, 'A10-002 scanZones 合计');
  eq(usage.zones.map((z) => z.id), ['models', 'cache', 'media'], 'A10-002 分区顺序');
  eq(classifyFile('x.gguf'), 'model', 'A10-002 归类模型');
  eq(classifyFile('x.png'), 'generated', 'A10-002 归类生成物');

  // A10-003：只清 cache/logs
  const targets = cacheCleanTargets([...zones, { id: 'logs', paths: [logs] }]);
  eq(targets.sort(), [cache, logs].sort(), 'A10-003 清理目标只含 cache/logs');
  const dry = cleanCache(targets, { dryRun: true });
  ok(dry.removedFiles === 2 && fs.existsSync(path.join(cache, 'tmp.bin')), 'A10-003 dry-run 不删除');
  const real = cleanCache(targets);
  ok(real.removedFiles === 2 && !fs.existsSync(path.join(cache, 'tmp.bin')) && fs.existsSync(cache), 'A10-003 实删且保留目录');
  ok(fs.existsSync(path.join(models, 'a.gguf')) && fs.existsSync(path.join(media, 'out.png')), 'A10-003 不动模型与生成物');

  // BUG-11：目录按真实文件数记账；keepRecentMs 真的能保留最近文件。
  const cache2 = path.join(root, 'cache2');
  fs.mkdirSync(path.join(cache2, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(cache2, 'nested', 'a.bin'), 'a');
  fs.writeFileSync(path.join(cache2, 'nested', 'b.bin'), 'b');
  fs.writeFileSync(path.join(cache2, 'c.bin'), 'c');
  const counted = cleanCache([cache2]);
  ok(counted.removedFiles === 3, 'BUG-11 目录内 3 个文件按 3 计数 | got=' + counted.removedFiles);
  const cache3 = path.join(root, 'cache3');
  fs.mkdirSync(cache3, { recursive: true });
  const oldFile = path.join(cache3, 'old.bin');
  const freshFile = path.join(cache3, 'fresh.bin');
  fs.writeFileSync(oldFile, 'old');
  fs.writeFileSync(freshFile, 'fresh');
  const oldTime = new Date(Date.now() - 48 * 3600000);
  fs.utimesSync(oldFile, oldTime, oldTime);
  const kept = cleanCache([cache3], { keepRecentMs: 24 * 3600000 });
  ok(kept.removedFiles === 1 && fs.existsSync(freshFile) && !fs.existsSync(oldFile), 'BUG-11 keepRecentMs 保留最近文件');

  // A10-004：敏感词默认关闭，命中只提示
  eq(parseWordList('密码,验证码\n银行卡'), ['密码', '验证码', '银行卡'], 'A10-004 词表解析');
  const hit = scanSensitive('请输入密码和验证码', ['密码', '验证码']);
  ok(hit.count === 2 && hit.enabled, 'A10-004 命中计数');

  // A10-005：AES-GCM 往返 + 错误口令
  const env = encryptBuffer(Buffer.from('本地对话内容'), 'pass1234');
  ok(env.alg === 'aes-256-gcm' && env.data !== '本地对话内容', 'A10-005 加密信封');
  ok(decryptBuffer(env, 'pass1234').toString('utf8') === '本地对话内容', 'A10-005 解密往返');
  let wrong = false;
  try { decryptBuffer(env, 'bad-pass'); } catch { wrong = true; }
  ok(wrong, 'A10-005 错误口令拒绝');
  ok(decryptJson(encryptJson({ a: 1 }, 'pass1234'), 'pass1234').a === 1, 'A10-005 JSON 往返');

  // A10-006/007：配置与日志脱敏由 security 覆盖，这里验证迁移包不带明文
  const mig = migrationBundle({ config: { apiKey: 'llm-secret', hfToken: 'hf_secret', apiService: { apiKey: 'sk-123', hmacSecret: 'h' }, media: { api: { apiKey: 'sk-media' } } } });
  ok(!JSON.stringify(mig).includes('llm-secret') && !JSON.stringify(mig).includes('sk-123') && !JSON.stringify(mig).includes('sk-media'), 'A10-006 迁移包脱敏');
  ok(mig.secretsOmitted === true, 'A10-018 迁移包标记');

  // A10-008：遥测默认关
  ok(telemetryPolicy({}).enabled === false, 'A10-008 默认零遥测');
  ok(telemetryPolicy({ privacy: { telemetry: true } }).enabled === false, 'A10-008 缺同意时间仍关闭');
  ok(telemetryPolicy({ privacy: { telemetry: true, telemetryConsentAt: '2026-12-10' } }).enabled === true, 'A10-008 显式 opt-in 才开');

  // A10-009：完全离线
  ok(offlineActionAllowed({ privacy: { offlineOnly: true } }, 'download').allowed === false, 'A10-009 离线禁下载');
  ok(offlineActionAllowed({ privacy: { offlineOnly: true } }, 'snapshot').allowed === true, 'A10-009 离线仍可读');
  ok(offlineActionAllowed({ supply: { offlineOnly: true } }, 'update').allowed === false, 'A10-009 兼容 supply.offlineOnly');

  // A10-010/011：出网审计与白名单
  ok(hostAllowed('cdn-lfs.huggingface.co') && !hostAllowed('evil.example.com'), 'A10-011 子域白名单');
  ok(hostAllowed('anything.test', '*'), 'A10-011 通配');
  const guardCfg = { privacy: { networkGuard: true } };
  ok(checkOutbound('https://hf-mirror.com/a', guardCfg).allowed === true, 'A10-011 放行镜像');
  ok(checkOutbound('https://evil.example.com/a', guardCfg).allowed === false, 'A10-011 拦截未知域名');
  recordNetwork({ host: 'huggingface.co', purpose: 'download', bytes: 1024, ok: true });
  const net = networkAudit(5);
  ok(net.length >= 1 && net[0].host === 'huggingface.co' && net[0].bytes === 1024, 'A10-010 出网审计落盘');

  // A10-012/013：许可
  eq(licenseInfo({}).license, '未知', 'A10-012 缺失显示未知');
  ok(licenseInfo({ license: 'Apache-2.0', commercial: false }).note.includes('禁止商用'), 'A10-013 非商用提示');
  ok(commercialPrompt({ id: 'm1', commercial: false }, {}).required === true, 'A10-013 首次提示');
  ok(commercialPrompt({ id: 'm1', commercial: false }, { privacy: { licensePromptSkip: ['m1'] } }).required === false, 'A10-013 可不再提示');

  // A10-014：AI 标识（PNG tEXt）
  const pngHead = Buffer.from('89504e470d0a1a0a', 'hex');
  const fakePng = Buffer.concat([pngHead, Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])]);
  const marked = insertPngText(fakePng, aiMetadata({ model: 'qwen' }));
  ok(marked.includes(Buffer.from('AI-Generated')), 'A10-014 写入 AI 标识');
  ok(insertPngText(Buffer.from('notpng'), {}).toString() === 'notpng', 'A10-014 非 PNG 原样返回');

  // A10-015：未成年人模式
  ok(minorPolicy({}).allowGenerate === true, 'A10-015 默认不限制');
  ok(minorPolicy({ privacy: { minorMode: true } }).allowGenerate === false, 'A10-015 开启后限制生成');

  // A10-016：保留策略
  const old = { path: 'old.log', mtimeMs: Date.now() - 40 * 86400000 };
  const fresh = { path: 'new.log', mtimeMs: Date.now() - 2 * 86400000 };
  eq(retentionPlan([old, fresh], { days: 30 }).map((x) => x.path), ['old.log'], 'A10-016 到期筛选');
  eq(retentionPolicies({ privacy: { retention: { logs: 7, media: 0 } } }).logs, 7, 'A10-016 保留天数');

  // A10-017：加密备份
  const bundle = createBackupBundle({ config: { a: 1 }, audit: [{ event: 'x' }], models: [{ id: 'm' }] }, 'pass1234');
  const restored = restoreBackupBundle(bundle, 'pass1234');
  ok(restored.config.a === 1 && restored.models[0].id === 'm', 'A10-017 备份往返');
  let bad = false;
  try { restoreBackupBundle(bundle, 'nope'); } catch { bad = true; }
  ok(bad, 'A10-017 错误口令拒绝');

  // A10-019：隐私说明
  ok(privacyStatement().length === 6 && privacyStatement().every((x) => x.area && x.local), 'A10-019 隐私说明六项');

  // A10-020：权限
  eq(fileModeFor('dir'), 0o700, 'A10-020 目录 0700');
  eq(fileModeFor('secret'), 0o600, 'A10-020 密钥 0600');
  const hard = hardenPermissions(root, 'dir');
  ok(hard.mode === 0o700 && (process.platform === 'win32' ? hard.skipped === true && hard.icacls.includes('icacls') : hard.ok === true), 'A10-020 权限收紧/Windows ACL 建议');

  // A10-021：确认词
  eq(confirmPhrase('delete', 'Qwen'), '删除 Qwen', 'A10-021 确认词');
  ok(confirmMatches('delete', 'Qwen', '删除 Qwen') && !confirmMatches('delete', 'Qwen', 'Qwen'), 'A10-021 匹配');

  // A10-022：审计 CSV
  const csv = auditCsv([{ at: 't', event: 'e', pid: 1, source: '"x"', ip: '127.0.0.1' }]);
  ok(csv.startsWith('at,event,pid,source,ip') && csv.includes('""x""'), 'A10-022 审计 CSV 转义');

  // A10-023：数据清单
  const inv = buildInventory(zones);
  ok(inv.items.length === 3 && inv.totalBytes === 2048 + 128, 'A10-023 清单汇总');

  // A10-024：普通删除与覆写删除
  const f1 = path.join(media, 'del1.bin'); fs.writeFileSync(f1, 'abc');
  const r1 = await secureErase(f1);
  ok(r1.removed && !fs.existsSync(f1) && r1.overwritten === false, 'A10-024 默认普通删除');
  const f2 = path.join(media, 'del2.bin'); fs.writeFileSync(f2, Buffer.alloc(4096, 7));
  const r2 = await secureErase(f2, { overwrite: true, chunkSize: 1024 });
  ok(r2.overwritten === true && r2.bytes === 4096 && !fs.existsSync(f2), 'A10-024 覆写删除');

  // A10-025：第三方许可
  ok(thirdPartyNotices().some((x) => x.name === 'llama.cpp') && thirdPartyNoticesMarkdown().includes('llama.cpp'), 'A10-025 第三方许可');

  // B9：Key 生命周期
  ok(keyActive({ enabled: true }).ok, 'B9-004 正常 Key');
  ok(keyActive({ enabled: false }).reason === 'key_disabled', 'B9-004 禁用');
  ok(keyActive({ enabled: true, expiresAt: '2000-01-01T00:00:00Z' }).reason === 'key_expired', 'B9-004 过期');
  ok(keyActive({ enabled: true, retireAt: '2000-01-01T00:00:00Z' }).reason === 'key_retired', 'B9-002 过渡期结束');

  // B9-006/007：监听边界
  ok(isLoopbackHost('127.0.0.1') && isLoopbackHost('localhost') && !isLoopbackHost('0.0.0.0'), 'B9-006 回环判定');
  ok(lanSafety({ apiService: { enabled: false } }).exposed === false, 'B9-007 默认不暴露');
  ok(lanSafety({ apiService: { enabled: true, allowLan: true, lanConfirmed: false } }).ok === false, 'B9-007 局域网需确认');
  ok(lanSafety({ apiService: { enabled: true, allowLan: true, lanConfirmed: true, requireKey: false } }).ok === false, 'B9-007 局域网必须要求 Key');

  // B9-010：请求体
  ok(bodyLimitBytes({}) === 32 * 1024 * 1024 && bodyLimitBytes({ apiService: { maxBodyMB: 999 } }) === 512 * 1024 * 1024, 'B9-010 请求体上限与封顶');

  // B9-012/025：命令与工具沙箱
  ok(checkSpawn('llama-server', ['--version']).ok, 'B9-012 白名单命令');
  ok(checkSpawn('llama-server', ['x; rm -rf /']).ok === false, 'B9-012 拒绝 shell 元字符');
  ok(checkSpawn('powershell.exe', ['-Command', 'x']).ok === false, 'B9-012 拒绝未白名单');
  const sandbox = { enabled: true, roots: [models] };
  ok(checkToolPath(path.join(models, 'a.gguf'), sandbox).ok, 'B9-025 沙箱内放行');
  ok(checkToolPath(path.join(media, 'out.png'), sandbox).ok === false, 'B9-025 越界拒绝');

  // B9-026：只读
  ok(readOnlyBlocked({ lab: { readOnly: true } }, 'patch').blocked, 'B9-026 只读禁写');
  ok(readOnlyBlocked({ lab: { readOnly: true } }, 'snapshot').blocked === false, 'B9-026 只读可读');
  ok(readOnlyBlocked({ lab: { readOnly: false } }, 'patch').blocked === false, 'B9-026 非只读放行');

  // B9-023/024：权限提示
  ok(typeof privilegeInfo().elevated === 'boolean', 'B9-023 权限探测');
  ok(uacAdvice(false).needed === false && uacAdvice(true).text.includes('管理员'), 'B9-024 UAC 文案');

  // B9-030：隐私模式
  ok(privacyModePolicy({ privacy: { privacyMode: true } }).persistRequest === false, 'B9-030 隐私模式不落盘');
  ok(privacyModePolicy({}).persistRequest === true, 'B9-030 默认普通模式');

  // B9-020：运行时哈希
  const exe = path.join(root, 'fake.exe'); fs.writeFileSync(exe, 'binary');
  const sha = crypto.createHash('sha256').update('binary').digest('hex');
  ok(verifyRuntimeFile(exe, sha).ok && verifyRuntimeFile(exe, sha).checked, 'B9-020 哈希一致');
  ok(verifyRuntimeFile(exe, '0'.repeat(64)).ok === false, 'B9-020 哈希不一致');
  ok(verifyRuntimeFile(exe, '').checked === false, 'B9-020 缺哈希明确未校验');
  ok(auditCsv2([]).split('\n')[0] === 'at,event,pid,source,ip', 'B9-027 审计导出表头');

  // 默认值检查
  ok(zonesFromConfig({}).length === 6, 'A10-001 六个默认数据分区');
  ok(DEFAULT_HOST_WHITELIST.includes('huggingface.co'), 'A10-011 默认白名单含 HF');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`PRIVACY PASS (${checks} checks)`);
