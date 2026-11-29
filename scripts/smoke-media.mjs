// 媒体目录冒烟：临时 HOME，验证 10 个媒体家族与扫描结果结构。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-media-smoke-'));
process.env.LOCAL_LLM_HOME = temp;

const settings = await import('../src/settings.mjs');
settings.patchConfig({ media: { modelsDir: path.join(temp, 'models') } });
const catalog = await import('../src/media-catalog.mjs');
const media = await import('../src/media.mjs');

console.log('families:', catalog.MEDIA_FAMILIES.length, 'sources:', catalog.MEDIA_SOURCES.length);
for (const f of catalog.MEDIA_FAMILIES) {
  if (!f.id || !f.components?.length) throw new Error('bad family ' + f.id);
  const files = f.components.length;
  const gb = f.components.reduce((n, c) => n + Number(c.gb || 0), 0);
  console.log(`- ${f.id}: ${f.kind} ${f.params} ${files} files ${gb.toFixed(2)}GB`);
}
const scanned = media.scanMedia(settings.loadConfig());
console.log('scanned:', scanned.length, 'installed:', scanned.filter((f) => f.installed).length);
console.log('modelsDir:', media.mediaPaths(settings.loadConfig()).modelsDir);
fs.rmSync(temp, { recursive: true, force: true });
console.log('MEDIA SMOKE PASS');
