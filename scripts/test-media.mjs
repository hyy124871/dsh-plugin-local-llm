// 媒体回归：MiniMax H3 帧数吸附与 ffmpeg 路径解析。
import path from 'node:path';
import { fitH3Frames, ffmpegPath } from '../src/media-engine.mjs';

let checks = 0;
function eq(a, b, label) {
  checks += 1;
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('FAIL: ' + label + ' got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b));
}
function ok(cond, label) {
  checks += 1;
  if (!cond) throw new Error('FAIL: ' + label);
}

eq(fitH3Frames(24), 22, '24 帧吸附到 22');
eq(fitH3Frames(40), 39, '40 帧吸附到 39');
eq(fitH3Frames(90), 90, '90 帧不变');
eq(fitH3Frames(5), 5, '5 帧不变');
eq(fitH3Frames(0), 22, '空值回退 22');
ok((fitH3Frames(24) - 5) % 17 === 0, '结果满足 (N-5)%17==0');

// 不写死开发者路径：有 ffmpeg 时返回存在的绝对路径或 PATH 命令名。
const ff = ffmpegPath({ media: { ffmpegPath: process.execPath } });
ok(ff === process.execPath, '配置优先于自动探测');
const auto = ffmpegPath({});
ok(typeof auto === 'string', '自动探测返回字符串');
if (auto) {
  const isAbs = path.isAbsolute(auto);
  ok(isAbs || auto === 'ffmpeg' || auto === 'ffmpeg.exe', '自动探测结果不是写死路径');
}

console.log(JSON.stringify({ checks }));
console.log('MEDIA TEST PASS');
