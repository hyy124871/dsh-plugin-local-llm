// 玩法模板回归：数量、分类、空位、渲染和占位符自检。
import { MEDIA_RECIPES, RECIPE_CATEGORIES, recipeById, recipeList, renderRecipe, validateRecipes } from '../src/media-recipes.mjs';

let checks = 0;
function ok(cond, label) {
  checks += 1;
  if (!cond) throw new Error('FAIL: ' + label);
}

ok(Array.isArray(MEDIA_RECIPES) && MEDIA_RECIPES.length === 40, '内置玩法共 40 个');
ok(MEDIA_RECIPES.filter((r) => r.kind === 'image').length === 21, '图片玩法 21 个');
ok(MEDIA_RECIPES.filter((r) => r.kind === 'video').length === 19, '视频玩法 19 个');
ok(RECIPE_CATEGORIES.length === 8, '玩法分类 8 个');

const problems = validateRecipes();
ok(problems.length === 0, 'validateRecipes 无问题：' + problems.join('；'));

const ids = new Set();
for (const r of MEDIA_RECIPES) {
  ok(!ids.has(r.id), 'id 唯一：' + r.id);
  ids.add(r.id);
  ok(Array.isArray(r.slots) && r.slots.length >= 2, r.id + ' 至少两个空');
  ok(Boolean(r.title && r.description && r.prompt), r.id + ' 标题/描述/提示词完整');
  if (r.kind === 'video') ok(Number(r.seconds) > 0, r.id + ' 视频有秒数');
  if (r.kind === 'image') ok(/^\d+x\d+$/.test(String(r.size || '')), r.id + ' 图片有尺寸');
}

const listed = recipeList();
ok(listed.length === 40 && listed.every((r) => r.categoryName), 'recipeList 带分类名');

const one = recipeById('night-lighthouse-poster') || MEDIA_RECIPES[0];
const slots = {};
for (const s of one.slots) slots[s.key] = '测试值';
const rendered = renderRecipe(one, slots);
ok(rendered.prompt.includes('测试值'), 'renderRecipe 替换自定义空位');
ok(!/{{[^}]+}}/.test(rendered.prompt), 'renderRecipe 不留占位符');
ok(Object.keys(rendered.values).length === one.slots.length, 'renderRecipe 返回全部空位值');

const defaults = renderRecipe(one, {});
ok(defaults.prompt.length > 0 && !/{{[^}]+}}/.test(defaults.prompt), '空位用默认值也能渲染');

let threw = false;
try { renderRecipe(recipeById('missing-recipe'), {}); } catch { threw = true; }
ok(threw, '不存在的玩法会报错');

console.log(JSON.stringify({ checks, recipes: MEDIA_RECIPES.length, categories: RECIPE_CATEGORIES.length }));
console.log('MEDIA RECIPES TEST PASS');
