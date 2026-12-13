// 路径边界检查：Windows 下 C:\data\foo 与 C:\data\foo2 的字符串前缀相同，
// 不能直接用 startsWith 判断“在目录内”。统一用 path.relative 判断。
import path from 'node:path';

export function isPathInside(root, target) {
  const r = path.resolve(String(root || ''));
  const t = path.resolve(String(target || ''));
  if (!r || !t) return false;
  if (t === r) return true;
  const rel = path.relative(r, t);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** 只接受目录内的单层文件名；返回绝对路径，非法返回 ''。 */
export function safeChildPath(root, name) {
  const raw = String(name || '');
  const base = path.basename(raw);
  if (!base || base !== raw) return '';
  const target = path.join(path.resolve(String(root || '')), base);
  return isPathInside(root, target) ? target : '';
}
