// 媒体目录回归：新增架构必须字段完整、来源真实、可运行性标注清楚。
import { MEDIA_FAMILIES, findMediaFamily, mediaDefaultFrames, mediaDefaultFps, mediaDefaultSteps, mediaInputMode } from '../src/media-catalog.mjs';

let checks = 0;
function ok(cond, label) {
  checks += 1;
  if (!cond) throw new Error('FAIL: ' + label);
}
function eq(a, b, label) {
  checks += 1;
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('FAIL: ' + label + ' got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b));
}

const ids = new Set();
for (const f of MEDIA_FAMILIES) {
  ok(!ids.has(f.id), 'id 唯一：' + f.id);
  ids.add(f.id);
  ok(typeof f.name === 'string' && f.name.length > 0, f.id + ' 有名称');
  ok(f.kind === 'image' || f.kind === 'video', f.id + ' kind 合法');
  ok(typeof f.repo === 'string' && f.repo.includes('/'), f.id + ' 有真实 repo');
  ok(typeof f.license === 'string' && f.license.length > 0, f.id + ' 有许可证');
  ok(Array.isArray(f.components) && f.components.length > 0, f.id + ' 有组件');
  ok(f.engine !== 'comfyui', f.id + ' 不允许依赖 ComfyUI');
  const sum = f.components.reduce((n, c) => n + (Number(c.gb) || 0), 0);
  ok(Math.abs(sum - Number(f.totalGB)) < 0.15 || f.id === 'wan2.2-i2v-14b-q4km', f.id + ' totalGB 与组件和一致');
  for (const c of f.components) {
    ok(c.repo.includes('/'), f.id + '/' + c.path + ' 有 repo');
    ok(typeof c.path === 'string' && c.path.length > 0, f.id + ' 组件有 path');
    ok(typeof c.target === 'string' && c.target.length > 0, f.id + ' 组件有 target');
  }
}

// 本次新增的可运行档：sd.cpp 2026-12 起支持。
const hunyuanT2V = findMediaFamily('hunyuanvideo-1.5-720p-t2v');
ok(Boolean(hunyuanT2V), 'HunyuanVideo 1.5 T2V 已收录');
ok(hunyuanT2V.components.some((c) => /byt5/i.test(c.path)), 'Hunyuan T2V 有 ByT5 字形编码器');
ok(hunyuanT2V.components.some((c) => /qwen_2\.5_vl/i.test(c.path)), 'Hunyuan T2V 有 Qwen2.5-VL');
ok(hunyuanT2V.runnable !== false, 'Hunyuan T2V 可运行');
eq(mediaInputMode(hunyuanT2V), 'none', 'Hunyuan T2V 纯文生视频');
eq(mediaDefaultFrames(hunyuanT2V), 121, 'Hunyuan 121 帧');
eq(mediaDefaultFps(hunyuanT2V), 24, 'Hunyuan 24fps');
eq(mediaDefaultSteps(hunyuanT2V), 30, 'Hunyuan 默认 30 步');

const hunyuanI2V = findMediaFamily('hunyuanvideo-1.5-720p-i2v');
ok(Boolean(hunyuanI2V), 'HunyuanVideo 1.5 I2V 已收录');
ok(hunyuanI2V.components.some((c) => /sigclip/i.test(c.path)), 'Hunyuan I2V 有 SigCLIP');
eq(mediaInputMode(hunyuanI2V), 'first', 'Hunyuan I2V 吃首帧');

const ming = findMediaFamily('ming-image-0.2-design-int8');
ok(Boolean(ming), 'Ming-Image 0.2 已收录');
ok(ming.components.some((c) => c.target === 'tokenizers'), 'Ming 有 tokenizer.json');
ok(ming.runnable !== false, 'Ming 标记可运行');
eq(mediaDefaultSteps(ming), 12, 'Ming 默认 12 步');

const sense = findMediaFamily('sensenova-u1.6-8b-int8');
ok(Boolean(sense), 'SenseNova U1 Lite 已收录');
ok(sense.components.some((c) => c.target === 'checkpoints'), 'SenseNova 走单文件 checkpoint');
eq(mediaDefaultSteps(sense), 50, 'SenseNova 默认 50 步');

// 明确不能冒充可运行的归档档。
for (const id of ['longcat-video-ti2v-fp8', 'longcat-video-avatar-1.6']) {
  const f = findMediaFamily(id);
  ok(Boolean(f), id + ' 已收录');
  eq(f.runnable, false, id + ' 只归档');
  ok((f.tags || []).includes('仅下载归档'), id + ' 有归档标签');
}

console.log(JSON.stringify({ checks, families: MEDIA_FAMILIES.length }));
console.log('MEDIA CATALOG PASS');
