// 客户端兼容性测试：旧版服务端快照缺 apiService/media 时，根页面不应抛错。
import fs from 'node:fs';

class MockComponent {
  constructor(props) { this.props = props || {}; }
}
const ReactMock = {
  createElement: function (type, props) {
    var children = Array.prototype.slice.call(arguments, 2);
    return { type: type, props: props || {}, children: children };
  },
  Component: MockComponent,
  cloneElement: function (el, props) {
    var children = Array.prototype.slice.call(arguments, 2);
    return Object.assign({}, el, { props: Object.assign({}, el.props, props || {}), children: children.length ? children : el.children });
  },
  memo: function (x) { return x; },
  useState: function (v) { return [v, function () {}]; },
  useEffect: function () {},
  useRef: function () { return { current: null }; },
  useMemo: function (fn) { return fn(); },
  useCallback: function (fn) { return fn; },
};

const doc = {
  getElementById: function () { return null; },
  createElement: function () { return { style: {}, textContent: '', id: '', appendChild: function () {}, classList: { add: function () {}, remove: function () {} } }; },
  head: { appendChild: function () {} },
  addEventListener: function () {},
};

let factory = null;
globalThis.window = {
  __ModuleLoader__: { load: function (cfg) { factory = cfg.factory; } },
};
globalThis.document = doc;
globalThis.MutationObserver = class { observe() {} disconnect() {} };
const text = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
new Function('window', 'document', text)(globalThis.window, doc);
if (!factory) throw new Error('client factory 未注册');
const client = factory(function (name) { return name === 'react' ? ReactMock : {}; });
const test = client.__test;

const old = {
  ok: true,
  version: '1.0.0-preview',
  config: { modelsDir: 'D:\\llama-models', runtime: { ctx: 1048576 }, harness: { reasoningEffort: 'medium' } },
  runtime: { server: { status: 'running' } },
  disk: { freeGB: 50 },
  families: [],
  models: [],
  sources: [],
  recommended: null,
};
const normalized = test.normalizeSnapshot(old);
if (normalized.apiService.running !== false || !Array.isArray(normalized.media.families) || !Array.isArray(normalized.media.jobs)) {
  throw new Error('旧快照补默认值失败');
}
if (normalized.config.modelsDir !== 'D:\\llama-models' || normalized.runtime.server.status !== 'running') {
  throw new Error('旧快照已有字段被覆盖');
}
const tree = test.Landing({ snap: normalized, go: function () {}, run: function () { return Promise.resolve({}); } });
if (!tree || !tree.type) throw new Error('根页面渲染返回空');
console.log(JSON.stringify({ version: normalized.version, apiService: normalized.apiService.running, mediaFamilies: normalized.media.families.length, rootType: String(tree.type), rootChildren: tree.children.length }));
console.log('CLIENT COMPAT PASS');
process.exit(0);
