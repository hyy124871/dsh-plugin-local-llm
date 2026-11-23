// 媒体目录布局冒烟：用稀疏文件模拟已下载权重，验证插件自己的目录结构。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-media-layout-'));
process.env.LOCAL_LLM_HOME = temp;
const settings = await import('../src/settings.mjs');
const catalog = await import('../src/media-catalog.mjs');
const media = await import('../src/media.mjs');

settings.patchConfig({ media: { modelsDir: path.join(temp, 'media-models') } });
const cfg = settings.loadConfig();
const root = media.mediaPaths(cfg).modelsDir;
const family = catalog.MEDIA_FAMILIES[0];
const dir = path.join(root, family.id);
fs.mkdirSync(dir, { recursive: true });
for (const comp of family.components) {
  const file = path.join(dir, path.basename(comp.path));
  fs.writeFileSync(file, '');
  fs.truncateSync(file, Math.round(Number(comp.gb || 0) * 1073741824 * 0.95));
}
const found = media.scanMedia(cfg).find((f) => f.id === family.id);
console.log(JSON.stringify({ root, dir: found.dir, installed: found.installed, files: found.filesPresent + '/' + found.filesTotal }));
if (!found.installed || found.dir !== dir) throw new Error('布局不符合预期');
fs.rmSync(temp, { recursive: true, force: true });
console.log('MEDIA LAYOUT PASS');
