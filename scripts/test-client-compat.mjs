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

// 2.0：驱动下载入口必须从界面移除；媒体分组默认全部收起。
for (const label of ['下载 CPU 运行时', '下载 CUDA 12.4', '下载 Vulkan', '准备引擎（约 30MB）', '下载 ffmpeg（约 80MB）', 'runtimeDownload']) {
  if (text.includes(label)) throw new Error('界面仍残留驱动下载入口：' + label);
}
if (/families\.forEach\(function \(f\) \{ if \(f\.kind === 'video'\) init\[/.test(text)) {
  throw new Error('媒体分组仍默认展开视频厂商');
}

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

// 媒体模型（SD-Turbo / local-media-image）不在文本模型快照里，不能显示上下文滑块；
// 文本模型仍要正常渲染，不能把整个上下文卡一起误伤。
const mediaSelection = { next: { provider: 'local-llm', model: 'local-media-image' } };
const mediaSlider = test.LocalContextSlider({
  useProjection: function () { return mediaSelection; },
  snap: { models: [], config: { runtime: { modelContexts: {} } }, server: {} },
});
if (mediaSlider !== null) throw new Error('媒体模型不应显示上下文滑块');
const textSelection = { next: { provider: 'local-llm', model: 'local-qwen3.5-2b-q4_k_m' } };
const textSlider = test.LocalContextSlider({
  useProjection: function () { return textSelection; },
  snap: { models: [{ modelId: 'local-qwen3.5-2b-q4_k_m', contextLength: 65536 }], config: { runtime: { modelContexts: {} } }, server: {} },
});
if (!textSlider || !textSlider.type) throw new Error('文本模型上下文滑块被误隐藏');

// 过程折叠 / 编写信息卡：云端模型不显示，脚本本身要包含折叠 CSS 和网关状态地址。
const cloudProcess = test.ProcessFoldDock({ useProjection: function () { return { next: { provider: 'cloud' } }; } });
if (cloudProcess !== null) throw new Error('云端模型不应显示过程折叠按钮');
const cloudWrite = test.WriteInfoOverlay({ useProjection: function () { return { next: { provider: 'cloud' } }; } });
if (cloudWrite !== null) throw new Error('云端模型不应显示编写信息卡');
if (!text.includes('dsl-process-folded') || !text.includes('/api/local-llm/write-status')) {
  throw new Error('缺少过程折叠 CSS 或编写信息状态接口');
}

// D5：三种水位下「上下文预算」卡都要能渲染；95% 必须出现换会话提示。
const { budgetView } = await import('../src/budget.mjs');
function texts(el, out) {
  out = out || [];
  if (!el) return out;
  if (typeof el === 'string' || typeof el === 'number') { out.push(String(el)); return out; }
  if (Array.isArray(el)) { el.forEach(function (x) { texts(x, out); }); return out; }
  if (el.props && el.props.title) out.push(String(el.props.title));
  if (el.children) el.children.forEach(function (x) { texts(x, out); });
  return out;
}
const serverSnap = Object.assign({}, normalized, {
  gateway: { running: false, baseURL: '', requests: 0, metrics: {}, queue: {}, maxConcurrent: 1 },
  runtime: { server: { status: 'running', modelName: 'Qwen3.5 2B', ctx: 65536, port: 18083 } },
  tokens: { mode: 'estimate' },
  models: [],
});
const levels = [[19660, 4096], [45875, 4096], [62259, 4096]];
for (let i = 0; i < levels.length; i += 1) {
  const b = budgetView({ usedTokens: levels[i][0], outputTokens: levels[i][1], contextLimit: 65536 });
  const page = test.ServerPage({ snap: Object.assign({}, serverSnap, { budget: b }), go: function () {}, run: function () { return Promise.resolve({}); } });
  if (!page || !page.type) throw new Error('ServerPage 渲染返回空（水位 ' + b.usedPct + '%）');
  const all = texts(page, []);
  if (!all.some(function (t) { return t.indexOf('对话还能记多少') >= 0; })) throw new Error('缺少「对话还能记多少」卡（水位 ' + b.usedPct + '%）');
  if (i === levels.length - 1 && !all.some(function (t) { return t.indexOf('建议新开会话') >= 0; })) {
    throw new Error('95% 水位没有显示换会话提示');
  }
}
console.log(JSON.stringify({ version: normalized.version, apiService: normalized.apiService.running, mediaFamilies: normalized.media.families.length, rootType: String(tree.type), rootChildren: tree.children.length, budgetLevels: levels.length }));
console.log('CLIENT COMPAT PASS');
process.exit(0);
