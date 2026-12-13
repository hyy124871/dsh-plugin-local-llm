// dsh-plugin-local-llm —— DeepSeek Harness 插件（Cordis）。
//
// 宿主侧：1 个 local_llm 工具 + /api/local-llm/config 面板通道。
// 浏览器侧：lib/client.js 设置页「本地模型」分组页。
//
// 新增 0.2.0：本地网关（给 Harness llm-pi-ai 用）、自动写 provider/凭据、
// 本地 GGUF 导入、在线目录更新、运行时高级参数。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { DATA_DIR, ensureDir, loadConfig } from './settings.mjs';
import { snapshot, mediaSnapshot, action, boot, VERSION, setContext, setHostContext, startModelWatcher } from './service.mjs';
import { stopGateway } from './gateway.mjs';
import { stopApiService } from './api-service.mjs';
import { discoverCatalog } from './catalog-update.mjs';
import { audioOutputPath } from './audio.mjs';
import { mediaOutputPath, mediaOutputMime, generateMedia } from './media-engine.mjs';
import { isPathInside } from './paths.mjs';

export const name = 'dsh-plugin-local-llm';
export const inject = ['tools'];

const require = createRequire(import.meta.url);
let DEFINE_TOOL_SOURCE = 'identity';

function paramsToSchema(parameters) {
  if (!parameters || typeof parameters !== 'object') return { type: 'object', properties: {}, additionalProperties: false };
  if (parameters.type === 'object' && parameters.properties) return parameters;
  const properties = {};
  const required = [];
  for (const [k, v] of Object.entries(parameters)) {
    if (!v || typeof v !== 'object') continue;
    const p = { ...v };
    if (p.required === true) required.push(k);
    delete p.required;
    if (p.type === 'json') delete p.type;
    properties[k] = p;
  }
  const schema = { type: 'object', properties, additionalProperties: false };
  if (required.length) schema.required = required;
  return schema;
}

function normalizeValueSchema(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'required' && typeof v === 'boolean') continue;
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const props = {};
      const req = Array.isArray(node.required) ? [...node.required] : [];
      for (const [pk, pv] of Object.entries(v)) {
        if (pv && typeof pv === 'object' && pv.required === true) {
          const { required: _ignored, ...rest } = pv;
          props[pk] = normalizeValueSchema(rest);
          if (!req.includes(pk)) req.push(pk);
        } else {
          props[pk] = normalizeValueSchema(pv);
        }
      }
      out.type = out.type || 'object';
      out.properties = props;
      if (req.length) out.required = req;
      continue;
    }
    if ((k === 'items' || k === 'additionalProperties') && v && typeof v === 'object') {
      out[k] = normalizeValueSchema(v);
      continue;
    }
    out[k] = v;
  }
  return out;
}

function miniDefineTool(options) {
  if (!options || typeof options !== 'object') throw new Error('defineTool: options must be an object');
  const output = options.output;
  if (!output || typeof output !== 'object' || typeof output.render !== 'function' || !output.schema) {
    throw new Error(`defineTool(${options.name}): output must be { schema, render }`);
  }
  return { ...options, parameters: paramsToSchema(options.parameters), output: { ...output, schema: normalizeValueSchema(output.schema) } };
}

function pickDefineTool() {
  try {
    const h = typeof globalThis !== 'undefined' ? globalThis.harness : undefined;
    if (h && typeof h.defineTool === 'function') {
      DEFINE_TOOL_SOURCE = 'harness.defineTool';
      return h.defineTool;
    }
  } catch {
    /* ignore */
  }
  try {
    const m = require('@deepseek-ai/dsh-tools');
    const fn = (m && m.defineTool) || (m && m.default && m.default.defineTool);
    if (typeof fn === 'function') {
      DEFINE_TOOL_SOURCE = 'dsh-tools';
      return fn;
    }
  } catch {
    /* profile 里这包可能缺间接依赖 */
  }
  DEFINE_TOOL_SOURCE = 'mini';
  return miniDefineTool;
}

const defineTool = pickDefineTool();

function out(summary, details = {}) {
  return { summary, details: JSON.stringify(details) };
}

function outputDef() {
  return {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        summary: { type: 'string', required: true },
        details: { type: 'string', required: true },
      },
    },
    render(_args, value) {
      return value?.summary || '';
    },
  };
}

function hwLine(hw) {
  if (!hw) return '硬件未知';
  const gpu = hw.primaryGpu ? `${hw.primaryGpu.name} ${hw.vramGB}GB` : '无独显';
  return `${hw.cpu?.name || 'CPU'} · ${hw.cpu?.cores || '?'}C/${hw.cpu?.threads || '?'}T · 内存 ${hw.ramGB}GB · ${gpu} · 可用磁盘 ${hw.disk?.freeGB ?? '?'}GB`;
}

function serverLine(s) {
  const st = s.runtime?.server || s.server || {};
  if (st.status === 'running') return `运行中 · ${st.apiBase}（${st.modelName}，端口 ${st.port}）`;
  if (st.status === 'starting' || st.status === 'loading') return '模型加载中';
  if (st.status === 'error') return `启动失败：${st.error || '看日志'}`;
  return '未启动';
}

function labTool() {
  return defineTool({
    name: 'local_llm_lab',
    description: '本地模型高级工具箱：测速、电脑体检、实测卡、电费换算、文档资料库、模型压缩、请求重放、作品管理、诊断包、音频转文字与朗读。所有结果都来自真实运行。',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['bench', 'bench_compare', 'health', 'card', 'cost', 'rag_status', 'rag_build', 'rag_query', 'quantize_start', 'quantize_status', 'quantize_cancel', 'gguf_status', 'gguf_split', 'gguf_merge', 'gguf_cancel', 'replay_list', 'replay_run', 'diagnostics', 'gallery', 'audio_status', 'audio_transcribe', 'audio_tts', 'model_health'],
        description: 'bench=测速；health=电脑体检；card=实测卡；cost=电费换算；rag_build/rag_query/rag_status=文档资料库；quantize_start/status/cancel=压缩模型；gguf_split/merge=大文件拆分与合并；replay_list/replay_run=重放请求；diagnostics=诊断包；gallery=作品列表；audio_transcribe/audio_tts=音频；model_health=模型体检',
      },
      dir: { type: 'string', description: '文档资料库的文件夹路径' },
      query: { type: 'string', description: '在资料库里搜索的问题' },
      input: { type: 'string', description: '要压缩或拆分的模型文件' },
      output: { type: 'string', description: '输出文件或分片前缀路径' },
      max_size: { type: 'string', description: '拆分后每个文件的大小，如 4G / 2048M' },
      type: { type: 'string', description: '压缩档位 Q4_K_M/Q5_K_M/Q8_0' },
      id: { type: 'string', description: '重放记录 id' },
      name: { type: 'string', description: '生成文件名' },
      file: { type: 'string', description: '音频文件或字幕文件路径' },
      text: { type: 'string', description: '要朗读的文字' },
      model_id: { type: 'string', description: '模型 id（model_health）' },
      model_ids: { type: 'array', items: { type: 'string' }, description: '要对比的多个模型 id' },
      max_tokens: { type: 'number', description: '测速时最多输出多少 token' },
      confirm: { type: 'boolean', description: '压缩等写操作必须由用户确认后传 true（Agent 不能自动确认）' },
    },
    output: outputDef(),
    async execute(args) {
      const a = String(args.action || '');
      if (a === 'bench') {
        const r = await action({ action: 'benchRun', maxTokens: args.max_tokens || 256 });
        return out(`跑分完成：${r.bench.avgTokensPerSec} tok/s · 成功 ${r.bench.ok}/${r.bench.prompts} · 总 ${r.bench.totalMs}ms`, r.bench);
      }
      if (a === 'bench_compare') {
        const r = await action({ action: 'benchCompare', modelIds: args.model_ids || [], maxTokens: args.max_tokens || 128 });
        return out('对比完成，最佳：' + (r.compare.best || '无'), r.compare);
      }
      if (a === 'health') {
        const r = await action({ action: 'healthReport' });
        return out('体检：' + r.report.conclusion, r.report);
      }
      if (a === 'card') {
        const r = await action({ action: 'cardCreate', maxTokens: args.max_tokens || 256 });
        return out('实测卡已生成：' + r.card.file, { card: r.card.name, file: r.card.file, bench: r.bench });
      }
      if (a === 'cost') {
        const r = await action({ action: 'costEstimate' });
        return out(`本地 ${r.cost.localCost} 元 vs 云 ${r.cost.cloudCost} 元（${r.cost.hours}h）`, r.cost);
      }
      if (a === 'rag_status') return out(JSON.stringify((await action({ action: 'labStatus' })).lab.rag), {});
      if (a === 'rag_build') {
        const r = await action({ action: 'ragBuild', dir: args.dir });
        return out(`RAG 索引完成：${r.rag.files} 文件 / ${r.rag.chunks} 片段`, r.rag);
      }
      if (a === 'rag_query') {
        const r = await action({ action: 'ragQuery', query: args.query });
        return out('命中 ' + r.hits.length + ' 段\n' + r.hits.map((x) => `${x.file}:${x.line} ${x.preview}`).join('\n'), { hits: r.hits });
      }
      if (a === 'quantize_start') {
        if (args.confirm !== true) {
          return out('量化会写入磁盘并可能覆盖同名输出。请让用户在「本地模型」面板确认后再执行；Agent 不能自动代替确认。', { needsConfirm: true });
        }
        const r = await action({ action: 'quantizeStart', input: args.input, type: args.type || 'Q4_K_M' });
        return out('量化已开始：' + r.quantize.input + ' → ' + r.quantize.output, r.quantize);
      }
      if (a === 'quantize_status') {
        const r = await action({ action: 'quantizeStatus' });
        return out('量化状态：' + (r.quantize.job ? r.quantize.job.status + ' ' + (r.quantize.job.lastLine || '') : '空闲'), r.quantize);
      }
      if (a === 'gguf_status') {
        const r = await action({ action: 'ggufStatus' });
        return out('GGUF 工具：' + (r.gguf.available ? '可用' : '不可用') + ' · ' + (r.gguf.job ? r.gguf.job.status : '空闲'), r.gguf);
      }
      if (a === 'gguf_split' || a === 'gguf_merge') {
        if (args.confirm !== true) {
          return out('分片/合并会写入磁盘。请让用户在面板确认后再执行；Agent 不能自动代替确认。', { needsConfirm: true });
        }
        const r = await action({ action: a === 'gguf_split' ? 'ggufSplit' : 'ggufMerge', input: args.input, output: args.output, maxSize: args.max_size });
        return out('GGUF 任务已开始：' + r.gguf.mode + ' · ' + r.gguf.id, r.gguf);
      }
      if (a === 'gguf_cancel') {
        const r = await action({ action: 'ggufCancel' });
        return out('已请求取消 GGUF 任务', r.gguf);
      }
      if (a === 'quantize_cancel') {
        const r = await action({ action: 'quantizeCancel' });
        return out('已请求取消量化', r.quantize);
      }
      if (a === 'replay_list') {
        const r = await action({ action: 'replayList' });
        return out('最近重放记录 ' + r.replay.length + ' 条', { replay: r.replay });
      }
      if (a === 'replay_run') {
        const r = await action({ action: 'replayRun', id: args.id });
        return out(`重放 HTTP ${r.replay.result.status} · ${r.replay.result.elapsedMs}ms`, r.replay);
      }
      if (a === 'diagnostics') {
        const r = await action({ action: 'diagnostics' });
        return out(r.ok ? '诊断包：' + r.zip : '诊断包失败：' + (r.error || ''), r);
      }
      if (a === 'gallery') {
        const r = await action({ action: 'mediaGallery' });
        return out('生成画廊 ' + r.gallery.length + ' 项', { gallery: r.gallery.slice(0, 20) });
      }
      if (a === 'audio_status') {
        const r = await action({ action: 'audioStatus' });
        return out('whisper ' + (r.audio.whisper.available ? '就绪' : '未找到') + ' / piper ' + (r.audio.piper.available ? '就绪' : '未找到'), r.audio);
      }
      if (a === 'audio_transcribe') {
        const r = await action({ action: 'audioTranscribe', file: args.file });
        return out((r.transcript.text || '').slice(0, 800) || '转写完成', r.transcript);
      }
      if (a === 'audio_tts') {
        const r = await action({ action: 'audioTts', text: args.text });
        return out('TTS：' + r.tts.file, r.tts);
      }
      if (a === 'model_health') {
        const r = await action({ action: 'modelHealth', modelId: args.model_id });
        return out(`模型体检：${r.health.name} · ${r.health.gguf ? 'GGUF 正常' : '文件头异常'} · ctx ${r.health.contextLength}${r.health.warnings.length ? ' · ' + r.health.warnings.join('；') : ''}`, r.health);
      }
      return out('未知 action：' + a);
    },
  });
}

function localLlmTool() {
  return defineTool({
    name: 'local_llm',
    description:
      '把 AI 装进自己的电脑：检测电脑配置并推荐合适的模型，下载或导入模型，启动本地服务，自动加入 Harness 模型列表，直接离线对话；也能用本机或云端 API 生成图片和视频。action=status/recommend/list/download/import/start/stop/restart/chat/media_image/media_video/refresh/harness/default/gateway/runtime。',
    parameters: {
      action: {
        type: 'string',
        enum: ['status', 'recommend', 'list', 'download', 'import', 'start', 'stop', 'restart', 'chat', 'media_image', 'media_video', 'refresh', 'harness', 'default', 'gateway', 'runtime', 'remove'],
        required: true,
        description: 'status=查看现状；recommend=推荐模型；list=模型列表；download=下载；import=导入已有模型文件；start/stop/restart=启动/停止/重启；chat=本地对话；media_image/media_video=生成图片/视频；refresh=检查新模型；harness=加入 Harness 模型列表；default=设为默认；gateway=重启内部连接；runtime=准备运行引擎；remove=删除模型',
      },
      family_id: { type: 'string', description: '模型系列 id，如 qwen3.5-9b / qwen3.5-27b / deepseek-v4-pro' },
      quant_id: { type: 'string', description: '压缩档 id，如 UD-IQ3_XXS / Q4_K_M' },
      model_id: { type: 'string', description: '已下载或导入模型的 id，可在 list 或 status 结果里看到' },
      path: { type: 'string', description: 'import 时的模型文件或文件夹完整路径；start 时也可直接指定' },
      prompt: { type: 'string', description: 'chat 时的输入；生成图片/视频时的画面描述' },
      width: { type: 'number', description: '生成宽度，默认图片 512 / 视频 384' },
      height: { type: 'number', description: '生成高度，默认图片 512 / 视频 384' },
      steps: { type: 'number', description: '生成精细度，默认图片 4 / 视频 12' },
      frames: { type: 'number', description: '视频帧数，默认 16' },
      seconds: { type: 'number', description: '云端视频秒数，1–30，默认按设置' },
      size: { type: 'string', description: '生成尺寸，例如 1024x1024；留空用模型默认' },
      media_backend: { type: 'string', enum: ['local', 'api', 'tela'], description: '媒体生成本机推理、云端 API，或 Tela/MiniMax-H3 本地视频运行时，默认 local' },
      media_model: { type: 'string', description: '云端媒体模型 id（api-media-image / api-media-video）；本机可留空' },
      recipe_id: { type: 'string', description: '玩法模板 id；填了会按模板渲染 prompt' },
      recipe_slots: { type: 'object', description: '玩法模板的空位值，例如 {"subject":"灯塔","place":"海边"}' },
      extra_prompt: { type: 'string', description: '玩法模板之外的补充要求' },
      system: { type: 'string', description: '对话时的系统提示，可选' },
      max_tokens: { type: 'number', description: '对话最多输出多少 token，默认 512' },
      source: { type: 'string', enum: ['auto', 'hf-mirror', 'hf', 'modelscope'], description: '下载源，默认按设置' },
      dir: { type: 'string', description: 'download 时自定义保存位置；省略则用默认模型文件夹' },
      effort: { type: 'string', enum: ['off', 'low', 'medium', 'high'], description: '思考档位；default 时用设置里的默认' },
      set_default: { type: 'boolean', description: 'start/default 时是否同时设为 Harness 默认模型' },
      backend: { type: 'string', enum: ['auto', 'cpu', 'cuda', 'vulkan'], description: '运行引擎使用 CPU 还是显卡' },
      delete_files: { type: 'boolean', description: 'remove 导入模型时是否同时删除原文件（仅在受管目录内生效）' },
    },
    output: outputDef(),
    async execute(args) {
      const a = String(args.action || 'status');
      if (a === 'status') {
        const s = await snapshot();
        return out(
          `本机：${hwLine(s.hardware)}\n本地服务：${serverLine(s)}；llama.cpp：${s.runtime.installed ? s.runtime.version || s.runtime.exe : '未安装'}${s.runtime.disk?.installed ? '；diskinfer：' + (s.runtime.disk.version || s.runtime.disk.exe) : ''}${s.runtime.stratum?.installed ? '；Stratum：' + (s.runtime.stratum.version || s.runtime.stratum.exe) : ''}；已下载/导入 ${s.modelCount} 个模型；网关：${s.gateway.running ? s.gateway.baseURL : '未启动'}；Harness：${s.harness.configured ? '已接入 ' + s.harness.modelCount + ' 个模型' : '未接入'}。`,
          {
            hardware: s.hardware,
            runtime: s.runtime,
            server: s.runtime.server,
            gateway: s.gateway,
            harness: s.harness,
            recommended: s.recommended,
            models: s.models,
            jobs: s.jobs.filter((j) => j.status === 'running' || j.status === 'done').slice(0, 6),
          },
        );
      }
      if (a === 'recommend') {
        const s = await snapshot();
        if (!s.recommended) return out('这台机器上没有能跑的量化档；可以下载小尺寸/1-bit 档到磁盘，但内存不够会非常慢。', { hardware: s.hardware });
        const r = s.recommended;
        return out(
          `推荐 ${r.name} · ${r.label}（约 ${r.gb}GB）：${r.reason}。\n下载：local_llm download family_id=${r.familyId} quant_id=${r.quantId}；启动：local_llm start family_id=${r.familyId} quant_id=${r.quantId}。`,
          { recommended: r, hardware: s.hardware },
        );
      }
      if (a === 'list') {
        const s = await snapshot();
        const lines = s.families.map((f) => {
          const best = f.quants.filter((q) => q.fit === 'gpu' || q.fit === 'ram').sort((x, y) => y.bits - x.bits)[0];
          return `${f.name}（${f.params} ${f.arch}，${f.tag}）：${f.quants.length} 档${best ? `，本机最高可跑 ${best.label}` : f.bestFit === 'disk' ? '，本机只能落盘' : '，本机装不下'}`;
        });
        return out(`模型目录（${s.families.length} 个家族，缓存更新 ${s.catalog.updatedAt || '从未'}）：\n` + lines.join('\n'), {
          families: s.families.map((f) => ({ id: f.id, name: f.name, params: f.params, tag: f.tag, bestFit: f.bestFit, quants: f.quants.map((q) => ({ id: q.id, label: q.label, gb: q.gb, fit: q.fit })) })),
          models: s.models,
        });
      }
      if (a === 'download') {
        let s = await snapshot();
        const rec = s.recommended || {};
        const familyId = args.family_id || rec.familyId;
        const quantId = args.quant_id || rec.quantId;
        if (!familyId || !quantId) return out('没有可下载的档：先 list 看目录，或明确给 family_id / quant_id。');
        const r = await action({ action: 'download', familyId, quantId, source: args.source, dir: args.dir });
        const job = r.job;
        if (!job) return out('下载任务已存在，但当前没有可展示的进度。', { familyId, quantId });
        return out(`已开始下载 ${job.name} · ${job.label}（${job.files} 个文件，${Math.round((job.totalBytes || 0) / 1073741824 * 10) / 10}GB，源 ${job.source}）。进度可在设置页看，或用 local_llm status 轮询。`, { job });
      }
      if (a === 'import') {
        if (!args.path) return out('import 需要 path（.gguf 文件或文件夹绝对路径）。');
        const r = await action({ action: 'import', path: args.path });
        return out(`已导入 ${r.count} 个模型：${r.added.map((x) => x.name).join('、')}。已自动尝试接入 Harness。`, { added: r.added });
      }
      if (a === 'start') {
        let s = await snapshot();
        const rec = s.recommended || {};
        const familyId = args.family_id || (args.model_id ? undefined : rec.familyId);
        const quantId = args.quant_id || (args.model_id ? undefined : rec.quantId);
        if (!args.model_id && !args.path && (!familyId || !quantId)) return out('没有可启动的模型：先 list/download，或给 family_id + quant_id。');
        const r = await action({ action: 'start', familyId, quantId, modelId: args.model_id, path: args.path, setDefault: Boolean(args.set_default), reasoningEffort: args.effort });
        const st = r.server;
        if (st.status === 'error') return out(`启动失败：${st.error}\n最近日志：${(st.logTail || []).slice(-6).join(' | ')}`, { server: st });
        return out(
          `${st.engineLabel || 'llama.cpp'} 已启动：${st.modelName} · ${st.apiBase}（端口 ${st.port}，ctx ${st.ctx}，ngl ${st.ngl}，线程 ${st.threads}）。${r.harness.configured ? '已接入 Harness 模型下拉。' : '网关已就绪，稍后自动接入 Harness。'}`,
          { server: st, harness: r.harness },
        );
      }
      if (a === 'stop') {
        const r = await action({ action: 'stop' });
        return out(`已停止本地服务${r.stopped?.modelName ? '：' + r.stopped.modelName : ''}。`, { server: r.server });
      }
      if (a === 'restart') {
        const r = await action({ action: 'restart', familyId: args.family_id, quantId: args.quant_id, modelId: args.model_id, path: args.path });
        return out(r.ok ? `已重启：${r.server.modelName} · ${r.server.apiBase}` : `重启失败：${r.server.error || '看日志'}`, { server: r.server });
      }
      if (a === 'chat') {
        const prompt = String(args.prompt || '').trim();
        if (!prompt) return out('chat 需要 prompt。');
        const messages = [];
        if (args.system) messages.push({ role: 'system', content: String(args.system) });
        messages.push({ role: 'user', content: prompt });
        const r = await action({ action: 'chat', messages, maxTokens: args.max_tokens || 512, reasoningEffort: args.effort, start: true, familyId: args.family_id, quantId: args.quant_id, modelId: args.model_id });
        return out(`${r.text || '(空回复)'}`, { model: r.model, usage: r.usage, reasoning: r.reasoning });
      }
      if (a === 'media_image' || a === 'media_video') {
        const prompt = String(args.prompt || '').trim();
        if (!prompt) return out('生图/生视频需要 prompt。');
        const mode = a === 'media_video' ? 'video' : 'image';
        const r = await generateMedia(loadConfig(), {
          mode, prompt,
          backend: args.media_backend || 'local',
          familyId: args.media_model || undefined,
          width: args.width, height: args.height,
          size: args.size, seconds: args.seconds,
          steps: args.steps, frames: args.frames,
          recipeId: args.recipe_id, recipeSlots: args.recipe_slots, extraPrompt: args.extra_prompt,
        });
        const label = mode === 'video' ? '视频' : '图片';
        const how = r.backend === 'api' ? '（云端 API）' : r.backend === 'tela' ? '（Tela 本地）' : '（本机）';
        const recipe = r.recipeTitle ? ' · 玩法「' + r.recipeTitle + '」' : '';
        const preview = mode === 'video'
          ? `下载/播放：${r.url}`
          : `![生成的图片](${r.url})`;
        return out(`已生成${label}${how}${recipe}：${r.name}（${Math.round((r.elapsedMs || 0) / 1000)} 秒，seed ${r.seed}）\n${preview}`, {
          mode: r.mode, name: r.name, url: r.url, elapsedMs: r.elapsedMs, seed: r.seed,
          width: r.width, height: r.height, frames: r.frames, steps: r.steps,
          seconds: r.seconds, backend: r.backend, recipeId: r.recipeId, recipeTitle: r.recipeTitle,
        });
      }
      if (a === 'refresh') {
        const r = await action({ action: 'refreshCatalog', force: true });
        const added = r.added || [];
        return out(`模型库已更新：新增 ${added.length} 个家族，刷新 ${(r.updated || []).length} 个，缓存共 ${r.totalCached} 个。${added.length ? '新增：' + added.map((x) => x.name).join('、') : ''}`, { added, updated: r.updated, updatedAt: r.updatedAt });
      }
      if (a === 'harness') {
        const r = await action({ action: 'harnessSync', force: true });
        return out(`Harness 接入：${r.configured ? '已注册 ' + r.models + ' 个本地模型 · ' + r.baseURL : '还没有本地模型'}。${r.harness?.isLocalDefault ? '当前默认模型：' + r.harness.defaultModel + '（' + r.harness.defaultReasoningEffort + '）' : '可在官方模型下拉中选择本地模型。'}`, { harness: r.harness, baseURL: r.baseURL });
      }
      if (a === 'default') {
        if (!args.model_id) return out('default 需要 model_id。');
        const r = await action({ action: 'setDefault', modelId: args.model_id, reasoningEffort: args.effort || 'medium' });
        return out(`已把 ${args.model_id} 设为 Harness 默认模型（思考强度 ${r.reasoningEffort}）。`, { harness: r.harness });
      }
      if (a === 'gateway') {
        const r = await action({ action: 'gatewayRestart' });
        return out(`本地网关已重启：${r.gateway.running ? r.gateway.baseURL : '失败：' + (r.gateway.error || '看日志')}`, { gateway: r.gateway });
      }
      if (a === 'runtime') {
        const r = await action({ action: 'runtimeDownload', backend: args.backend || 'cpu' });
        return out(`llama.cpp 运行时下载已开始（${r.job?.backend || args.backend || 'cpu'}）。进度可在设置页看。`, { job: r.job });
      }
      if (a === 'remove') {
        if (!args.family_id || (!args.quant_id && !args.model_id)) return out('remove 需要 family_id + quant_id，或 model_id。');
        const r = await action({ action: 'remove', familyId: args.family_id, quantId: args.quant_id, modelId: args.model_id, deleteFiles: Boolean(args.delete_files) });
        return out(r.removed ? `已删除 ${args.family_id}/${args.quant_id || args.model_id}。` : '没有找到这个模型。', { result: r });
      }
      return out('未知 action：' + a);
    },
  });
}

function readJsonBody(req, limit = 2 << 20) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy?.();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('bad json: ' + e.message));
      }
    });
    req.on('error', reject);
  });
}

function writeBootLog(lines) {
  try {
    ensureDir(DATA_DIR);
    const file = path.join(DATA_DIR, 'boot.log');
    const stamp = new Date().toISOString();
    fs.writeFileSync(file, `[${stamp}] ${lines.join('\n')}\n`, 'utf8');
  } catch {
    /* ignore */
  }
}

function panelRequestId(req) {
  const raw = String(req?.headers?.['x-request-id'] || '').trim();
  if (/^[a-z0-9][a-z0-9._:-]{3,63}$/i.test(raw)) return raw.slice(0, 64);
  return crypto.randomBytes(6).toString('hex').slice(0, 8);
}

export function apply(ctx, config = {}) {
  setContext(ctx);
  // HMR 重新加载插件时不一定会重跑 boot，但模型菜单监听必须在每次 apply 都挂上。
  startModelWatcher();
  const bootLines = ['version=' + VERSION, 'defineTool=' + DEFINE_TOOL_SOURCE];
  try {
    const tool = localLlmTool();
    const dispose = ctx.tools.register(tool);
    bootLines.push('tool=local_llm registered');
    try {
      ctx.effect(() => dispose, 'local-llm: tool');
    } catch {
      /* older hosts */
    }
    const lab = labTool();
    const disposeLab = ctx.tools.register(lab);
    bootLines.push('tool=local_llm_lab registered');
    try {
      ctx.effect(() => disposeLab, 'local-llm: lab tool');
    } catch {
      /* older hosts */
    }
  } catch (e) {
    bootLines.push('tool registration failed: ' + e.message);
    console.warn('[local-llm] 工具注册失败：' + e.message);
  }

  // Harness 自动接入需要 configEditor + credentials；独立 CLI 宿主没有也照常启动。
  try {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['configEditor', 'credentials'], (child) => {
        setHostContext(child);
        bootLines.push('host=configEditor+credentials ready');
        boot().then((r) => {
          writeBootLog([...bootLines, 'gateway=' + (r.gateway?.running ? r.gateway.baseURL : 'off'), 'adopt=' + (r.server?.adopted ? 'running' : 'none'), 'route=/api/local-llm/config']);
        }).catch((e) => writeBootLog([...bootLines, 'boot failed: ' + e.message]));
      });
    }
  } catch (e) {
    bootLines.push('harness host skipped: ' + e.message);
  }

  // 兜底：即使 configEditor 注入晚到，也先把网关和已有 server 拉起来。
  setTimeout(() => {
    boot().then((r) => {
      if (!r.already) writeBootLog([...bootLines, 'boot=' + JSON.stringify({ ok: r.ok, error: r.error || null, gateway: r.gateway?.running })]);
    }).catch((e) => writeBootLog([...bootLines, 'boot failed: ' + e.message]));
  }, 50);

  // 模型库自动更新：默认每 24 小时最多一次，延迟启动避免拖慢面板。
  setTimeout(() => {
    try {
      const cfg = loadConfig();
      if (cfg.catalogAutoUpdate === false || cfg.supply?.offlineOnly === true || cfg.lab?.degradation === 'offline') return;
      discoverCatalog().then((r) => {
        if (!r.skipped) console.log('[local-llm] 模型库自动检查：新增 ' + r.added.length + ' 个家族');
      }).catch((e) => console.warn('[local-llm] 模型库自动检查失败：' + e.message));
    } catch (e) {
      console.warn('[local-llm] 模型库自动检查跳过：' + e.message);
    }
  }, 45000);

  try {
    ctx.effect(() => () => stopGateway(), 'local-llm: gateway');
    ctx.effect(() => () => stopApiService(), 'local-llm: api-service');
  } catch {
    /* older hosts */
  }

  try {
    if (typeof ctx.inject !== 'function') throw new Error('宿主 ctx 没有 inject');
    ctx.inject(['webServer'], (webCtx) => {
      // 面板路由统一注入请求 ID：日志、响应头、错误排查能对上同一串。
      const registerRoute = (opts) => webCtx.webServer.register({
        ...opts,
        handler: async (req, res) => {
          const reqId = panelRequestId(req);
          req.reqId = reqId;
          try { res.setHeader('X-Request-Id', reqId); } catch { /* 已发头时忽略 */ }
          return opts.handler(req, res);
        },
      });
      const dispose = registerRoute({
        kind: 'exact',
        path: '/api/local-llm/media-output',
        handler: async (req, res) => {
          try {
            const u = new URL(req.url || '/', 'http://127.0.0.1');
            const p = mediaOutputPath(u.searchParams.get('name') || '');
            if (!p) {
              res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
              return res.end('not found');
            }
            const stat = fs.statSync(p);
            const type = mediaOutputMime(p);
            const range = String(req.headers.range || '');
            if (range) {
              const m = /bytes=(\d*)-(\d*)/.exec(range);
              if (m) {
                const start = Math.max(0, Number(m[1]) || 0);
                const end = m[2] ? Math.min(stat.size - 1, Number(m[2])) : stat.size - 1;
                res.writeHead(206, {
                  'content-type': type,
                  'content-length': end - start + 1,
                  'content-range': 'bytes ' + start + '-' + end + '/' + stat.size,
                  'accept-ranges': 'bytes',
                  'cache-control': 'public, max-age=86400',
                });
                return fs.createReadStream(p, { start, end }).pipe(res);
              }
            }
            res.writeHead(200, {
              'content-type': type,
              'content-length': stat.size,
              'accept-ranges': 'bytes',
              'cache-control': 'public, max-age=86400',
            });
            return fs.createReadStream(p).pipe(res);
          } catch (e) {
            res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
            return res.end('error: ' + e.message);
          }
        },
      });
      try {
        ctx.effect(() => dispose, 'local-llm: media-output');
      } catch {
        /* ignore */
      }
      const disposeAudio = registerRoute({
        kind: 'exact',
        path: '/api/local-llm/audio-file',
        handler: async (req, res) => {
          try {
            const u = new URL(req.url || '/', 'http://127.0.0.1');
            const p = audioOutputPath(u.searchParams.get('name') || '');
            if (!p) {
              res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
              return res.end('not found');
            }
            const stat = fs.statSync(p);
            res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': stat.size, 'accept-ranges': 'bytes' });
            return fs.createReadStream(p).pipe(res);
          } catch (e) {
            res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
            return res.end('error: ' + e.message);
          }
        },
      });
      try { ctx.effect(() => disposeAudio, 'local-llm: audio-file'); } catch { /* ignore */ }
      const disposeFile = registerRoute({
        kind: 'exact',
        path: '/api/local-llm/file',
        handler: async (req, res) => {
          try {
            const u = new URL(req.url || '/', 'http://127.0.0.1');
            const wanted = String(u.searchParams.get('path') || '');
            const p = path.resolve(wanted);
            if (!isPathInside(DATA_DIR, p)) {
              res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
              return res.end('forbidden');
            }
            const st = fs.statSync(p);
            if (!st.isFile() || st.size > 8 * 1024 * 1024) {
              res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
              return res.end('not found');
            }
            const ext = path.extname(p).toLowerCase();
            const type = ext === '.svg' ? 'image/svg+xml' : ext === '.png' ? 'image/png' : ext === '.json' ? 'application/json' : 'text/plain';
            res.writeHead(200, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store' });
            return fs.createReadStream(p).pipe(res);
          } catch (e) {
            res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
            return res.end('error: ' + e.message);
          }
        },
      });
      try {
        ctx.effect(() => disposeFile, 'local-llm: file');
      } catch {
        /* ignore */
      }
      const disposeWriteStatus = registerRoute({
        kind: 'exact',
        path: '/api/local-llm/write-status',
        handler: async (req, res) => {
          const send = (code, obj) => {
            res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
            res.end(JSON.stringify(obj));
          };
          try {
            const cfg = loadConfig();
            const port = Number(cfg.gateway?.port) || 18081;
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 1500);
            const r = await fetch('http://127.0.0.1:' + port + '/write-status', { signal: ctrl.signal });
            clearTimeout(timer);
            if (!r.ok) return send(200, { ok: false, active: false, status: 'offline' });
            return send(200, await r.json());
          } catch {
            return send(200, { ok: false, active: false, status: 'offline' });
          }
        },
      });
      try {
        ctx.effect(() => disposeWriteStatus, 'local-llm: write-status');
      } catch {
        /* ignore */
      }
      const disposeCfg = registerRoute({
        kind: 'exact',
        path: '/api/local-llm/config',
        handler: async (req, res) => {
          const send = (code, obj) => {
            res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
            res.end(JSON.stringify(obj));
          };
          try {
            if (req.method === 'GET') {
              let scope = '';
              try { scope = new URL(req.url || '/', 'http://127.0.0.1').searchParams.get('scope') || ''; } catch { /* ignore */ }
              // 对话里的媒体状态卡只需要 engine/job，不必每次扫描全部模型和硬件；
              // 轻量通道让 1.5 秒轮询几乎不占 CPU，也避免设置页跟着卡顿。
              if (scope === 'media') return send(200, mediaSnapshot());
              // P2-27：12 秒轮询只取 server/gateway/budget 等运行态，不再重扫模型、硬件、画廊、基准。
              if (scope === 'light') return send(200, await snapshot({ scope: 'light' }));
              const s = await snapshot();
              return send(200, s);
            }
            if (req.method !== 'POST') return send(405, { ok: false, error: 'only GET/POST' });
            const body = await readJsonBody(req);
            if (body.patch) {
              const s = await action({ action: 'patch', patch: body.patch });
              return send(200, s);
            }
            const s = await action(body);
            return send(200, s);
          } catch (e) {
            console.warn('[local-llm] 面板请求失败：' + e.message);
            return send(500, {
              ok: false,
              error: e.message,
              errorCode: e.errorInfo?.code || e.code || '',
              errorInfo: e.errorInfo || null,
            });
          }
        },
      });
      try {
        ctx.effect(() => disposeCfg, 'local-llm: webServer');
      } catch {
        /* ignore */
      }
    });
  } catch (e) {
    bootLines.push('webServer skipped: ' + e.message);
    console.warn('[local-llm] 设置路由未挂载：' + e.message);
  }

  writeBootLog(bootLines);
}

export default { name, inject, apply };
