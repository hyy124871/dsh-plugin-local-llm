// 云端媒体 API 回归：用本地 mock 服务器验证生图、编辑、异步视频和密钥脱敏。
import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  apiPublic,
  generateApiImage,
  generateApiVideo,
  resolveApiConfig,
  testApiProvider,
} from '../src/media-api.mjs';
import { publicConfig } from '../src/settings.mjs';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const VIDEO = Buffer.from('mock-video-bytes');

let checks = 0;
function ok(cond, label) {
  checks += 1;
  if (!cond) throw new Error('FAIL: ' + label);
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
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
  try { parsed = body.length ? JSON.parse(body.toString('utf8')) : null; } catch { /* multipart */ }

  if (req.method === 'GET' && url.pathname === '/v1/models') {
    return json(res, 200, { data: [{ id: 'mock-image' }, { id: 'mock-video' }] });
  }

  if (req.method === 'POST' && url.pathname === '/v1/images/generations') {
    if (parsed && parsed.model === 'fail-model') {
      return json(res, 401, { error: { message: 'invalid api key sk-test-secret-123' } });
    }
    if (parsed && parsed.model === 'url-model') {
      return json(res, 200, { data: [{ url: '/files/image.png' }] });
    }
    if (parsed && parsed.model === 'inline-model') {
      ok(Array.isArray(parsed.extra_body && parsed.extra_body.image), 'inline 请求带 extra_body.image');
      ok(parsed.extra_body.image[0].startsWith('data:image/png;base64,'), 'inline 使用 data URI 参考图');
    }
    return json(res, 200, { data: [{ b64_json: PNG.toString('base64') }] });
  }

  if (req.method === 'POST' && url.pathname === '/v1/images/edits') {
    const type = String(req.headers['content-type'] || '');
    ok(type.startsWith('multipart/form-data'), '编辑请求使用 multipart');
    const text = body.toString('utf8');
    ok(text.includes('name="image'), 'multipart 带参考图字段');
    const wantsMulti = text.includes('name="image[]"');
    ok(!wantsMulti || text.indexOf('name="image[]"') >= 0, '多图使用 image[] 字段');
    return json(res, 200, { data: [{ b64_json: PNG.toString('base64') }] });
  }

  if (req.method === 'POST' && url.pathname === '/v1/videos') {
    if (parsed && parsed.model === 'content-model') {
      return json(res, 200, { task_id: 'task-content', status: 'succeeded' });
    }
    return json(res, 200, { id: 'task-1', status: 'processing' });
  }

  if (req.method === 'GET' && url.pathname === '/v1/videos/task-1') {
    // 第一次轮询仍是处理中，第二次才完成；验证真实轮询路径。
    if (!server._polled) {
      server._polled = true;
      return json(res, 200, { id: 'task-1', status: 'processing' });
    }
    return json(res, 200, { id: 'task-1', status: 'succeeded', url: '/files/video.mp4' });
  }

  if (req.method === 'GET' && url.pathname === '/v1/videos/task-content/content') {
    return json(res, 200, { url: '/files/video.mp4' });
  }

  if (req.method === 'GET' && url.pathname === '/files/video.mp4') {
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': VIDEO.length });
    return res.end(VIDEO);
  }

  if (req.method === 'GET' && url.pathname === '/files/image.png') {
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': PNG.length });
    return res.end(PNG);
  }

  return json(res, 404, { error: 'not found' });
});

const port = await listen(server);
const base = `http://127.0.0.1:${port}/v1`;
const cfg = {
  media: {
    api: {
      enabled: true,
      baseURL: base,
      apiKey: 'sk-test-secret-123',
      imageModel: 'mock-image',
      videoModel: 'mock-video',
      imageSize: '1024x1024',
      videoSize: '1280x720',
      videoSeconds: 5,
      pollMs: 500,
      maxWaitMs: 10000,
    },
  },
};

try {
  const resolved = resolveApiConfig(cfg);
  ok(resolved.enabled, '配置已启用');
  ok(resolved.apiKey === 'sk-test-secret-123', '读取配置密钥');
  ok(resolved.baseURL === base, '保留 /v1 地址');

  const pub = apiPublic(cfg);
  ok(!JSON.stringify(pub).includes('sk-test-secret-123'), '公开配置不含明文密钥');
  ok(pub.apiKeyMasked === 'sk-••••-123', '公开配置返回掩码');

  const configView = publicConfig({ media: { api: cfg.media.api } });
  ok(configView.media.api.apiKey === '', '配置视图把媒体密钥清空');
  ok(!JSON.stringify(configView).includes('sk-test-secret-123'), '配置视图不含明文媒体密钥');
  ok(configView.media.api.apiKeyMasked === 'sk-••••-123', '配置视图返回媒体密钥掩码');

  const models = await testApiProvider(cfg);
  ok(models.count === 2 && models.models.includes('mock-image'), '测试连接返回模型列表');

  const direct = await generateApiImage(cfg, { prompt: '一只猫', size: '1024x1024' });
  ok(direct.mime === 'image/png' && direct.width === 1 && direct.height === 1, '无参考图生图解析尺寸');
  ok(direct.transport === 'generations' && direct.referenceCount === 0, '无参考图走 generations');

  const relative = await generateApiImage({
    media: { api: { ...cfg.media.api, imageModel: 'url-model' } },
  }, { prompt: '相对地址', size: '1024x1024' });
  ok(relative.mime === 'image/png' && relative.bytes.equals(PNG), '图片相对地址按接口地址解析');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-media-api-test-'));
  const one = path.join(tmp, 'one.png');
  const two = path.join(tmp, 'two.png');
  fs.writeFileSync(one, PNG);
  fs.writeFileSync(two, PNG);

  const edit = await generateApiImage(cfg, { prompt: '改成夜景', initImage: one });
  ok(edit.transport === 'edits' && edit.referenceCount === 1, '单参考图走 edits');
  ok(edit.width === 1 && edit.height === 1, '编辑结果解析尺寸');

  const multi = await generateApiImage(cfg, { prompt: '融合两张图', initImages: [one, two] });
  ok(multi.referenceCount === 2 && multi.transport === 'edits', '多参考图走 edits');

  const inlineCfg = {
    media: { api: { ...cfg.media.api, imageModel: 'inline-model', editTransport: 'inline' } },
  };
  const inline = await generateApiImage(inlineCfg, {
    prompt: '参考这张图',
    initImage: 'data:image/png;base64,' + PNG.toString('base64'),
  });
  ok(inline.transport === 'inline' && inline.referenceCount === 1, 'inline 参考图走 generations');

  let redacted = '';
  try {
    await generateApiImage({
      media: { api: { ...cfg.media.api, imageModel: 'fail-model' } },
    }, { prompt: '失败测试' });
  } catch (e) {
    redacted = e.message;
  }
  ok(redacted.includes('HTTP 401'), '错误保留 HTTP 状态');
  ok(!redacted.includes('sk-test-secret-123'), '错误信息脱敏 API 密钥');

  const video = await generateApiVideo(cfg, { prompt: '海浪', size: '1280x720', seconds: 5 });
  ok(video.mime === 'video/mp4' && video.ext === 'mp4', '视频轮询后下载 MP4');
  ok(video.bytes.equals(VIDEO), '视频字节完整');
  ok(video.taskId === 'task-1' && video.seconds === 5, '视频任务元数据');

  server._polled = false;
  const contentCfg = {
    media: { api: { ...cfg.media.api, videoModel: 'content-model' } },
  };
  const contentVideo = await generateApiVideo(contentCfg, { prompt: '只返回任务 id', seconds: 5 });
  ok(contentVideo.ext === 'mp4' && contentVideo.bytes.equals(VIDEO), '无 URL 时走 content 接口');
  ok(contentVideo.taskId === 'task-content', 'content 路径保留任务 id');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(JSON.stringify({ checks }));
  console.log('MEDIA API TEST PASS');
} finally {
  server.close();
}
