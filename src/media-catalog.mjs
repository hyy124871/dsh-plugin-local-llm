// 生图 / 生视频本地模型目录：由插件自己的媒体目录管理。
// 每个家族下载到 <媒体目录>/<familyId>/，组件文件按原始文件名保存。
// 前两个家族是插件自带引擎可实际运行的小模型；Qwen/Wan/H3 体积大，主要面向 8GB+ 显存档位。

export const MEDIA_SOURCES = [
  { id: 'auto', label: '自动（推荐）', hint: 'hf-mirror → AIFastHub → HF 官方' },
  { id: 'hf-mirror', label: 'hf-mirror（国内镜像）', base: 'https://hf-mirror.com', hint: '国内最稳' },
  { id: 'aifasthub', label: 'AIFastHub（国内镜像）', base: 'https://aifasthub.com', hint: '备用国内镜像' },
  { id: 'modelscope', label: 'ModelScope（魔搭）', base: 'https://modelscope.cn/models', hint: '阿里魔搭' },
  { id: 'hf', label: 'HuggingFace（官方）', base: 'https://huggingface.co', hint: '官方源，国内可能需要代理' },
];

function c(repo, path, target, gb, label, extra = {}) {
  return { repo, path, target, gb, label, ...extra };
}

export const MEDIA_FAMILIES = [
  // ---------- 本机可跑的轻量生图 / 生视频：插件自带 stable-diffusion.cpp ----------
  {
    id: 'sd-turbo-5.2g',
    name: 'SD-Turbo 本地极速版',
    vendor: 'Stability',
    kind: 'image',
    params: '0.86B',
    mode: 'T2I',
    precision: 'fp16',
    distilled: true,
    totalGB: 4.86,
    minVramGB: 2,
    recommendedVramGB: 4,
    repo: 'stabilityai/sd-turbo',
    source: 'modelscope',
    license: 'StabilityAI-Community',
    homepage: 'https://huggingface.co/stabilityai/sd-turbo',
    tags: ['4 步出图', '2GB 显存可跑', '插件自带引擎'],
    note: '本机 2GB 显存真正能跑的生图模型：4 步、512×512，CPU 约几分钟一张。插件已内置媒体引擎（2GB 用 1106，4GB+ 用 1195），不需要 ComfyUI 或 Python，也不需要手动下载驱动。',
    components: [
      c('stabilityai/sd-turbo', 'sd_turbo.safetensors', 'checkpoints', 4.86, '主模型', { msRepo: 'AI-ModelScope/sd-turbo' }),
    ],
  },
  {
    id: 'animatediff-sd15-v2',
    name: 'AnimateDiff SD1.5（可选）',
    vendor: 'Stability',
    kind: 'video',
    params: '0.86B + 0.45B',
    mode: 'T2V',
    precision: 'fp16',
    distilled: false,
    totalGB: 5.67,
    minVramGB: 4,
    recommendedVramGB: 6,
    repo: 'stable-diffusion-v1-5/stable-diffusion-v1-5',
    source: 'modelscope',
    license: 'CreativeML-OpenRAIL-M',
    homepage: 'https://huggingface.co/guoyww/animatediff',
    tags: ['实验归档', 'AnimateDiff v2', '本机 CPU 易出噪点'],
    note: '可选实验权重，未接入 Harness 视频推理；本机 2GB 显存 / CPU 实测会退化成彩色噪点。要在 Harness 里生成视频，请下载 MiniMax H3 或 Wan 系列。',
    components: [
      c('stable-diffusion-v1-5/stable-diffusion-v1-5', 'v1-5-pruned-emaonly.ckpt', 'checkpoints', 3.97, 'SD1.5 主模型', { msRepo: 'AI-ModelScope/stable-diffusion-v1-5' }),
      c('guoyww/animatediff', 'mm_sd_v15_v2.ckpt', 'motion', 1.69, 'AnimateDiff v2 运动模块', { msRepo: 'Shanghai_AI_Laboratory/animatediff' }),
    ],
  },
  // ---------- Qwen-Image 2.1：生图 ----------
  {
    id: 'qwen-image-2.1-int8',
    name: 'Qwen-Image 2.1',
    vendor: 'Qwen',
    kind: 'image',
    params: '20B',
    mode: 'T2I',
    precision: 'int8_convrot',
    distilled: false,
    totalGB: 24.92,
    minVramGB: 12,
    recommendedVramGB: 16,
    repo: 'Comfy-Org/Qwen-Image-2.1',
    license: 'Apache-2.0',
    homepage: 'https://huggingface.co/Comfy-Org/Qwen-Image-2.1',
    tags: ['2K 生图', '中文提示词'],
    note: '千问原生 2K 生图，中文理解强。int8 档约 25GB，12GB 显存可跑；CPU 只适合排队。',
    components: [
      c('Comfy-Org/Qwen-Image-2.1', 'diffusion_models/qwen_image_2.1_int8_convrot.safetensors', 'diffusion_models', 6.76, '主模型 int8'),
      c('Comfy-Org/Qwen-Image-2.1', 'text_encoders/qwen3vl_8b_int8_convrot.safetensors', 'text_encoders', 8.71, '文本编码器'),
      c('Comfy-Org/Qwen-Image-2.1', 'text_encoders/qwen3.5_9b_qwen_image_2.1_pe_t2i.int8_convrot.safetensors', 'text_encoders', 8.82, '提示词增强器'),
      c('Comfy-Org/Qwen-Image-2.1', 'vae/qwen_image_2.1_vae_bf16.safetensors', 'vae', 0.63, 'VAE'),
    ],
  },
  {
    id: 'qwen-image-2.1-turbo-8step',
    name: 'Qwen-Image 2.1 Turbo 蒸馏版',
    vendor: 'Qwen',
    kind: 'image',
    params: '20B',
    mode: 'T2I',
    precision: 'int8 + turbo LoRA',
    distilled: true,
    totalGB: 25.77,
    minVramGB: 8,
    recommendedVramGB: 12,
    repo: 'Comfy-Org/Qwen-Image-2.1',
    license: 'Apache-2.0',
    homepage: 'https://huggingface.co/Comfy-Org/Qwen-Image-2.1',
    tags: ['8 步蒸馏', '低显存'],
    note: 'Qwen-Image 2.1 Turbo + 官方 turbo LoRA，约 8 步出图；比 25 步基线快约 3 倍，8GB 显存可尝试。',
    components: [
      c('Comfy-Org/Qwen-Image-2.1', 'diffusion_models/qwen_image_2.1_turbo_int8_convrot.safetensors', 'diffusion_models', 6.76, 'Turbo 主模型'),
      c('Comfy-Org/Qwen-Image-2.1', 'text_encoders/qwen3vl_8b_int8_convrot.safetensors', 'text_encoders', 8.71, '文本编码器'),
      c('Comfy-Org/Qwen-Image-2.1', 'text_encoders/qwen3.5_9b_qwen_image_2.1_pe_t2i.int8_convrot.safetensors', 'text_encoders', 8.82, '提示词增强器'),
      c('Comfy-Org/Qwen-Image-2.1', 'vae/qwen_image_2.1_vae_bf16.safetensors', 'vae', 0.63, 'VAE'),
      c('Comfy-Org/Qwen-Image-2.1', 'loras/qwen_image_2.1_turbo_lora_avg_rank_178_bf16.safetensors', 'loras', 0.85, 'Turbo LoRA'),
    ],
  },
  {
    id: 'qwen-image-2.1-lightning-8step',
    name: 'Qwen-Image 2.1 Lightning 蒸馏版',
    vendor: 'Qwen',
    kind: 'image',
    params: '20B',
    mode: 'T2I',
    precision: 'int8 + Lightning LoRA',
    distilled: true,
    totalGB: 24.98,
    minVramGB: 8,
    recommendedVramGB: 12,
    repo: 'Comfy-Org/Qwen-Image-2.1',
    license: 'Apache-2.0',
    homepage: 'https://huggingface.co/lightx2v/Qwen-Image-2.1-Lightning',
    tags: ['Lightning 8 步', '蒸馏'],
    note: 'Lightning 8-step LoRA，6–8 步即可出图；与 Turbo 档二选一，体积更小。',
    components: [
      c('Comfy-Org/Qwen-Image-2.1', 'diffusion_models/qwen_image_2.1_int8_convrot.safetensors', 'diffusion_models', 6.76, '主模型 int8'),
      c('Comfy-Org/Qwen-Image-2.1', 'text_encoders/qwen3vl_8b_int8_convrot.safetensors', 'text_encoders', 8.71, '文本编码器'),
      c('Comfy-Org/Qwen-Image-2.1', 'text_encoders/qwen3.5_9b_qwen_image_2.1_pe_t2i.int8_convrot.safetensors', 'text_encoders', 8.82, '提示词增强器'),
      c('Comfy-Org/Qwen-Image-2.1', 'vae/qwen_image_2.1_vae_bf16.safetensors', 'vae', 0.63, 'VAE'),
      c('lightx2v/Qwen-Image-2.1-Lightning', 'pytorch_lora_weights.safetensors', 'loras', 0.06, 'Lightning LoRA', { targetName: 'qwen_image_2.1_lightning_8step.safetensors' }),
    ],
  },

  // ---------- 千问 Wan 2.1 / 2.2：生视频 ----------
  {
    id: 'wan2.1-t2v-1.3b',
    name: 'Wan 2.1 T2V 1.3B（轻量）',
    vendor: 'Qwen',
    kind: 'video',
    params: '1.3B',
    mode: 'T2V',
    precision: 'fp16',
    distilled: false,
    totalGB: 9.35,
    minVramGB: 8,
    recommendedVramGB: 12,
    repo: 'Comfy-Org/Wan_2.1_ComfyUI_repackaged',
    license: 'Apache-2.0',
    homepage: 'https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged',
    tags: ['1.3B 最轻量', '8GB 显存', '下载归档'],
    note: 'Wan 2.1 最轻的文生视频档，约 9.4GB；适合 8GB 显存机器下载归档。当前插件默认视频仍是本机「静帧 + 运镜」，这条用于后续接入真实视频推理。',
    components: [
      c('Comfy-Org/Wan_2.1_ComfyUI_repackaged', 'split_files/diffusion_models/wan2.1_t2v_1.3B_fp16.safetensors', 'diffusion_models', 2.84, '1.3B 主模型'),
      c('Comfy-Org/Wan_2.1_ComfyUI_repackaged', 'split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors', 'text_encoders', 6.27, 'UMT5 文本编码器'),
      c('Comfy-Org/Wan_2.1_ComfyUI_repackaged', 'split_files/vae/wan_2.1_vae.safetensors', 'vae', 0.24, 'Wan 2.1 VAE'),
    ],
  },
  {
    id: 'wan2.2-ti2v-5b',
    name: 'Wan 2.2 TI2V 5B',
    vendor: 'Qwen',
    kind: 'video',
    params: '5B',
    mode: 'T2V / I2V',
    precision: 'fp16',
    distilled: false,
    totalGB: 16.89,
    minVramGB: 8,
    recommendedVramGB: 12,
    repo: 'Comfy-Org/Wan_2.2_ComfyUI_Repackaged',
    license: 'Apache-2.0',
    homepage: 'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged',
    tags: ['5B 轻量', '文生/图生视频'],
    note: 'Wan 2.2 5B 是本地视频的入门档，约 17GB；8GB 显存可跑短片段，速度比 14B 快很多。',
    components: [
      c('Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors', 'diffusion_models', 9.31, '主模型 fp16'),
      c('Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors', 'text_encoders', 6.27, 'UMT5 文本编码器'),
      c('Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/vae/wan2.2_vae.safetensors', 'vae', 1.31, 'Wan 2.2 VAE'),
    ],
  },
  {
    id: 'wan2.2-t2v-14b-4step',
    name: 'Wan 2.2 T2V 14B 4-step 蒸馏版',
    vendor: 'Qwen',
    kind: 'video',
    params: '14B',
    mode: 'T2V',
    precision: 'fp8 + lightx2v 4-step LoRA',
    distilled: true,
    totalGB: 36.47,
    minVramGB: 12,
    recommendedVramGB: 16,
    repo: 'Comfy-Org/Wan_2.2_ComfyUI_Repackaged',
    license: 'Apache-2.0',
    homepage: 'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged',
    tags: ['14B', '4 步蒸馏', '高画质'],
    note: 'Wan 2.2 T2V 14B 双专家（高噪/低噪）配 lightx2v 4-step 蒸馏 LoRA；约 36GB，16GB 显存可跑 720p 短片。',
    components: [
      c('Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/diffusion_models/wan2.2_t2v_high_noise_14B_fp8_scaled.safetensors', 'diffusion_models', 13.31, '高噪专家'),
      c('Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/diffusion_models/wan2.2_t2v_low_noise_14B_fp8_scaled.safetensors', 'diffusion_models', 13.31, '低噪专家'),
      c('Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors', 'text_encoders', 6.27, 'UMT5 文本编码器'),
      c('Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/vae/wan2.2_vae.safetensors', 'vae', 1.31, 'Wan 2.2 VAE'),
      c('Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/loras/wan2.2_t2v_lightx2v_4steps_lora_v1.1_high_noise.safetensors', 'loras', 1.14, '4-step 高噪 LoRA'),
      c('Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/loras/wan2.2_t2v_lightx2v_4steps_lora_v1.1_low_noise.safetensors', 'loras', 1.14, '4-step 低噪 LoRA'),
    ],
  },
  {
    id: 'wan2.2-i2v-14b-q4km',
    name: 'Wan 2.2 I2V 14B Q4_K_M',
    vendor: 'Qwen',
    kind: 'video',
    params: '14B',
    mode: 'I2V',
    precision: 'GGUF Q4_K_M + 4-step LoRA',
    distilled: true,
    totalGB: 30.3,
    minVramGB: 10,
    recommendedVramGB: 16,
    repo: 'QuantStack/Wan2.2-I2V-A14B-GGUF',
    license: 'Apache-2.0',
    homepage: 'https://huggingface.co/QuantStack/Wan2.2-I2V-A14B-GGUF',
    tags: ['GGUF Q4', '图生视频', '低显存蒸馏'],
    note: 'Wan 2.2 I2V 的 GGUF Q4_K_M 双专家，比 fp8 再省约 7GB；10GB 显存可尝试。',
    components: [
      c('QuantStack/Wan2.2-I2V-A14B-GGUF', 'HighNoise/Wan2.2-I2V-A14B-HighNoise-Q4_K_M.gguf', 'unet', 9.65, '高噪 GGUF'),
      c('QuantStack/Wan2.2-I2V-A14B-GGUF', 'LowNoise/Wan2.2-I2V-A14B-LowNoise-Q4_K_M.gguf', 'unet', 9.65, '低噪 GGUF'),
      c('Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors', 'text_encoders', 6.27, 'UMT5 文本编码器'),
      c('Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/vae/wan2.2_vae.safetensors', 'vae', 1.31, 'Wan 2.2 VAE'),
      c('Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/loras/wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors', 'loras', 1.14, '4-step 高噪 LoRA'),
      c('Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/loras/wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors', 'loras', 1.14, '4-step 低噪 LoRA', { optional: true }),
    ],
  },
  {
    id: 'wan2.2-animate-14b',
    name: 'Wan 2.2 Animate 14B',
    vendor: 'Qwen',
    kind: 'video',
    params: '14B',
    mode: '角色动画 / 换脸',
    precision: 'int8_convrot',
    distilled: false,
    totalGB: 25.0,
    minVramGB: 12,
    recommendedVramGB: 16,
    repo: 'Comfy-Org/Wan_2.2_ComfyUI_Repackaged',
    license: 'Apache-2.0',
    homepage: 'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged',
    tags: ['角色动画', '动作迁移'],
    note: 'Wan 2.2 Animate 把参考视频动作迁移到角色图，适合二创；int8 约 25GB，12GB 显存起步。',
    components: [
      c('Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/diffusion_models/wan2.2_animate_14B_int8_convrot.safetensors', 'diffusion_models', 17.15, 'Animate 主模型 int8'),
      c('Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors', 'text_encoders', 6.27, 'UMT5 文本编码器'),
      c('Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/vae/wan_2.1_vae.safetensors', 'vae', 0.24, 'Wan 2.1 VAE'),
      c('Comfy-Org/Wan_2.2_ComfyUI_Repackaged', 'split_files/loras/wan2.2_animate_14B_relight_lora_bf16.safetensors', 'loras', 1.34, 'Relight LoRA'),
    ],
  },

  // ---------- MiniMax H3：生视频 + 音频 ----------
  {
    id: 'minimax-h3-fl2va-pruned-int8',
    name: 'MiniMax H3 FL2VA（剪枝 int8）',
    vendor: 'MiniMax',
    kind: 'video',
    params: '33B',
    mode: 'T2V / I2V / 音频',
    precision: 'pruned int8_convrot',
    distilled: false,
    totalGB: 37.32,
    minVramGB: 12,
    recommendedVramGB: 24,
    repo: 'Comfy-Org/MiniMax-H3',
    license: 'MiniMax H3 社区许可',
    homepage: 'https://huggingface.co/Comfy-Org/MiniMax-H3',
    tags: ['H3', '原生音频', '剪枝 int8'],
    note: 'MiniMax H3 首尾帧/参考图生视频，带原生音频；剪枝 int8 约 37GB，12GB 显存可跑 768p 短片。',
    components: [
      c('Comfy-Org/MiniMax-H3', 'diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors', 'diffusion_models', 19.53, 'FL2VA 主模型'),
      c('Comfy-Org/MiniMax-H3', 'text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', 'text_encoders', 14.61, 'Qwen3-VL 32B 编码器'),
      c('Comfy-Org/MiniMax-H3', 'vae/minimax_h3_video_vae_int8_convrot.safetensors', 'vae', 2.62, '视频 VAE'),
      c('Comfy-Org/MiniMax-H3', 'vae/minimax_h3_audio_vae_fp32.safetensors', 'vae', 0.56, '音频 VAE'),
    ],
  },
  {
    id: 'minimax-h3-turbo-8step',
    name: 'MiniMax H3 Turbo 8-step 蒸馏版',
    vendor: 'MiniMax',
    kind: 'video',
    params: '33B',
    mode: 'T2V / I2V / 音频',
    precision: 'pruned w6a8 + Turbo 8-step LoRA',
    distilled: true,
    totalGB: 34.5,
    minVramGB: 8,
    recommendedVramGB: 16,
    repo: 'Comfy-Org/MiniMax-H3',
    license: 'MiniMax H3 社区许可',
    homepage: 'https://huggingface.co/lightx2v/Minimax-h3-Turbo',
    tags: ['8 步蒸馏', '低显存', '原生音频'],
    note: 'H3 Turbo 8-step + w6a8 剪枝，约 34GB；8GB 显存可跑低分辨率，速度比基线快约 4 倍。',
    components: [
      c('Comfy-Org/MiniMax-H3', 'diffusion_models/minimax_h3_fl2va_pruned_w6a8.safetensors', 'diffusion_models', 14.89, 'FL2VA w6a8'),
      c('Comfy-Org/MiniMax-H3', 'text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', 'text_encoders', 14.61, 'Qwen3-VL 32B 编码器'),
      c('Comfy-Org/MiniMax-H3', 'vae/minimax_h3_video_vae_int8_convrot.safetensors', 'vae', 2.62, '视频 VAE'),
      c('Comfy-Org/MiniMax-H3', 'vae/minimax_h3_audio_vae_fp32.safetensors', 'vae', 0.56, '音频 VAE'),
      c('Comfy-Org/MiniMax-H3', 'loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors', 'loras', 1.82, 'Turbo 8-step LoRA'),
    ],
  },
  {
    id: 'minimax-h3-ref2va-turbo',
    name: 'MiniMax H3 Ref2VA Turbo 蒸馏版',
    vendor: 'MiniMax',
    kind: 'video',
    params: '33B',
    mode: '参考图生视频 / 音频',
    precision: 'pruned int8 + Ref2V Turbo LoRA',
    distilled: true,
    totalGB: 39.14,
    minVramGB: 12,
    recommendedVramGB: 24,
    repo: 'Comfy-Org/MiniMax-H3',
    license: 'MiniMax H3 社区许可',
    homepage: 'https://huggingface.co/Comfy-Org/MiniMax-H3',
    tags: ['参考生视频', '4 步蒸馏', '角色一致'],
    note: 'H3 Ref2VA + ref2v turbo 4-step LoRA，约 39GB；适合角色一致性短片，12GB 显存起步。',
    components: [
      c('Comfy-Org/MiniMax-H3', 'diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors', 'diffusion_models', 19.53, 'Ref2VA 主模型'),
      c('Comfy-Org/MiniMax-H3', 'text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', 'text_encoders', 14.61, 'Qwen3-VL 32B 编码器'),
      c('Comfy-Org/MiniMax-H3', 'vae/minimax_h3_video_vae_int8_convrot.safetensors', 'vae', 2.62, '视频 VAE'),
      c('Comfy-Org/MiniMax-H3', 'vae/minimax_h3_audio_vae_fp32.safetensors', 'vae', 0.56, '音频 VAE'),
      c('Comfy-Org/MiniMax-H3', 'loras/minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors', 'loras', 1.82, 'Ref2V Turbo LoRA'),
    ],
  },

  // ---------- 2026-12：sd.cpp 新增架构（HunyuanVideo 1.5 / Ming-Image / SenseNova） ----------
  // 运行时升级到 sd.cpp master-1232 后，下面这些架构由自带 sd-cli 直接加载，不依赖 ComfyUI。
  {
    id: 'sensenova-u1.6-8b-int8',
    name: 'SenseNova U1.6 Lite 8B（int8 单文件）',
    vendor: 'SenseNova',
    kind: 'image',
    params: '8B MoT',
    mode: 'T2I / 原生 4K',
    precision: 'INT8 ConvRot W8A8',
    distilled: false,
    totalGB: 18.42,
    minVramGB: 24,
    recommendedVramGB: 32,
    repo: 'Comfy-Org/SenseNova-U1',
    license: 'Apache-2.0',
    homepage: 'https://huggingface.co/sensenova/SenseNova-U1.5-8B-MoT',
    tags: ['统一理解生成', '信息图/海报', '8 步 LoRA', 'sd.cpp 自带引擎'],
    note: '商汤 U1 Lite 系列 8B 统一模型，单文件 int8 约 17.6GB；擅长中文信息图、海报排版。sd.cpp 2026-12 起支持 SenseNova U1 架构，本次用单文件 --model 实验加载；正式 U1.5 是 8 个 shard 的 35GB 目录，插件当前按单文件归档。',
    components: [
      c('Comfy-Org/SenseNova-U1', 'checkpoints/sensenova_u1.6_8b_mot_int8_convrot.safetensors', 'checkpoints', 17.6, 'U1.6 8B 主模型 int8'),
      c('Comfy-Org/SenseNova-U1', 'loras/sensenova_u1.6_8b_mot_8step_lora_bf16.safetensors', 'loras', 0.815, '8 步加速 LoRA', { optional: true }),
    ],
  },
  {
    id: 'ming-image-0.2-design-int8',
    name: 'Ming-Image 0.2 Design（int8）',
    vendor: 'Ming',
    kind: 'image',
    params: '6B DiT',
    mode: 'T2I / 海报设计 / 透明背景',
    precision: 'INT8 ConvRot',
    distilled: false,
    totalGB: 25.94,
    minVramGB: 16,
    recommendedVramGB: 24,
    repo: 'Comfy-Org/Ming-Image',
    license: 'MIT',
    homepage: 'https://huggingface.co/inclusionAI/Ming-Image-0.2-Design',
    tags: ['2048×2048', 'RGBA 透明底', '中文排版', 'sd.cpp 自带引擎'],
    note: '蚂蚁 inclusionAI 的 6B DiT 设计模型，原生 2048×2048，支持 RGBA 透明背景。sd.cpp 已实现 Ming-Image 加载器（官方文档按 0.1 写），0.2 需要 tokenizer.json + Ling mini 文本编码器，属于实验档；失败会明确报 sd-cli 退出码。',
    components: [
      c('Comfy-Org/Ming-Image', 'ming_image_0.2_design_int8_convrot.safetensors', 'diffusion_models', 6.18, 'Design 主模型 int8'),
      c('Comfy-Org/Ming-Image', 'ming_image_0.2_ling_mini_2.0_int8_convrot.safetensors', 'text_encoders', 19.51, 'Ling mini 文本编码器'),
      c('Comfy-Org/Ming-Image', 'ming_image_vae_bf16.safetensors', 'vae', 0.25, 'Ming VAE'),
      c('inclusionAI/Ming-Image-0.2-Design', 'mllm/tokenizer.json', 'tokenizers', 0.001, 'Ling tokenizer'),
    ],
  },
  {
    id: 'hunyuanvideo-1.5-720p-t2v',
    name: 'HunyuanVideo 1.5 720p T2V',
    vendor: 'Tencent',
    kind: 'video',
    params: '8.3B',
    mode: 'T2V',
    precision: 'fp16',
    distilled: false,
    totalGB: 27.19,
    minVramGB: 14,
    recommendedVramGB: 24,
    repo: 'Comfy-Org/HunyuanVideo_1.5_repackaged',
    license: 'Tencent Hunyuan Community',
    homepage: 'https://huggingface.co/tencent/HunyuanVideo-1.5',
    tags: ['8.3B 轻量', '720p/121 帧', '中英文字幕', 'sd.cpp 自带引擎'],
    note: '腾讯 8.3B 轻量视频模型，720p、121 帧约 5 秒；SSTA 稀疏注意力比 FlashAttention-3 快约 1.87×。sd.cpp 2026-12 起原生支持 T2V/I2V，14GB 显存可 offload。',
    components: [
      c('Comfy-Org/HunyuanVideo_1.5_repackaged', 'split_files/diffusion_models/hunyuanvideo1.5_720p_t2v_fp16.safetensors', 'diffusion_models', 15.51, '720p T2V 主模型'),
      c('Comfy-Org/HunyuanVideo_1.5_repackaged', 'split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors', 'text_encoders', 8.74, 'Qwen2.5-VL 7B 编码器'),
      c('Comfy-Org/HunyuanVideo_1.5_repackaged', 'split_files/text_encoders/byt5_small_glyphxl_fp16.safetensors', 'text_encoders', 0.418, 'ByT5 字形编码器'),
      c('Comfy-Org/HunyuanVideo_1.5_repackaged', 'split_files/vae/hunyuanvideo15_vae_fp16.safetensors', 'vae', 2.52, '3D 因果 VAE'),
    ],
  },
  {
    id: 'hunyuanvideo-1.5-720p-i2v',
    name: 'HunyuanVideo 1.5 720p I2V',
    vendor: 'Tencent',
    kind: 'video',
    params: '8.3B',
    mode: 'I2V',
    precision: 'fp16',
    distilled: false,
    totalGB: 28.05,
    minVramGB: 14,
    recommendedVramGB: 24,
    repo: 'Comfy-Org/HunyuanVideo_1.5_repackaged',
    license: 'Tencent Hunyuan Community',
    homepage: 'https://huggingface.co/tencent/HunyuanVideo-1.5',
    tags: ['首帧生视频', '高图视一致性', '720p/121 帧', 'sd.cpp 自带引擎'],
    note: 'HunyuanVideo 1.5 图生视频档，额外需要 SigCLIP 视觉编码器；严格保持输入图色调与人物外形。sd.cpp 通过 -i 首帧接入，14GB 显存可 offload。',
    components: [
      c('Comfy-Org/HunyuanVideo_1.5_repackaged', 'split_files/diffusion_models/hunyuanvideo1.5_720p_i2v_fp16.safetensors', 'diffusion_models', 15.51, '720p I2V 主模型'),
      c('Comfy-Org/HunyuanVideo_1.5_repackaged', 'split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors', 'text_encoders', 8.74, 'Qwen2.5-VL 7B 编码器'),
      c('Comfy-Org/HunyuanVideo_1.5_repackaged', 'split_files/text_encoders/byt5_small_glyphxl_fp16.safetensors', 'text_encoders', 0.418, 'ByT5 字形编码器'),
      c('Comfy-Org/HunyuanVideo_1.5_repackaged', 'split_files/vae/hunyuanvideo15_vae_fp16.safetensors', 'vae', 2.52, '3D 因果 VAE'),
      c('Comfy-Org/HunyuanVideo_1.5_repackaged', 'split_files/clip_vision/sigclip_vision_patch14_384.safetensors', 'clip_vision', 0.86, 'SigCLIP 视觉编码器'),
    ],
  },
  {
    id: 'longcat-video-ti2v-fp8',
    name: 'LongCat-Video TI2V 13.6B（fp8）',
    vendor: 'Meituan',
    kind: 'video',
    params: '13.6B',
    mode: 'T2V / I2V / 视频续写',
    precision: 'fp8_e4m3fn + distill LoRA',
    distilled: true,
    totalGB: 23.27,
    minVramGB: 12,
    recommendedVramGB: 24,
    repo: 'Kijai/LongCat-Video_comfy',
    license: 'MIT',
    homepage: 'https://huggingface.co/Kijai/LongCat-Video_comfy',
    runnable: false,
    tags: ['13.6B', '720p/30fps', '分钟级续写', '仅下载归档'],
    note: '美团 LongCat-Video 统一 T2V/I2V/续写模型，13.6B，720p 30fps；fp8 主模型 + Wan2.1 VAE/UMT5 + 蒸馏 LoRA 约 23GB。sd.cpp 目前只支持 LongCat-Image，尚未支持 LongCat-Video 视频架构，因此本档只做下载归档，不冒充可运行。',
    components: [
      c('Kijai/LongCat-Video_comfy', 'LongCat_TI2V_comfy_fp8_e4m3fn_scaled_KJ.safetensors', 'diffusion_models', 15.5, 'LongCat TI2V fp8'),
      c('Comfy-Org/Wan_2.1_ComfyUI_repackaged', 'split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors', 'text_encoders', 6.27, 'UMT5 文本编码器'),
      c('Comfy-Org/Wan_2.1_ComfyUI_repackaged', 'split_files/vae/wan_2.1_vae.safetensors', 'vae', 0.242, 'Wan 2.1 VAE'),
      c('Kijai/LongCat-Video_comfy', 'LongCat_distill_lora_alpha64_bf16.safetensors', 'loras', 1.26, '蒸馏 LoRA'),
    ],
  },
  {
    id: 'longcat-video-avatar-1.6',
    name: 'LongCat-Video Avatar 1.6',
    vendor: 'Meituan',
    kind: 'video',
    params: '13.6B',
    mode: '音频驱动数字人',
    precision: 'int8 ConvRot + DMD LoRA',
    distilled: true,
    totalGB: 24.04,
    minVramGB: 12,
    recommendedVramGB: 24,
    repo: 'Comfy-Org/LongCat-Video-Avatar',
    license: 'MIT',
    homepage: 'https://huggingface.co/Comfy-Org/LongCat-Video-Avatar',
    runnable: false,
    tags: ['数字人', '口型同步', '8 步 DMD', '仅下载归档'],
    note: '美团音频驱动数字人 1.6，int8 主模型约 14.9GB，配 DMD 8 步 LoRA、Whisper 音频编码器和 Wan2.1 VAE。sd.cpp 暂未实现 LongCat-Video/Avatar 视频推理，本档只做下载归档。',
    components: [
      c('Comfy-Org/LongCat-Video-Avatar', 'diffusion_models/longcat-avatar-1.6_int8_convrot.safetensors', 'diffusion_models', 14.9, 'Avatar 1.6 主模型'),
      c('Comfy-Org/LongCat-Video-Avatar', 'loras/longcat-avatar-1.6_dmd_lora_rank128_bf16.safetensors', 'loras', 1.2, 'DMD 加速 LoRA'),
      c('Comfy-Org/LongCat-Video-Avatar', 'loras/longcat-avatar-1.6_opsd_lora_rank128_bf16.safetensors', 'loras', 1.2, 'OPSD LoRA'),
      c('Comfy-Org/LongCat-Video-Avatar', 'text_encoders/umt5_xxl_int8_convrot.safetensors', 'text_encoders', 5.3, 'UMT5 文本编码器'),
      c('Comfy-Org/LongCat-Video-Avatar', 'audio_encoders/whisper_large_v3_encoder_fp16.safetensors', 'audio_encoders', 1.2, 'Whisper 音频编码器'),
      c('Comfy-Org/LongCat-Video-Avatar', 'vae/wan_2.1_vae.safetensors', 'vae', 0.242, 'Wan 2.1 VAE'),
    ],
  },
];

export function findMediaFamily(id) {
  return MEDIA_FAMILIES.find((x) => x.id === id) || null;
}

/**
 * 输入能力：不同视频架构对“以图生视频”的语义不一样，不能一律塞 -i。
 * - first：单张首帧（Wan 2.2 TI2V 5B / Wan 2.2 I2V）
 * - first-last：首帧 + 尾帧（MiniMax H3 FL2VA 系列）
 * - reference：参考图（MiniMax H3 Ref2VA）
 * - reference-video：参考视频 + 角色图（Wan 2.2 Animate）
 * - none：纯文生视频
 * 图片模型统一走 init image（-i + --strength），这里返回 image。
 */
export function mediaInputMode(family) {
  const id = typeof family === 'string' ? family : family && family.id;
  if (!id) return 'none';
  if (id.startsWith('qwen-image') || id === 'sd-turbo-5.2g') return 'image';
  if (id === 'wan2.2-ti2v-5b' || id === 'wan2.2-i2v-14b-q4km') return 'first';
  if (id === 'minimax-h3-fl2va-pruned-int8' || id === 'minimax-h3-turbo-8step') return 'first-last';
  if (id === 'minimax-h3-ref2va-turbo') return 'reference';
  if (id === 'wan2.2-animate-14b') return 'reference-video';
  // HunyuanVideo 1.5 I2V / LongCat TI2V 都吃首帧。
  if (id === 'hunyuanvideo-1.5-720p-i2v' || id === 'longcat-video-ti2v-fp8' || id === 'longcat-video-avatar-1.6') return 'first';
  return 'none';
}

/** 已蒸馏/带 4-step LoRA 的档位用更少步数，这是当前最快的真实推理路径。 */
export function mediaDefaultSteps(family) {
  const id = typeof family === 'string' ? family : family && family.id;
  if (!id) return 4;
  if (id === 'sd-turbo-5.2g') return 4;
  if (id === 'animatediff-sd15-v2') return 12;
  if (id === 'qwen-image-2.1-turbo-8step' || id === 'qwen-image-2.1-lightning-8step') return 8;
  if (id.startsWith('qwen-image')) return 20;
  if (id === 'sensenova-u1.6-8b-int8') return 50;
  if (id === 'ming-image-0.2-design-int8') return 12;
  if (id === 'hunyuanvideo-1.5-720p-t2v' || id === 'hunyuanvideo-1.5-720p-i2v') return 30;
  if (id === 'longcat-video-ti2v-fp8' || id === 'longcat-video-avatar-1.6') return 8;
  if (id === 'minimax-h3-turbo-8step') return 8;
  if (id === 'minimax-h3-ref2va-turbo') return 4;
  if (id.includes('4step') || id.includes('4-step') || id.includes('i2v-14b-q4km')) return 4;
  if (id === 'minimax-h3-fl2va-pruned-int8') return 20;
  return 20;
}

/** 视频默认时长按架构取：H3 原生 24fps，Wan 走 16fps，避免所有模型都硬塞 24 帧 8fps。 */
export function mediaDefaultFrames(family) {
  const id = typeof family === 'string' ? family : family && family.id;
  // H3 的帧数需要满足 (N-5) % 17 == 0；22 帧是 24fps 下最短的合法档位。
  if (id && id.includes('minimax-h3')) return 22;
  // HunyuanVideo 1.5 / LongCat 官方模板都是 121 帧（5 秒 / 4 秒左右）。
  if (id && (id.startsWith('hunyuanvideo-1.5') || id.startsWith('longcat-video'))) return 121;
  return 16;
}

export function mediaDefaultFps(family) {
  const id = typeof family === 'string' ? family : family && family.id;
  if (id && id.includes('minimax-h3')) return 24;
  if (id && id.startsWith('hunyuanvideo-1.5')) return 24;
  if (id && id.startsWith('longcat-video')) return 30;
  return 16;
}

export function mediaTags() {
  const map = {};
  for (const f of MEDIA_FAMILIES) {
    map[f.vendor] = map[f.vendor] || [];
    map[f.vendor].push(f);
  }
  return map;
}
