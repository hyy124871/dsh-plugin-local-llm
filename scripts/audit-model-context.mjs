// 本机模型上下文/工具模板审计：对比 GGUF 原生窗口、模板工具能力、
// 自动推荐窗口和用户为该模型选定的窗口，找出“声明值和实际值不一致”。
import { loadConfig, readCatalogCache } from '../src/settings.mjs';
import { allFamilies } from '../src/catalog.mjs';
import { scanModels } from '../src/download.mjs';
import { recommendedContext, selectedContext, serverStatus, templateSupportsTools } from '../src/runtime.mjs';

const cfg = loadConfig();
const models = scanModels(cfg, allFamilies(cfg.customModels, readCatalogCache().families));
const live = serverStatus();
const rows = [];
for (const m of models) {
  let recommended = 0;
  try { recommended = await recommendedContext(cfg, m); } catch { /* ignore */ }
  const selected = selectedContext(cfg, m);
  rows.push({
    modelId: m.modelId,
    name: `${m.familyName || ''} ${m.label || ''}`.trim(),
    nativeCtx: Number(m.contextLength) || 0,
    templateTools: templateSupportsTools(m.chatTemplate),
    supportsTools: Boolean(m.capabilities?.supportsTools),
    recommendedCtx: recommended,
    selectedCtx: selected,
    running: live.status === 'running' && (
      (live.modelId && m.modelId === live.modelId)
      || (live.modelPath && m.firstGguf && String(live.modelPath).toLowerCase() === String(m.firstGguf).toLowerCase())
    ),
    actualCtx: live.status === 'running' && (
      (live.modelId && m.modelId === live.modelId)
      || (live.modelPath && m.firstGguf && String(live.modelPath).toLowerCase() === String(m.firstGguf).toLowerCase())
    ) ? Number(live.ctx) || 0 : 0,
  });
}
for (const r of rows) {
  const flags = [];
  if (r.selectedCtx && r.recommendedCtx && r.selectedCtx !== r.recommendedCtx) flags.push('selected!=recommended');
  if (r.running && r.actualCtx && r.actualCtx !== r.nativeCtx) flags.push('actual!=native');
  if (r.running && r.actualCtx && r.selectedCtx && r.actualCtx !== r.selectedCtx) flags.push('actual!=selected');
  if (r.templateTools === false && r.supportsTools) flags.push('tools-overclaimed');
  if (r.templateTools === true && !r.supportsTools) flags.push('tools-underclaimed');
  console.log(JSON.stringify({ ...r, flags }));
}
