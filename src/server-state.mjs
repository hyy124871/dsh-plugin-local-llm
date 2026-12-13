// 服务状态机：把 stopped → starting → running → stopping → stopped 的迁移收敛到一处。
//
// 旧代码里有 status = 'loading' 的历史写法；这里保留 loading 作为 starting 的
// 兼容别名，避免面板/旧 server.json 读不出来。非法迁移不抛异常：拒绝赋值并记录
// lastStateError，主链路继续走，避免一个状态字符串把启动/停止整条链路打断。

export const SERVER_STATES = ['stopped', 'starting', 'loading', 'running', 'stopping', 'error'];

const TRANSITIONS = {
  stopped: ['starting', 'loading', 'error'],
  starting: ['running', 'stopped', 'error', 'starting'],
  loading: ['running', 'stopped', 'error', 'starting', 'loading'],
  running: ['stopping', 'error', 'starting'],
  stopping: ['stopped', 'error'],
  error: ['stopped', 'starting', 'loading', 'error'],
};

export function normalizeServerState(value) {
  const s = String(value || '').trim().toLowerCase();
  return SERVER_STATES.includes(s) ? s : 'stopped';
}

export function canTransitionServer(from, to) {
  const a = normalizeServerState(from);
  const b = normalizeServerState(to);
  return Boolean(TRANSITIONS[a] && TRANSITIONS[a].includes(b));
}

function stateError(target, from, to) {
  const msg = `非法服务状态迁移：${from} → ${to}`;
  target.lastStateError = msg;
  target.lastStateErrorAt = new Date().toISOString();
  console.warn('[local-llm] ' + msg);
}

/**
 * 给 server/candidate 对象挂状态机。对象原有 status 作为初始态；
 * 之后所有 target.status = x 都经过 canTransitionServer 校验。
 */
export function attachServerState(target, label = 'server') {
  if (!target || typeof target !== 'object') throw new Error('attachServerState 需要对象');
  if (target.__serverStateMachine) return target;
  const initial = normalizeServerState(target.status);
  let state = initial;
  const history = [{ at: new Date().toISOString(), from: null, to: state, reason: 'init' }];
  try { delete target.status; } catch { /* ignore */ }
  Object.defineProperty(target, 'status', {
    enumerable: true,
    configurable: true,
    get() { return state; },
    set(next) {
      const want = normalizeServerState(next);
      if (want === state) return;
      if (!canTransitionServer(state, want)) {
        stateError(target, state, want);
        return;
      }
      const from = state;
      state = want;
      history.push({ at: new Date().toISOString(), from, to: want, reason: String(target.__stateReason || '') });
      if (history.length > 24) history.shift();
      target.statusHistory = history.slice(-12);
      target.__stateReason = '';
    },
  });
  Object.defineProperty(target, '__serverStateMachine', { value: true, enumerable: false });
  Object.defineProperty(target, 'statusLabel', { value: label, enumerable: false });
  target.statusHistory = history;
  return target;
}

/** 带原因的迁移；不合法时同 attach 的 setter 一样拒绝。 */
export function transitionServer(target, next, reason = '') {
  if (!target) return false;
  target.__stateReason = String(reason || '');
  const before = normalizeServerState(target.status);
  target.status = next;
  return normalizeServerState(target.status) === normalizeServerState(next) && normalizeServerState(target.status) !== before;
}
