// 云端媒体引擎集成回归：generateMedia 不下载本地运行时，直接落盘并写 sidecar。
import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-media-engine-api-'));
process.env.LOCAL_LLM_HOME = temp;

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const VIDEO = Buffer.from('mock-engine-video');

let checks = 0;
function ok(cond, label) {
  checks += 1;
  if (!cond) throw new Error('FAIL: ' + label);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const body = await readBody(req);
  let parsed = null;
  try { parsed = body.length ? JSON.parse(body.toString('utf8')) : null; } catch { /* ignore */ }
  if (req.method === 'GET' && url.pathname === '/v1/models') return json(res, 200, { data: [{ id: 'mock' }] });
  if (req.method === 'POST' && url.pathname === '/v1/images/generations') {
    return json(res, 200, { data: [{ b64_json: PNG.toString('base64') }] });
  }
  if (req.method === 'POST' && url.pathname === '/v1/videos') {
    return json(res, 200, { task_id: 'engine-task', status: 'processing' });
  }
  if (req.method === 'GET' && url.pathname === '/v1/videos/engine-task') {
    if (!server._done) {
      server._done = true;
      return json(res, 200, { task_id: 'engine-task', status: 'processing' });
    }
    return json(res, 200, { task_id: 'engine-task', status: 'succeeded', url: '/files/video.mp4' });
  }
  if (req.method === 'GET' && url.pathname === '/files/video.mp4') {
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': VIDEO.length });
    return res.end(VIDEO);
  }
  return json(res, 404, { error: 'not found' });
});

const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const base = `http://127.0.0.1:${port}/v1`;
const cfg = {
  media: {
    api: {
      enabled: true, baseURL: base, apiKey: 'sk-engine-secret',
      imageModel: 'mock-image', videoModel: 'mock-video',
      imageSize: '1024x1024', videoSize: '1280x720', videoSeconds: 5,
      pollMs: 500, maxWaitMs: 10000,
    },
  },
  supply: { offlineOnly: false },
  lab: { mediaKeepText: true },
};

try {
  const engine = await import('../src/media-engine.mjs');
  const recipes = await import('../src/media-recipes.mjs');
  const imageRecipe = recipes.MEDIA_RECIPES.find((r) => r.kind === 'image');
  const videoRecipe = recipes.MEDIA_RECIPES.find((r) => r.kind === 'video');

  const image = await engine.generateMedia(cfg, { backend: 'api', recipeId: imageRecipe.id, prompt: 'ignored' });
  ok(image.ok && image.backend === 'api', '云端图片生成成功');
  ok(image.mode === 'image' && image.recipeId === imageRecipe.id, '图片玩法标记');
  const imageFile = path.join(temp, 'media', 'outputs', image.name);
  ok(fs.existsSync(imageFile), '图片已落盘');
  const imageMeta = JSON.parse(fs.readFileSync(imageFile + '.json', 'utf8'));
  ok(imageMeta.backend === 'api' && imageMeta.remote === true, '图片 sidecar 标记云端');
  ok(imageMeta.recipeId === imageRecipe.id && imageMeta.recipeTitle === imageRecipe.title, '图片 sidecar 玩法标记');

  const video = await engine.generateMedia(cfg, { backend: 'api', recipeId: videoRecipe.id, prompt: 'ignored' });
  ok(video.ok && video.mode === 'video' && video.backend === 'api', '云端视频生成成功');
  ok(video.width === 1280 && video.height === 720, '视频返回请求尺寸');
  const videoFile = path.join(temp, 'media', 'outputs', video.name);
  ok(fs.existsSync(videoFile), '视频已落盘');
  const videoMeta = JSON.parse(fs.readFileSync(videoFile + '.json', 'utf8'));
  ok(videoMeta.backend === 'api' && videoMeta.seconds > 0, '视频 sidecar 标记云端秒数');
  ok(videoMeta.recipeId === videoRecipe.id, '视频 sidecar 玩法标记');

  const gallery = engine.mediaGallery({ kind: 'video' });
  ok(gallery.length === 1 && gallery[0].backend === 'api', '画廊读取云端标记');
  ok(gallery[0].recipeTitle === videoRecipe.title, '画廊读取玩法名');

  const tested = await engine.mediaApiTest(cfg);
  ok(tested.count === 1, '媒体引擎测试连接');

  console.log(JSON.stringify({ checks, image: image.name, video: video.name }));
  console.log('MEDIA ENGINE API TEST PASS');
} finally {
  server.close();
  fs.rmSync(temp, { recursive: true, force: true });
}
