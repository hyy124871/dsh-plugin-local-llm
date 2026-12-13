// A10-025 / B10-026：生成第三方许可清单。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { thirdPartyNoticesMarkdown } from '../src/privacy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(ROOT, 'docs', 'THIRD_PARTY_NOTICES.md');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, thirdPartyNoticesMarkdown() + '\n', 'utf8');
console.log('THIRD PARTY NOTICES WROTE docs/THIRD_PARTY_NOTICES.md');
