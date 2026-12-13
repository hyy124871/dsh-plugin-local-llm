// 客户端兼容性测试：旧版服务端快照缺 apiService/media 时，根页面不应抛错。
import fs from 'node:fs';
import { recipeList } from '../src/media-recipes.mjs';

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

// 2.0：驱动下载统一收进「驱动设置」，不再散落在速度与内存页；媒体分组默认全部收起。
if (text.includes('ComfyUI')) throw new Error('界面仍残留 ComfyUI 入口');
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
const landingTexts = texts(tree, []);
for (const label of ['媒体创作', '生图 / 视频模型', '驱动设置']) {
  if (!landingTexts.some(function (x) { return String(x).includes(label) })) throw new Error('根页面缺少媒体入口：' + label);
}
const driverSnap = Object.assign({}, normalized, {
  drivers: {
    root: 'C:\\Users\\test\\.dsh\\local-llm\\runtime',
    installed: 3,
    total: 6,
    list: [
      { id: 'stratum', name: 'Strata / Stratum', group: '文本推理', desc: '分层 GGUF', installed: true, bundled: true, version: '1.0.0-dev', path: 'assets/runtime/stratum/win-x64/stratum-server.exe', source: 'bundled', downloadable: false, note: '已找到。', job: null },
      { id: 'magnitude', name: 'Magnitude', group: '文本推理', desc: '大 MoE 调优', installed: false, bundled: false, version: '', path: 'runtime/magnitude', source: '', downloadable: true, note: '未安装。', job: null },
      { id: 'llamacpp', name: 'llama.cpp', group: '文本推理', desc: '常规文本引擎', installed: true, bundled: true, version: 'b12606', path: 'assets/runtime/win-vulkan/llama-server.exe', source: 'bundled', downloadable: true, note: '已就绪。', job: null },
      { id: 'media', name: 'sd.cpp 媒体引擎', group: '媒体', desc: '生图 / 生视频', installed: true, bundled: true, version: 'master-1232-f02e588', path: 'assets/runtime/media/sd/sd-cli.exe', source: 'bundled', downloadable: true, note: '已就绪。', job: { status: 'done', percent: 100 } },
      { id: 'tela', name: 'Tela 视频引擎', group: '媒体', desc: 'MiniMax-H3', installed: false, bundled: false, version: '', path: 'runtime/tela', source: '', downloadable: true, note: '未安装。', job: null },
    ],
  },
});
const driverPage = test.DriverPage({ snap: driverSnap, go: function () {}, run: function () { return Promise.resolve({}); } });
if (!driverPage || !driverPage.type) throw new Error('驱动设置页渲染返回空');
const driverTexts = texts(driverPage, []);
for (const label of ['驱动设置', 'Strata / Stratum', 'Magnitude', 'llama.cpp', 'sd.cpp 媒体引擎', 'Tela 视频引擎']) {
  if (!driverTexts.some(function (x) { return String(x).includes(label) })) throw new Error('驱动设置页缺少驱动：' + label);
}
const mediaModelsPage = test.MediaModelsPage({ snap: normalized, go: function () {}, run: function () { return Promise.resolve({}); } });
if (!mediaModelsPage || !mediaModelsPage.type) throw new Error('生图 / 视频模型页渲染返回空');
if (mediaModelsPage.children.length < 2 || !mediaModelsPage.children[1].type) throw new Error('生图 / 视频模型页缺少模型列表卡');
const mediaModelsPanel = test.MediaModelsPanel({ snap: normalized, go: function () {}, run: function () { return Promise.resolve({}); } });
if (!mediaModelsPanel || !mediaModelsPanel.type) throw new Error('模型列表卡渲染返回空');
if (!texts(mediaModelsPanel, []).some(function (x) { return String(x).includes('本地生图 / 视频模型') })) throw new Error('模型列表卡缺少标题');
const vendorSnap = Object.assign({}, normalized, {
  media: {
    families: [
      { id: 'hunyuanvideo-1.5-720p-t2v', vendor: 'Tencent', kind: 'video', name: 'HunyuanVideo 1.5', params: '8.3B', mode: 'T2V', totalGB: 27, minVramGB: 14, components: [], tags: [] },
      { id: 'ming-image-0.2-design-int8', vendor: 'Ming', kind: 'image', name: 'Ming-Image 0.2', params: '6B', mode: 'T2I', totalGB: 25, minVramGB: 16, components: [], tags: [] },
    ],
    jobs: [], modelsDir: 'D:\\llama-models', engine: {},
  },
});
const vendorPanel = test.MediaModelsPanel({ snap: vendorSnap, go: function () {}, run: function () { return Promise.resolve({}); } });
const vendorTexts = texts(vendorPanel, []);
for (const label of ['腾讯混元 · Hunyuan · 视频模型', 'Ming · 蚂蚁 inclusionAI · 生图模型']) {
  if (!vendorTexts.some(function (x) { return String(x).includes(label) })) throw new Error('模型列表厂商标签错误：' + label);
}
// 厂商图标：目录/媒体页用到的厂商必须命中内嵌 PNG，不能退回首字母占位。
for (const name of ['OpenAI', 'Google', 'SenseNova', 'Ming', 'Meituan', 'Microsoft', 'Stability', 'Tencent']) {
  const info = test.vendorInfo(name);
  if (!info.logo || !/^data:image\/png;base64,/.test(String(test.VENDOR_LOGOS[info.logo] || ''))) {
    throw new Error('厂商图标缺失：' + name + ' -> ' + info.logo);
  }
}
function imgSrcs(el, out) {
  out = out || [];
  if (!el) return out;
  if (Array.isArray(el)) { el.forEach(function (x) { imgSrcs(x, out); }); return out; }
  if (el.type === 'img' && el.props && el.props.src) out.push(String(el.props.src));
  if (el.children) el.children.forEach(function (x) { imgSrcs(x, out); });
  return out;
}
if (imgSrcs(vendorPanel, []).length < 2) throw new Error('媒体模型列表未渲染厂商图标');

// W2-D4：性能页必须渲染 ngram 档位、阈值和“仅长重复文本有效”提示。
if (!test.PerformancePage) throw new Error('PerformancePage 未导出');
const perfSnap = Object.assign({}, normalized, {
  runtime: { server: { status: 'running', specType: 'ngram-mod', fit: { mode: 'on' }, fitSource: 'auto', parallel: 2, totalSlots: 2, parallelSource: 'auto', ctxCheckpoints: 8, ctxCheckpointSource: 'auto', args: ['llama-server', '--spec-type', 'ngram-mod', '--parallel', '2', '--api-key', 'sk-secret'] } },
  gateway: {
    lastRequest: {
      specAdvice: { suggest: true, reason: '模型约 0.8B，且检测到 133 字重复前缀，可试用 ngram-mod。' },
      spec: { draftTokens: 64, acceptedTokens: 64, acceptRatePct: 100, at: new Date().toISOString() },
    },
    metrics: { spec: { draftTokens: 64, acceptedTokens: 64, acceptRatePct: 100, samples: 1 } },
  },
  config: Object.assign({}, normalized.config, { runtime: { ctx: 1048576, specType: 'ngram-mod', ngramMin: 48, ngramMax: 64, ngramMatch: 24 } }),
});
const perfPage = test.PerformancePage({ snap: perfSnap, go: function () {}, run: function () { return Promise.resolve({}); } });
if (!perfPage || !perfPage.type) throw new Error('性能页渲染返回空');
const perfTexts = texts(perfPage, []);
for (const label of ['推理参数 · 三组', '投机解码', '保存投机参数', '保存上下文参数', '保存并发参数', '重启模型生效', '本次启动参数（server.json 回显）', '--spec-type', 'Stratum（分层 GGUF）']) {
  if (!perfTexts.some(function (x) { return String(x).includes(label) })) throw new Error('性能页缺少推理参数文案：' + label);
}
if (!perfTexts.some(function (x) { return String(x).includes('llama-server --spec-type ngram-mod') })) throw new Error('性能页未回显 server.json 启动参数');
if (perfTexts.some(function (x) { return String(x).includes('sk-secret') })) throw new Error('性能页回显了 api-key 明文');
if (!perfTexts.some(function (x) { return String(x).includes('--api-key ***') })) throw new Error('性能页未遮蔽 api-key');

// A10/C10：隐私页与显示与无障碍页必须能渲染，不依赖真实快照字段。
const privacyPage = test.PrivacyPage({ snap: normalized, go: function () {}, run: function () { return Promise.resolve({}); } });
if (!privacyPage || !privacyPage.type) throw new Error('隐私页渲染返回空');
const privacyTexts = texts(privacyPage, []);
for (const label of ['隐私与数据', '数据占用', '只读模式', '完全离线', '加密备份', '隐私说明']) {
  if (!privacyTexts.some(function (x) { return String(x).includes(label) })) throw new Error('隐私页缺少文案：' + label);
}
const displayPage = test.DisplayPage({ snap: normalized, go: function () {}, run: function () { return Promise.resolve({}); } });
if (!displayPage || !displayPage.type) throw new Error('显示与无障碍页渲染返回空');
const displayTexts = texts(displayPage, []);
for (const label of ['大字号模式', '高对比模式', '减少动画', 'RTL 预留']) {
  if (!displayTexts.some(function (x) { return String(x).includes(label) })) throw new Error('显示页缺少文案：' + label);
}
if (test.fmtRelativeTime(new Date(Date.now() - 3 * 60000).toISOString()) !== '3 分钟前') throw new Error('相对时间格式不对');
if (!test.friendlyError('Error: connect ECONNREFUSED 127.0.0.1:11434').includes('本地服务')) throw new Error('ECONNREFUSED 未转成可读文案');
if (test.friendlyError('随便一个错误') !== '随便一个错误') throw new Error('普通错误不应被改写');

// 媒体页：云端 API 卡、40 个玩法、图片/视频切换都必须能正常渲染。
const apiConfig = {
  enabled: true, baseURL: 'https://example.com/v1', imageModel: 'mock-image', videoModel: 'mock-video',
  imageSize: '1024x1024', videoSize: '1280x720', videoSeconds: 5, keySource: 'config', apiKeyMasked: 'sk-••••-123',
};
const mediaSnap = Object.assign({}, normalized, {
  config: Object.assign({}, normalized.config, { media: { api: apiConfig } }),
  media: {
    families: [], jobs: [], modelsDir: 'D:\\llama-models',
    engine: {
      models: {}, runtime: { version: 'test', installed: true }, outputs: [],
      api: Object.assign({}, apiConfig, { configured: true }),
      recipes: recipeList(),
    },
    api: apiConfig,
  },
});
const mediaPage = test.MediaPage({ snap: mediaSnap, go: function () {}, run: function () { return Promise.resolve({}); } });
if (!mediaPage || !mediaPage.type) throw new Error('媒体页渲染返回空');
const mediaTexts = texts(mediaPage, []);
if (!mediaTexts.some(function (t) { return t.indexOf('生成图片 / 视频') >= 0; })) throw new Error('媒体页缺生成卡');
if (!mediaTexts.some(function (t) { return t.indexOf('Tela 视频') >= 0; })) throw new Error('媒体页缺 Tela 后端按钮');
const telaCard = test.MediaTelaCard({ snap: mediaSnap, run: function () { return Promise.resolve({}); } });
const telaTexts = texts(telaCard, []);
if (!telaTexts.some(function (t) { return t.indexOf('sm_80+') >= 0; })) throw new Error('Tela 卡缺硬件闸门说明');
const apiCard = test.MediaApiCard({ snap: mediaSnap, run: function () { return Promise.resolve({}); } });
const apiTexts = texts(apiCard, []);
if (!apiTexts.some(function (t) { return t.indexOf('云端媒体 API（可选）') >= 0; })) throw new Error('媒体页缺云端 API 卡');
const recipesCard = test.MediaRecipesCard({ recipes: recipeList(), onApply: function () {} });
const recipeTexts = texts(recipesCard, []);
if (!recipeTexts.some(function (t) { return t.indexOf('玩法 · 40 个内置模板') >= 0; })) throw new Error('媒体页缺玩法卡');

// 下载页：暂停/继续、模型库维护、体检按钮都要能渲染，不能在旧快照上抛错。
const downloadSnap = Object.assign({}, normalized, {
  catalog: { updatedAt: '', discoveredCount: 0 },
  families: [],
  models: [],
  jobs: [
    { id: 'j1', key: 'a/b', familyId: 'a', quantId: 'b', name: '测试', label: 'Q4', status: 'paused', percent: 12, doneBytes: 1, totalBytes: 2, bytesPerSec: 0, etaText: '—' },
    { id: 'j2', key: 'c/d', familyId: 'c', quantId: 'd', name: '测试2', label: 'Q8', status: 'running', percent: 50, doneBytes: 1, totalBytes: 2, bytesPerSec: 1048576, etaText: '2 秒' },
  ],
});
const downloadPage = test.DownloadPage({ snap: downloadSnap, go: function () {}, run: function () { return Promise.resolve({}); }, toast: function () {} });
if (!downloadPage || !downloadPage.type) throw new Error('下载页渲染返回空');
for (const label of ['OpenAI · GPT-OSS', 'Google · Gemma', '只看本机能跑', '按体积从小到大', '工具调用', '个本机可跑']) {
  if (!text.includes(label)) throw new Error('下载页缺少厂商/筛选/能力文案：' + label);
}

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
// C9-009：按钮 hover/focus/disabled/loading 四态必须统一在全局样式里。
if (!text.includes('data-dsl-busy') || !text.includes('focus-visible') || !text.includes('button:disabled')) {
  throw new Error('缺少按钮忙碌/焦点/禁用态样式');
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
