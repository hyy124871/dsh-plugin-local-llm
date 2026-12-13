// 轻量 JSON Schema 校验与参数自愈。故意不引入 ajv：离线插件只支持常用子集，
// 覆盖 type/properties/required/items/enum/minimum/maximum/minLength/maxLength/pattern。
// 校验失败返回可读路径，供工具调用把错误回灌给模型重试。

export function validateSchema(value, schema, path = '$') {
  const errors = [];
  if (!schema || typeof schema !== 'object') return { ok: true, errors };
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'number' ? (Number.isInteger(value) ? 'integer' : 'number') : typeof value;
    if (!types.includes(actual) && !(actual === 'integer' && types.includes('number'))) {
      errors.push(`${path}: 期望 ${types.join('|')}，实际 ${actual}`);
      return { ok: false, errors };
    }
  }
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: 值不在枚举 [${schema.enum.join(', ')}]`);
  if (typeof value === 'string') {
    if (Number.isFinite(schema.minLength) && value.length < schema.minLength) errors.push(`${path}: 长度 < ${schema.minLength}`);
    if (Number.isFinite(schema.maxLength) && value.length > schema.maxLength) errors.push(`${path}: 长度 > ${schema.maxLength}`);
    if (schema.pattern) { try { if (!new RegExp(schema.pattern).test(value)) errors.push(`${path}: 不匹配 ${schema.pattern}`); } catch { /* ignore bad pattern */ } }
  }
  if (typeof value === 'number') {
    if (Number.isFinite(schema.minimum) && value < schema.minimum) errors.push(`${path}: < ${schema.minimum}`);
    if (Number.isFinite(schema.maximum) && value > schema.maximum) errors.push(`${path}: > ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (Number.isFinite(schema.minItems) && value.length < schema.minItems) errors.push(`${path}: 少于 ${schema.minItems} 项`);
    if (Number.isFinite(schema.maxItems) && value.length > schema.maxItems) errors.push(`${path}: 多于 ${schema.maxItems} 项`);
    if (schema.items) value.forEach((item, i) => { const r = validateSchema(item, schema.items, `${path}[${i}]`); errors.push(...r.errors); });
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) if (!(key in value)) errors.push(`${path}.${key}: 缺少必填字段`);
    }
    if (schema.properties && typeof schema.properties === 'object') {
      for (const [key, sub] of Object.entries(schema.properties)) {
        if (key in value) { const r = validateSchema(value[key], sub, `${path}.${key}`); errors.push(...r.errors); }
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

/** 常见参数错误自愈：类型转换、缺省值、枚举近似匹配。返回 {value, fixed[]}。 */
export function coerceSchema(value, schema, path = '$') {
  const fixed = [];
  if (!schema || typeof schema !== 'object') return { value, fixed };
  let v = value;
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === 'number' || type === 'integer') {
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) {
      v = type === 'integer' ? Math.round(Number(v)) : Number(v); fixed.push(`${path}: 字符串转${type}`);
    }
  }
  if (type === 'boolean' && typeof v === 'string') {
    if (/^(true|1|yes)$/i.test(v)) { v = true; fixed.push(`${path}: 转 boolean`); }
    if (/^(false|0|no)$/i.test(v)) { v = false; fixed.push(`${path}: 转 boolean`); }
  }
  if (schema.enum && !schema.enum.includes(v)) {
    const hit = schema.enum.find((x) => String(x).toLowerCase() === String(v).toLowerCase());
    if (hit !== undefined) { v = hit; fixed.push(`${path}: 枚举近似匹配 ${hit}`); }
  }
  if (Array.isArray(v)) {
    if (schema.items) v = v.map((item, i) => { const r = coerceSchema(item, schema.items, `${path}[${i}]`); fixed.push(...r.fixed); return r.value; });
  }
  if (v && typeof v === 'object' && !Array.isArray(v) && schema.properties) {
    const out = { ...v };
    for (const [key, sub] of Object.entries(schema.properties)) {
      if (key in out) { const r = coerceSchema(out[key], sub, `${path}.${key}`); out[key] = r.value; fixed.push(...r.fixed); }
      else if (sub && 'default' in sub) { out[key] = sub.default; fixed.push(`${path}.${key}: 填默认值`); }
    }
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        const sub = schema.properties?.[key];
        if (!(key in out) && sub && 'default' in sub) { out[key] = sub.default; fixed.push(`${path}.${key}: 填默认值`); }
      }
    }
    v = out;
  }
  return { value: v, fixed };
}

/** 从 JSON 文本中提取第一个完整对象/数组，兼容模型包了 markdown 代码块的情况。 */
export function extractJson(text) {
  const s = String(text || '').trim();
  try { return JSON.parse(s); } catch { /* continue */ }
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) { try { return JSON.parse(fenced[1].trim()); } catch { /* continue */ } }
  const start = s.search(/[\[{]/);
  if (start < 0) return null;
  const open = s[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0; let inStr = false; let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === open) depth++;
    if (ch === close) { depth--; if (depth === 0) { try { return JSON.parse(s.slice(start, i + 1)); } catch { return null; } } }
  }
  return null;
}
