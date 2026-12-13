// 内置玩法：一段试过效果的提示词模板 + 几个可填的空。
// 不依赖社区或网络；图片 21 个、视频 19 个，共 40 个，可以搜索、按类别筛选、一键套用。
// 模板只作为生图/生视频提示词使用：客户端会把它填进提示词框，模型不会把它当指令执行。

export const RECIPE_CATEGORIES = [
  { id: 'poster', name: '海报', color: '#3b6cf6' },
  { id: 'product', name: '产品', color: '#0b9a8a' },
  { id: 'photo', name: '照片改造', color: '#d0733a' },
  { id: 'illustration', name: '插画', color: '#8b5cf6' },
  { id: '3d', name: '3D / 手办', color: '#c2418d' },
  { id: 'knowledge', name: '知识图解', color: '#0e7490' },
  { id: 'comic', name: '漫画', color: '#b45309' },
  { id: 'motion', name: '动图 / 视频', color: '#4f46e5' },
];

const image = (id, title, category, description, slots, prompt, size = '1024x1024') => ({
  id, title, category, kind: 'image', description, slots, prompt, size,
});
const video = (id, title, category, description, slots, prompt, seconds = 5, size = '1280x720') => ({
  id, title, category, kind: 'video', description, slots, prompt, seconds, size,
});
const slot = (key, label, value, hint = '') => ({ key, label, default: value, hint });

export const MEDIA_RECIPES = [
  // ---------- 图片 21 ----------
  image('poster-lighthouse', '夜航灯塔海报', 'poster',
    '深蓝夜空、灯塔光束和一句标题，适合发布会或品牌主视觉。',
    [slot('title', '标题', 'NIGHT SHIFT'), slot('subject', '主体', '海边灯塔'), slot('palette', '主色', '深蓝与暖黄')],
    '极简扁平风海报，{{palette}}，画面主体是{{subject}}，远处海面有细微波纹；标题「{{title}}」使用粗体无衬线字，留出大面积负空间，印刷级构图，无多余文字。'),

  image('poster-product', '产品悬浮海报', 'poster',
    '把产品放在纯净背景里，用一束侧光做出高级感。',
    [slot('product', '产品', '银色保温杯'), slot('color', '背景色', '浅灰水泥'), slot('title', '标题', 'KEEP IT HOT')],
    '高端产品海报，{{product}}悬浮在{{color}}背景中央，左侧柔光、右侧深阴影，金属高光清晰，底部留白，标题「{{title}}」小号排版，商业摄影质感。'),

  image('poster-geometry', '几何构成海报', 'poster',
    '圆形、方块和一条斜线，做出瑞士国际主义风格。',
    [slot('subject', '主题词', 'GROW'), slot('colors', '配色', '米白、朱红、墨黑'), slot('shape', '主形状', '一个巨大的圆')],
    '瑞士国际主义风格海报，{{colors}}，画面以{{shape}}为核心，斜切构图，粗体主题词「{{subject}}」垂直排布，纸张颗粒，极简。'),

  image('photo-sticker', '照片变贴纸', 'photo',
    '把人物或宠物从照片里变成白边贴纸。',
    [slot('subject', '主体', '一只橘猫'), slot('pose', '动作', '歪头看镜头'), slot('style', '贴纸风格', '粗白边、轻微阴影')],
    '把{{subject}}做成{{style}}的贴纸，主体{{pose}}，保留真实毛发/材质细节，纯色背景，轮廓干净，像聊天表情包一样可爱。'),

  image('photo-film', '复古胶片写真', 'photo',
    '给普通照片加上胶片颗粒、偏色和漏光。',
    [slot('subject', '人物/景物', '窗边喝咖啡的人'), slot('light', '光线', '午后逆光'), slot('tone', '色调', '暖棕、轻微青绿')],
    '{{subject}}，{{light}}，{{tone}}，35mm 胶片质感，细颗粒，边缘轻微漏光，肤色自然，构图松弛，像旧杂志内页。'),

  image('photo-double', '双重曝光人像', 'photo',
    '人物剪影与城市/森林叠化，适合情绪海报。',
    [slot('person', '人物', '侧脸女性'), slot('scene', '叠化场景', '雨夜霓虹街道'), slot('mood', '情绪', '安静、疏离')],
    '双重曝光人像，{{person}}的侧脸与{{scene}}叠化，{{mood}}，低饱和蓝紫，轮廓光，胶片颗粒，留白。'),

  image('illustration-watercolor', '水彩旅行手账', 'illustration',
    '一张有水彩晕染和手写标注的旅行页。',
    [slot('place', '地点', '京都鸭川'), slot('season', '季节', '初秋'), slot('note', '手写标注', '河边散步')],
    '水彩旅行手账插画，{{place}}的{{season}}，淡彩晕染、纸纹、手写标注「{{note}}」，边角有小草图，温暖克制。'),

  image('illustration-cyber', '赛博朋克街景', 'illustration',
    '潮湿街道、霓虹招牌和一个人的背影。',
    [slot('city', '城市', '重庆洪崖洞'), slot('neon', '霓虹色', '品红与青蓝'), slot('figure', '人物', '撑伞的背影')],
    '赛博朋克插画，{{city}}的雨夜街道，{{neon}}霓虹反光，{{figure}}站在画面下方，空气透视，电影宽银幕构图，细节丰富。'),

  image('illustration-ink', '国风山水', 'illustration',
    '水墨、留白和一枚红色印章。',
    [slot('mountain', '山景', '云雾中的群山'), slot('accent', '点缀', '一叶小舟'), slot('seal', '印章文字', '山高水长')],
    '新中式水墨画，{{mountain}}，{{accent}}，大面积留白，墨色由浓到淡，右下角朱红印章「{{seal}}」，宣纸质感。'),

  image('illustration-pixel', '像素游戏场景', 'illustration',
    '16-bit 像素风的房间或街角。',
    [slot('scene', '场景', '深夜便利店'), slot('palette', '色板', '青蓝、橙黄、暗紫'), slot('detail', '关键物件', '门口的自贩机')],
    '16-bit 像素艺术，{{scene}}，{{palette}}，{{detail}}，等轴视角，硬边像素，轻微 CRT 扫描线，游戏场景。'),

  image('illustration-vapor', '蒸汽波封面', 'illustration',
    '粉色落日、网格和一段英文标题。',
    [slot('title', '标题', 'DREAM LOOP'), slot('subject', '主体', '一座棕榈树雕像'), slot('palette', '配色', '粉紫、青蓝')],
    '蒸汽波风格，{{palette}}，{{subject}}置于画面中央，落日渐变背景，透视网格地面，标题「{{title}}」带轻微故障错位，90 年代印刷感。'),

  image('illustration-line', '线稿上色', 'illustration',
    '把线稿变成干净的平涂插画。',
    [slot('line', '线稿内容', '一个戴帽子的女孩'), slot('palette', '上色方案', '奶油黄、鼠尾草绿'), slot('style', '风格', '日系平涂')],
    '把{{line}}的线稿做成{{style}}上色，{{palette}}，干净色块、少量阴影，线条保留，背景留白。'),

  image('product-food', '美食摄影', 'product',
    '俯拍或 45° 的食物特写，有蒸汽和质感。',
    [slot('food', '食物', '一碗热汤面'), slot('prop', '道具', '木桌、筷子、粗陶碗'), slot('light', '光线', '窗边侧逆光')],
    '美食摄影，{{food}}，{{prop}}，{{light}}，热气可见，汤面/油脂有高光，浅景深，暖色调，真实食物质感。'),

  image('product-cosmetic', '美妆产品图', 'product',
    '护肤品或香水在花影/水波里。',
    [slot('product', '产品', '透明香水瓶'), slot('backdrop', '背景', '浅粉花瓣与水波'), slot('light', '光线', '柔和背光')],
    '高端美妆产品图，{{product}}置于{{backdrop}}中，{{light}}，玻璃折射清晰，颜色干净，留白，广告级质感。'),

  image('product-tech', '科技产品爆炸图', 'product',
    '把设备拆成零件悬浮排列。',
    [slot('product', '产品', '无线耳机'), slot('parts', '零件', '耳塞、电池、芯片、充电盒'), slot('background', '背景', '深灰渐变')],
    '科技产品爆炸图，{{product}}拆解为{{parts}}，零件沿中轴悬浮排列，{{background}}背景，蓝色轮廓光，工业设计说明图，标注线可选。'),

  image('portrait-avatar', '宠物头像', 'photo',
    '给宠物做一张圆角头像。',
    [slot('pet', '宠物', '一只柴犬'), slot('expression', '表情', '眯眼笑'), slot('background', '背景', '奶油色纯色')],
    '宠物头像，{{pet}}，{{expression}}，{{background}}背景，正面视角，毛发清晰，柔和棚拍光，正方形构图，适合做头像。'),

  image('portrait-badge', '个人徽章', '3d',
    '把名字和职业做成金属徽章。',
    [slot('name', '名字', 'HYY'), slot('role', '职业/标签', 'BUILDER'), slot('metal', '材质', '磨砂银与深蓝珐琅')],
    '金属徽章设计，{{metal}}，外圈齿轮纹理，中央浮雕字母「{{name}}」，下方小字「{{role}}」，深色背景，产品渲染，边缘高光。'),

  image('3d-figure', '照片变手办', '3d',
    '把人物/角色做成盲盒手办。',
    [slot('subject', '角色', '穿风衣的侦探'), slot('pose', '姿势', '一手插兜、一手拿放大镜'), slot('base', '底座', '圆形城市剪影底座')],
    '把{{subject}}做成精致 3D 盲盒手办，{{pose}}，站在{{base}}上，PVC 材质，柔和棚拍光，轻微景深，收藏玩具质感。'),

  image('knowledge-infographic', '知识信息图', 'knowledge',
    '把一个概念拆成 4 个要点。',
    [slot('topic', '主题', '为什么天空是蓝色'), slot('points', '四个要点', '阳光、散射、波长、眼睛'), slot('style', '风格', '扁平信息图')],
    '{{style}}，主题「{{topic}}」，拆成四个带编号的要点：{{points}}，每个要点配一个小图标，米白背景，深蓝与橙色强调，中文标注清晰。'),

  image('comic-panel', '四格漫画', 'comic',
    '一个起承转合的四格小故事。',
    [slot('hero', '主角', '一只戴眼镜的猫'), slot('problem', '冲突', '咖啡洒了'), slot('twist', '反转', '它用尾巴擦干净')],
    '四格漫画，主角是{{hero}}，故事从{{problem}}开始，结尾{{twist}}，黑白线稿加一色点缀，分镜清晰，对白气泡简短，幽默。'),

  image('comic-xhs', '小红书封面', 'poster',
    '竖版封面，醒目大字和一张主图。',
    [slot('title', '标题', '3 个让桌面变干净的办法'), slot('image', '主图', '清爽的木质桌面'), slot('accent', '强调色', '奶油黄与深棕')],
    '小红书竖版封面，{{accent}}，主图是{{image}}，上方大号标题「{{title}}」，手写体副标题，留白，清爽排版，3:4。',
    '1024x1536'),

  // ---------- 视频 20 ----------
  video('video-product-spin', '产品 360° 展示', 'product',
    '产品在转台上缓慢旋转，棚拍光。',
    [slot('product', '产品', '白色无线耳机'), slot('background', '背景', '浅灰无缝背景')],
    '{{product}}放在{{background}}的转台上缓慢旋转 360°，柔和棚拍光，镜头固定，产品始终居中，商业广告质感。', 5),

  video('video-camera-push', '镜头缓慢推近', 'motion',
    '从环境推到主体，适合开场。',
    [slot('subject', '主体', '窗边的一杯咖啡'), slot('scene', '环境', '清晨安静的厨房'), slot('mood', '氛围', '温暖、安静')],
    '{{scene}}，镜头从全景缓慢推近到{{subject}}，{{mood}}，自然光，轻微手持感，电影感景深。', 5),

  video('video-cloud-sea', '云海日出', 'motion',
    '云层流动，太阳从山脊后升起。',
    [slot('place', '地点', '黄山山脊'), slot('color', '色调', '金橙与淡紫')],
    '{{place}}的云海日出，{{color}}，云层缓慢流动，太阳从山脊后升起，镜头固定广角，延时摄影质感。', 6),

  video('video-neon-rain', '霓虹雨夜', 'motion',
    '雨丝和霓虹反光，人物撑伞走过。',
    [slot('city', '城市', '东京小巷'), slot('figure', '人物', '撑透明伞的人'), slot('neon', '霓虹色', '青蓝与品红')],
    '{{city}}雨夜，{{neon}}霓虹倒影，{{figure}}从画面右侧缓慢走过，雨丝可见，镜头低角度跟拍，赛博朋克电影感。', 6),

  video('video-cat-tail', '猫咪尾巴摆动', 'motion',
    '让一张猫咪照片动起来。',
    [slot('cat', '猫咪', '窗边的橘猫'), slot('action', '动作', '尾巴轻轻摆动、眨眼')],
    '{{cat}}，{{action}}，镜头固定，背景轻微虚化，动作自然循环，适合做表情动图。', 4),

  video('video-lookback', '人物回眸', 'motion',
    '人物从背对镜头到回头。',
    [slot('person', '人物', '穿风衣的女性'), slot('scene', '场景', '傍晚的桥上'), slot('mood', '情绪', '克制、怀旧')],
    '{{person}}站在{{scene}}，背对镜头，缓慢回头看向镜头，{{mood}}，风吹动衣角，浅景深，慢动作。', 5),

  video('video-coffee-pour', '咖啡倒入', 'product',
    '咖啡液倒入杯中，油脂翻涌。',
    [slot('cup', '杯子', '透明玻璃杯'), slot('scene', '桌面', '深色木桌'), slot('detail', '细节', '冰块与奶泡')],
    '微距镜头，{{cup}}放在{{scene}}上，咖啡液缓慢倒入，{{detail}}，液体翻涌和热气可见，暖色侧光，慢动作。', 4),

  video('video-explode', '产品爆炸解体', 'product',
    '产品零件向外展开再合回。',
    [slot('product', '产品', '机械手表'), slot('parts', '零件', '齿轮、表盘、指针'), slot('background', '背景', '深灰棚拍')],
    '{{product}}在{{background}}中爆炸解体，{{parts}}向外悬浮展开，停顿后缓慢合回，蓝色轮廓光，3D 产品动画。', 5),

  video('video-type', '文字动画', 'motion',
    '标题逐字出现，背景有轻微运动。',
    [slot('text', '文字', 'MOVE SLOWLY'), slot('background', '背景', '流动的液态金属'), slot('color', '颜色', '银白与深蓝')],
    '{{background}}背景，标题「{{text}}」逐字出现，{{color}}，字体有轻微金属反光，镜头缓慢横移，极简动态海报。', 5),

  video('video-water', '水波纹', 'motion',
    '水面泛起同心圆，光影晃动。',
    [slot('surface', '水面', '泳池的蓝色水面'), slot('light', '光线', '午后阳光'), slot('color', '色调', '青绿与金色')],
    '{{surface}}，{{light}}，{{color}}，水滴落下形成同心波纹，光斑在水底晃动，镜头俯拍，舒缓循环。', 5),

  video('video-season', '季节变换', 'motion',
    '同一机位从春夏到秋冬。',
    [slot('scene', '场景', '湖边的小木屋'), slot('style', '风格', '唯美写实')],
    '{{scene}}，同一机位，{{style}}，从春天新绿到夏天繁茂、秋天金黄、冬天覆雪，季节渐变，光线随之变化，延时摄影。', 8),

  video('video-space', '太空漫游', 'motion',
    '星云、行星和缓慢推进的镜头。',
    [slot('planet', '行星', '带环的蓝色行星'), slot('nebula', '星云', '紫红色星云'), slot('ship', '前景', '一艘小飞船')],
    '{{nebula}}深处，{{planet}}缓慢转动，{{ship}}从画面前景掠过，镜头缓慢推进，星尘漂浮，科幻电影质感。', 6),

  video('video-pet-run', '宠物奔跑', 'motion',
    '宠物朝镜头跑来，毛发和耳朵摆动。',
    [slot('pet', '宠物', '一只金毛'), slot('scene', '场景', '夕阳下的草地'), slot('action', '动作', '朝镜头跑来')],
    '{{pet}}在{{scene}}中{{action}}，毛发和耳朵随动作摆动，镜头低角度后退跟拍，夕阳逆光，慢动作。', 5),

  video('video-city-tilt', '城市移轴', 'motion',
    '高楼、车流和移轴微缩感。',
    [slot('city', '城市', '上海陆家嘴'), slot('time', '时间', '蓝调时刻'), slot('traffic', '车流', '车灯拉出光轨')],
    '{{city}}的{{time}}，{{traffic}}，移轴摄影让建筑像微缩模型，镜头缓慢上升，冷暖对比，城市夜景。', 6),

  video('video-cloth', '布料飘动', 'motion',
    '丝绸或衣角在风里缓慢起伏。',
    [slot('fabric', '布料', '红色丝绸'), slot('scene', '场景', '空旷的沙漠'), slot('light', '光线', '日落侧光')],
    '{{scene}}中，{{fabric}}在风中缓慢飘动，{{light}}，布料纹理清晰，镜头特写，慢动作，广告质感。', 5),

  video('video-food-steam', '食物热气', 'product',
    '汤面热气升腾，镜头缓慢环绕。',
    [slot('food', '食物', '一碗牛肉面'), slot('prop', '道具', '粗陶碗与木筷'), slot('light', '光线', '窗边侧光')],
    '{{food}}，{{prop}}，{{light}}，热气缓慢升腾，镜头围绕碗缓慢环绕，浅景深，暖色调，美食广告。', 5),

  video('video-portrait-wind', '风吹发丝', 'motion',
    '人物特写，发丝和衣领被风轻轻吹动。',
    [slot('person', '人物', '短发女性'), slot('scene', '场景', '海边'), slot('mood', '情绪', '平静、自由')],
    '{{person}}在{{scene}}的特写，{{mood}}，海风轻轻吹动发丝和衣领，镜头固定，浅景深，自然光，慢动作。', 4),

  video('video-ink', '水墨扩散', 'motion',
    '墨滴落入水中，慢慢晕开成山形。',
    [slot('color', '墨色', '墨黑与靛青'), slot('shape', '最终形状', '一座山峰'), slot('background', '背景', '米白宣纸')],
    '{{color}}墨滴落入水中，缓慢晕开成{{shape}}，{{background}}背景，镜头俯拍，水墨扩散，诗意留白。', 6),

  video('video-abstract', '液态金属抽象', 'motion',
    '抽象形状流动、融合、分裂。',
    [slot('color', '颜色', '银蓝与紫'), slot('shape', '形状', '球体与流线'), slot('mood', '氛围', '未来、冷静')],
    '{{color}}液态金属{{shape}}缓慢流动、融合、分裂，{{mood}}，黑色背景，棚拍反射，抽象 3D 动画，循环。', 6),
];

export function recipeList() {
  return MEDIA_RECIPES.map((r) => ({
    ...r,
    categoryName: (RECIPE_CATEGORIES.find((c) => c.id === r.category) || {}).name || r.category,
  }));
}

export function recipeById(id) {
  return MEDIA_RECIPES.find((r) => r.id === String(id || '')) || null;
}

export function renderRecipe(recipe, slots = {}) {
  if (!recipe || !recipe.prompt) throw new Error('玩法不存在');
  const values = {};
  for (const s of recipe.slots || []) {
    const v = String(slots[s.key] == null || slots[s.key] === '' ? s.default : slots[s.key]).trim();
    values[s.key] = v || s.default;
  }
  let prompt = recipe.prompt;
  for (const [key, value] of Object.entries(values)) {
    prompt = prompt.split('{{' + key + '}}').join(value);
  }
  if (/{{[^}]+}}/.test(prompt)) throw new Error('还有没填的空：' + prompt.match(/{{[^}]+}}/g).join('、'));
  return { prompt, values, recipe };
}

/** 自检：模板 id 唯一、至少两个空、每个空都有默认值、提示词里的占位符都能被填上。 */
export function validateRecipes(list = MEDIA_RECIPES) {
  const ids = new Set();
  const problems = [];
  for (const r of list) {
    if (!r.id || ids.has(r.id)) problems.push('id 重复或为空：' + r.id);
    ids.add(r.id);
    if (!['image', 'video'].includes(r.kind)) problems.push(r.id + ' kind 不对');
    if (!r.title || !r.prompt) problems.push(r.id + ' 缺标题或提示词');
    if (!Array.isArray(r.slots) || r.slots.length < 2) problems.push(r.id + ' 少于两个空');
    const keys = new Set();
    for (const s of r.slots || []) {
      if (!s.key || keys.has(s.key)) problems.push(r.id + ' 空 key 重复');
      keys.add(s.key);
      if (!s.label || !s.default) problems.push(r.id + ' 空缺标签或默认值');
    }
    const used = [...String(r.prompt).matchAll(/{{([^}]+)}}/g)].map((m) => m[1]);
    for (const key of used) if (!keys.has(key)) problems.push(r.id + ' 提示词占位符没有对应空：' + key);
  }
  return problems;
}
