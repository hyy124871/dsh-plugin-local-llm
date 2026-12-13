// A.1 前置稳定线自测：状态机、OOM 结构化、上下文分段、配置 .bak 恢复。
// 全部用临时目录，不碰真实 ~/.dsh/local-llm。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { attachServerState, transitionServer, canTransitionServer } from '../src/server-state.mjs';
import { classifyUpstream } from '../src/errors.mjs';
import { budgetView } from '../src/budget.mjs';
import { isPathInside, safeChildPath } from '../src/paths.mjs';

let checks = 0;
const ok = (name) => { checks++; console.log('ok', checks, '-', name); };

// 1) 状态机：非法迁移被拒绝，合法链路可走。
const state = attachServerState({ status: 'stopped' }, 'test');
ok('初始 stopped');
state.status = 'running'; // stopped -> running 非法
assert.equal(state.status, 'stopped');
assert.match(String(state.lastStateError || ''), /stopped.*running/);
ok('拒绝 stopped→running');
transitionServer(state, 'starting', 'start');
assert.equal(state.status, 'starting');
ok('stopped→starting');
state.status = 'running';
assert.equal(state.status, 'running');
ok('starting→running');
transitionServer(state, 'stopping', 'stop');
assert.equal(state.status, 'stopping');
ok('running→stopping');
state.status = 'stopped';
assert.equal(state.status, 'stopped');
ok('stopping→stopped');
assert.equal(canTransitionServer('running', 'stopped'), false);
assert.equal(canTransitionServer('running', 'stopping'), true);
ok('迁移表');

// 2) OOM 结构化：needGB / haveGB / stage 都要有。
const oom = classifyUpstream(new Error('failed to allocate 512.00 MiB (device 0)'), { stage: 'startup', haveGB: 2 });
assert.equal(oom.error.code, 'LOCAL_OOM');
assert.equal(oom.error.needGB, 0.5);
assert.equal(oom.error.haveGB, 2);
assert.equal(oom.error.stage, 'startup');
ok('LOCAL_OOM 结构化');
const oom2 = classifyUpstream('ErrorOutOfDeviceMemory: Device memory allocation failed', { stage: 'generation', vramGB: 2 });
assert.equal(oom2.error.code, 'LOCAL_OOM');
assert.equal(oom2.error.haveGB, 2);
ok('Vulkan OOM 识别');

// 3) 上下文分段：三段之和等于 used，output 是预留。
const b = budgetView({
  usedTokens: 1000,
  outputTokens: 200,
  contextLimit: 4096,
  sections: {
    system: { afterChars: 100 },
    history: { afterChars: 250 },
    tool: { afterChars: 150 },
  },
});
assert.equal(b.system + b.history + b.tools, b.used);
assert.equal(b.output, 200);
assert.equal(b.total, 4096);
assert.ok(Math.abs((b.system + b.history + b.tools) - 1000) <= 0.001);
ok('上下文三段与 used 对齐');
assert.equal(b.system, 200);
assert.equal(b.history, 500);
assert.equal(b.tools, 300);
ok('分段比例');

// 4) 路径边界：前缀相同但不是同一目录，必须拒绝。
const root = path.join(os.tmpdir(), 'dsh-root');
assert.equal(isPathInside(root, path.join(root, 'ok.txt')), true);
assert.equal(isPathInside(root, root + '2'), false);
assert.equal(isPathInside(root, path.join(root, '..', 'escape.txt')), false);
assert.equal(safeChildPath(root, '../escape.txt'), '');
assert.equal(safeChildPath(root, 'ok.txt'), path.join(path.resolve(root), 'ok.txt'));
ok('路径边界');

// 5) 配置损坏：优先 .bak，坏文件改名留证。
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-foundation-'));
const cfgFile = path.join(home, 'config.json');
const bakFile = cfgFile + '.bak';
fs.writeFileSync(cfgFile, '{"broken":', 'utf8');
fs.writeFileSync(bakFile, JSON.stringify({
  workspace: 'backup-workspace',
  modelsDir: path.join(home, 'backup-models'),
  runtime: { ctx: 123456 },
}), 'utf8');
process.env.LOCAL_LLM_HOME = home;
const settings = await import('../src/settings.mjs?foundation=' + Date.now());
const recovered = settings.loadConfig();
assert.equal(recovered.workspace, 'backup-workspace');
assert.equal(recovered.modelsDir, path.join(home, 'backup-models'));
assert.equal(recovered.runtime.ctx, 123456);
ok('从 .bak 恢复配置');
const recovery = settings.configRecoveryStatus();
assert.equal(recovery.source, 'backup');
assert.equal(recovery.brokenFile.includes('.corrupt-'), true);
assert.equal(fs.existsSync(recovery.brokenFile), true);
ok('坏配置留证');
assert.doesNotThrow(() => JSON.parse(fs.readFileSync(cfgFile, 'utf8')));
ok('恢复后的 config 可解析');

// 5) 写配置前把上一份好配置留成 .bak。
settings.writeConfig({ ...recovered, workspace: 'second-workspace' });
const backup = JSON.parse(fs.readFileSync(bakFile, 'utf8'));
assert.equal(backup.workspace, 'backup-workspace');
assert.equal(JSON.parse(fs.readFileSync(cfgFile, 'utf8')).workspace, 'second-workspace');
ok('writeConfig 维护 .bak');

fs.rmSync(home, { recursive: true, force: true });
console.log(`FOUNDATION PASS (${checks} checks)`);
