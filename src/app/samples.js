/**
 * samples.js —— 内置样例副本、题材/难度/维度字典、当前设置与当前副本
 */
import { appState } from "./state.js";
import { icon } from "./dom.js";
import { esc } from "./markup.js";

export const records = [
  {
    id: "CASE-001",
    title: "永不停歇的钟楼",
    place: "钟楼废墟",
    dimension: "现实层",
    fear: "时间与因果",
    task: "寻找遗失的钥匙",
    type: "恐怖探索",
    size: "中型副本",
    difficulty: "微恐",
    style: "中式恐怖",
    image: "/assets/covers/clocktower.webp",
    label: "钟楼档案 · 新手副本",
    intro: "这座旧钟楼每到午夜都会响起一段轻柔的旋律。陪夜班管理员找到遗失的钥匙，再沿着月光回到门厅。",
    mechanism: "钟楼每隔十三分钟会把走廊恢复原样；窗边的月光会标记通往门厅的正确方向。",
    truth: "旋律来自老钟匠留下的报时机关，他每天检查钟楼，确认晚归的人都能安全回家。",
    reward: "一把黄铜钥匙、一张手绘路线图",
    cost: "离开后，你会记得一段轻柔的钟声。",
    rules: [
      "第一声钟响时，先查看门厅的值班簿。",
      "沿着窗边有月光的楼梯下行，会回到门厅。",
      "听见熟悉的旋律时，跟着走廊里的灯光前进。",
    ],
  },
  {
    id: "CASE-052",
    title: "诱饵的校园",
    place: "荒弃校园",
    dimension: "规则层",
    fear: "信仰与仪式",
    task: "收集特殊种子",
    type: "规则怪谈",
    size: "中型副本",
    difficulty: "惊悚",
    style: "中式恐怖",
    image: "/assets/covers/school-garden.webp",
    label: "校园异闻 · 惊悚副本",
    intro: "荒废多年的校园每晚都会亮起一间教室。操场边的花圃里，长着一株从未登记过的植物。",
    mechanism: "广播会在熄灯后点名；被叫到的人必须回到自己的座位，否则整栋楼会多出一间教室。",
    truth: "花圃里埋着的不是种子，而是最后一届学生没有交上的点名册。",
    reward: "异种花籽、被涂改的点名册",
    cost: "离开校园后，你的名字仍会出现在晚自习名单里。",
    rules: [
      "晚自习开始后，不要走进仍然亮着灯的教室。",
      "操场广播点名时，不要替缺席的人回答。",
      "花圃里新长出的植物，只能在天亮前移走。",
    ],
  },
  {
    id: "CASE-063",
    title: "无尽回廊",
    place: "地下长廊",
    dimension: "镜像层",
    fear: "空间与方向",
    task: "寻找失踪居民",
    type: "解谜推理",
    size: "小型副本",
    difficulty: "困难",
    style: "克苏鲁",
    image: "/assets/covers/endless-corridor.webp",
    label: "空间异变 · 困难副本",
    intro: "地铁末班车停在一座不存在的站台。出口指示牌始终指向身后，墙上却不断出现新的门。",
    mechanism: "走廊会复制最近一次被描述的方向；说出口的路线，会成为下一段路的墙壁。",
    truth: "失踪乘客并没有离开，他们仍在每一扇被打开的门后等车。",
    reward: "一张无法对照现实的线路图、一枚旧站牌",
    cost: "回到地面后，你仍会在梦里听到报站声。",
    rules: [
      "不要沿着最近一块指示牌的方向前进。",
      "听到列车进站时，先确认轨道上是否有影子。",
      "不要打开同一侧连续出现的第三扇门。",
    ],
  },
  {
    id: "CASE-078",
    title: "血色婚仪",
    place: "废弃婚堂",
    dimension: "规则层",
    fear: "社会与制度",
    task: "调查异常生态",
    type: "规则怪谈",
    size: "大型副本",
    difficulty: "极致",
    style: "中式恐怖",
    image: "/assets/covers/blood-wedding.webp",
    label: "民俗禁仪 · 极致副本",
    intro: "山中的婚堂已空置百年，红轿却会在每个月圆之夜准时出现在正门前。",
    mechanism: "仪式会自动补齐缺席者；被写进礼单的人，都会被当作新郎或新娘。",
    truth: "婚堂等待的不是一对新人，而是替整座村庄完成最后一次送别。",
    reward: "褪色礼单、仪式铜铃、村庄族谱",
    cost: "你的名字将永远留在婚堂的宾客席上。",
    rules: [
      "迎亲队伍出发后，不要从轿帘里向外张望。",
      "礼单上的空白不能写入活人的名字。",
      "听见有人敲喜轿时，不要回应。",
    ],
  },
  {
    id: "CASE-091",
    title: "电梯异界",
    place: "失电街区",
    dimension: "异界层",
    fear: "认知与现实",
    task: "修复生产设施",
    type: "生存种田",
    size: "中型副本",
    difficulty: "惊悚",
    style: "都市怪谈",
    image: "/assets/covers/power-anomaly.webp",
    label: "城市异常 · 惊悚副本",
    intro: "整片街区在雷雨夜突然断电，只有一栋旧公寓的电梯还在运行。它每次停靠，楼层数字都会少一个。",
    mechanism: "电梯记录乘客说出的目的地，并把每个目的地从现实楼层中删除。",
    truth: "公寓没有地下室，所有消失的楼层都被折叠进了电梯井。",
    reward: "旧式电路图、可重复使用的应急电源",
    cost: "你家门牌上的楼层数字，开始变得模糊。",
    rules: [
      "电梯停在没有数字的楼层时，不要走出去。",
      "不要按下已经熄灭的楼层按钮。",
      "电梯里若有第二个倒影，不要寻找镜面来源。",
    ],
  },
];

/**
 * 预设样例的「关键选择 / 结局」补充。
 *
 * 原来 5 份样例只有规则和真相，没有选择与结局；而生成结果一定有这两个字段。
 * 单独放在这里、运行时合并，比直接改上面 5 个大对象更少出错，
 * 也让"预设样例"和"模型生成"走同一套渲染。
 */
export const sampleExtras = {
  "CASE-001": {
    keyChoices: [
      { choice: "按旋律的指引走向钟室，还是先回门厅核对值班簿", consequence: "先核对值班簿会得到今天的真实日期；直接去钟室会让你在十三分钟的循环里多待一轮。" },
      { choice: "带走黄铜钥匙，还是把它留在原处", consequence: "带走钥匙，回程的门会为你多开一次；留下钥匙，钟楼的报时机关此后不再为你响。" },
    ],
    endings: [
      { title: "准点离场", condition: "在第二次报时前核对完值班簿并从有月光的楼梯下行", text: "你推开侧门，街上的路灯刚好亮起。回头看，钟楼的指针停在正确的位置上，像从来没有走过。" },
      { title: "多出来的一轮", condition: "在钟室里停留超过一个完整的十三分钟周期", text: "旋律第三次响起时，你发现自己站在门厅，手里握着值班簿。簿子上今天的日期被改了三次。" },
    ],
  },
  "CASE-052": {
    keyChoices: [
      { choice: "替缺席的人回答点名，还是保持沉默", consequence: "替答会顶替那个人的位置，你会被记进名单；沉默则让整栋楼多出一间教室。" },
      { choice: "天亮前移走花圃里的新植物，还是记录它的位置", consequence: "移走会中止异常扩散，但你带不走种子；记录能保住线索，代价是它继续生长。" },
    ],
    endings: [
      { title: "名单之外", condition: "全程不替任何人回答，天亮前离开操场", text: "晨读铃响的时候你已经站在校门外。名单上的名字少了一个，正是你自己的。" },
      { title: "第七间教室", condition: "在亮着灯的教室门口停留超过一次点名", text: "走廊尽头多出一扇门。门牌上写着你的班级，座位表上有一个空位，等你坐下。" },
    ],
  },
  "CASE-063": {
    keyChoices: [
      { choice: "说出要走的路线，还是把方向记在心里", consequence: "说出来会让那条路变成下一段的墙；不说则只能靠记性，走错一次就重来。" },
      { choice: "打开第三扇同侧的门，还是继续往前走", consequence: "开门能见到失踪者，但你会被留在门后；往前走保住自己，线索却断在这里。" },
    ],
    endings: [
      { title: "重新报站", condition: "始终不描述方向，并在列车进站时确认轨道上没有影子", text: "末班车停在一个有名字的站台。站牌上的字你从没见过，但它确实出现在线路图的末端。" },
      { title: "等车的乘客", condition: "打开同一侧连续出现的第三扇门", text: "门后是站台。所有人都在等车，没有人回头。你听见广播叫到自己的名字，然后是下一班。" },
    ],
  },
  "CASE-078": {
    keyChoices: [
      { choice: "在礼单空白处写下自己的名字，还是留白", consequence: "写下就会被当作新人补齐仪式；留白则必须找到另一位缺席者代替。" },
      { choice: "回应喜轿外的敲击，还是等队伍走过去", consequence: "回应会让迎亲队伍停下并转向你；等待能保住自己，但铜铃会在夜里继续响。" },
    ],
    endings: [
      { title: "送别完成", condition: "让礼单上的每一个名字都有对应的送别，且不写活人", text: "红轿在月落前离开山口。婚堂的灯一盏盏灭掉，最后一盏灭的时候，族谱上多了一行小字。" },
      { title: "宾客席", condition: "在礼单上写下自己的名字", text: "你坐在宾客席上，看着轿子进门。没有人觉得奇怪——席位上一直有你的名字。" },
    ],
  },
  "CASE-091": {
    keyChoices: [
      { choice: "说出自家楼层让电梯记下，还是说一个不存在的数字", consequence: "说出真实楼层会让它从现实中消失；说假的则保住房子，但你回不去那一层。" },
      { choice: "修好应急电源，还是先用它照明下楼", consequence: "修好能恢复整栋楼的供电并破除异常；先用掉则只能在黑暗里再走一次。" },
    ],
    endings: [
      { title: "来电", condition: "在电梯记录更多楼层之前修复主电路", text: "整栋楼的灯同时亮起。电梯停在正确的楼层，门开的时候，走廊尽头有人正在等电梯。" },
      { title: "少掉的那一层", condition: "让电梯记下三个以上的真实楼层", text: "雷雨停了。你走到家门口，发现门牌上的楼层数字被磨掉了，邻居说这一层从来不存在。" },
    ],
  },
};

records.forEach((record) => Object.assign(record, sampleExtras[record.id] || {}));

export const fearSources = ["记忆与身份", "时间与因果", "空间与方向", "生态与生物", "经济与交易", "社会与制度", "信仰与仪式", "认知与现实"];
export const genreProfiles = {
  horror: {
    id: "horror", name: "恐怖怪谈", icon: "moon", image: "/assets/covers/clocktower.webp", description: "规则、异常与隐藏真相驱动的怪谈副本",
    sourceLabel: "恐怖来源", sources: fearSources, places: ["钟楼废墟", "荒弃校园", "地下长廊", "废弃婚堂", "失电街区"],
    tasks: ["寻找遗失的钥匙", "寻找失踪居民", "收集特殊种子", "修复生产设施", "完成特殊交易", "调查异常生态", "建立临时据点"],
    types: ["恐怖探索", "规则怪谈", "解谜推理", "诡异都市", "生存种田"], styles: ["中式恐怖", "日式怪谈", "克苏鲁", "无限流", "自定义", "都市怪谈"],
    dimensions: ["现实层", "镜像层", "梦境层", "时间夹层", "规则层", "异界层"],
    defaults: { dimension: "现实层", place: "钟楼废墟", fear: "记忆与身份", task: "寻找遗失的钥匙", type: "恐怖探索", style: "中式恐怖" },
  },
  urban_martial: {
    id: "urban_martial", name: "都市高武", icon: "martial", image: "/assets/genres/urban-high-martial.webp", description: "现代城市秩序与可量化武道力量交锋",
    sourceLabel: "核心冲突", sources: ["武道等级差", "异兽灾害", "势力争夺", "资源配给", "执法边界", "秘境失控"],
    places: ["超凡者训练中心", "旧城区地下擂台", "异兽隔离区", "城市防线哨站", "武道学院演武场", "秘境应急入口"],
    tasks: ["护送觉醒者撤离", "查明异兽入侵源头", "争夺限量修炼资源", "完成武馆晋级试炼", "封闭失控秘境入口", "取回行动记录与证据"],
    types: ["城市调查", "武道试炼", "异兽生存", "势力博弈", "秘境探索"], styles: ["现代武道", "赛博武道", "热血竞技", "城市暗战"],
    dimensions: ["现代都市", "武道秘境", "异界层", "时间夹层", "镜像层", "现实层"],
    defaults: { dimension: "现代都市", place: "超凡者训练中心", fear: "武道等级差", task: "完成武馆晋级试炼", type: "武道试炼", style: "现代武道" },
  },
  cultivation: {
    id: "cultivation", name: "修仙玄幻", icon: "cultivation", image: "/assets/genres/cultivation-xianxia.webp", description: "功法、境界、因果与天地灵脉构成修行世界",
    sourceLabel: "核心因果", sources: ["功法反噬", "宗门因果", "灵脉枯竭", "法器认主", "境界瓶颈", "上古禁制"],
    places: ["青崖宗外门", "云海试剑台", "废弃灵石矿脉", "上古洞府入口", "边境修士坊市", "封印古战场"],
    tasks: ["护送灵药返回宗门", "查明灵脉枯竭原因", "通过外门晋升试炼", "寻回失落的本命法器", "破解洞府禁制取回玉简", "完成师门交付的因果委托"],
    types: ["宗门试炼", "洞府探秘", "修行突破", "因果调查", "秘境生存"], styles: ["古典仙侠", "东方玄幻", "水墨志怪", "山海异闻"],
    dimensions: ["凡俗界", "宗门洞天", "上古遗境", "异界层", "时间夹层", "梦境层"],
    defaults: { dimension: "凡俗界", place: "青崖宗外门", fear: "功法反噬", task: "通过外门晋升试炼", type: "宗门试炼", style: "古典仙侠" },
  },
};
export const genreCardMarkup = (selected) => `<section class="genre-picker" aria-label="选择题材"><div class="genre-picker-heading"><span>选择副本题材</span><small>WORLD / 01</small></div><div class="genre-card-grid">${Object.values(genreProfiles).map((genre) => `<button class="genre-card" type="button" data-group="genre" data-value="${genre.id}" aria-pressed="${selected === genre.id}" style="--genre-image:url('${genre.image}')"><span class="genre-card-icon">${icon(genre.icon)}</span><strong>${esc(genre.name)}</strong><small>${esc(genre.description)}</small></button>`).join("")}</div></section>`;
export const difficultyKeys = ["mild", "thriller", "gloomy", "nightmare"];
export const difficultyNamesByGenre = {
  horror: { mild: "微恐", thriller: "惊悚", gloomy: "致郁", nightmare: "极致" },
  urban_martial: { mild: "入门", thriller: "进阶", gloomy: "危局", nightmare: "绝境" },
  cultivation: { mild: "初窥", thriller: "精进", gloomy: "险境", nightmare: "绝境" },
};
export const difficultyLabelsByGenre = {
  horror: { mild: "新手·微恐", thriller: "普通·惊悚", gloomy: "困难·致郁", nightmare: "噩梦·极致" },
  urban_martial: { mild: "入门·低压", thriller: "进阶·标准", gloomy: "高压·危局", nightmare: "极限·绝境" },
  cultivation: { mild: "初窥·稳步", thriller: "精进·常规", gloomy: "险境·高压", nightmare: "绝境·极限" },
};
export const difficultyIdFromRecord = (record = {}) => record.difficultyId || ({ 微恐: "mild", 惊悚: "thriller", 致郁: "gloomy", 困难: "gloomy", 极致: "nightmare" }[record.difficulty] || "mild");
export const difficultyNameFor = (genre, id) => difficultyNamesByGenre[genre]?.[id] || difficultyNamesByGenre.horror[id] || "微恐";
export const difficultyDisplayLabel = (record = {}) => difficultyLabelsByGenre[record.genre || "horror"]?.[difficultyIdFromRecord(record)] || record.difficulty || "微恐";
export const dimensionDescriptions = {
  "现实层": "异常藏在熟悉的日常细节里，线索可通过现场记录核实。",
  "镜像层": "现实地点有对应的镜像空间，细节差异会留下通路线索。",
  "梦境层": "场景沿着记忆与情绪变化，熟悉的物件可以作为稳定路标。",
  "时间夹层": "同一地点叠着不同时间片段，观察前后差异即可找到线索。",
  "规则层": "空间由一组可查明的行为规则维持，理解规则就能推断出口。",
  "异界层": "地点位于现实边界之外，但仍遵循可观察、可记录的规律。",
  "现代都市": "武道力量进入城市生活，公共秩序、技术设施与超凡者共同影响行动。",
  "武道秘境": "试炼空间按武学、场地和能量条件运行，招式与破绽都能观察验证。",
  "凡俗界": "修行者隐于世俗生活，灵脉、宗族与坊市共同构成因果网络。",
  "宗门洞天": "门规、师承、阵法与修为维持一处可探索的宗门空间。",
  "上古遗境": "遗迹禁制仍按阵眼、灵气周期和修为门槛运转。",
};
export const dimensionMechanisms = {
  "现实层": "日常规律仍然成立，异常只改变局部细节。",
  "镜像层": "镜像区域会复现现实物件；被移动的物件会留下出口线索。",
  "梦境层": "空间会随记忆变化，但每次转换都会保留一个稳定参照物。",
  "时间夹层": "钟声触发时间片段切换，同一物件能帮助比对先后变化。",
  "规则层": "空间依照明确规则变化，记录行动就能推断出口。",
  "异界层": "异界区域有可观察的边界，跟踪环境变化能找到回程路径。",
  "现代都市": "境界和招式条件受城市制度、能量资源与公共设施共同限制。",
  "武道秘境": "招式起手和场地磨损暴露出破绽，利用限制才能通过试炼。",
  "凡俗界": "灵气沿灵脉周期流动，宗门承诺和世俗身份也会改变可选路径。",
  "宗门洞天": "阵法依照阵眼与时辰运转，门规决定身份可进入的区域。",
  "上古遗境": "禁制依照阵眼、灵气周期和修为门槛运转。",
};
export const caseSizes = ["小型副本", "中型副本", "大型副本"];

/**
 * 每个难度会生成多大的档案。
 *
 * 与 server/catalog.mjs 的 structure 保持一致——数字变了要两边一起改，
 * selftest 里有用例盯着（"提示词按难度给出规则区间"）。
 */
export const fearLevelShapes = {
  微恐: { rules: "3-4", entities: "1-2", choices: "2", endings: "2" },
  惊悚: { rules: "4-5", entities: "2-3", choices: "2-3", endings: "2-3" },
  致郁: { rules: "5-6", entities: "3", choices: "3", endings: "3" },
  极致: { rules: "6-8", entities: "3-4", choices: "3-4", endings: "3-4" },
};

export function difficultyShapeText(level) {
  const shape = fearLevelShapes[difficultyNameFor("horror", level)] || fearLevelShapes[level] || fearLevelShapes["微恐"];
  return `规则 ${shape.rules} 条 · 实体 ${shape.entities} 个 · 抉择 ${shape.choices} 条 · 结局 ${shape.endings} 个`;
}
appState.currentSettings = { genre: "horror", type: ["恐怖探索"], level: "mild", size: "中型副本", style: "中式恐怖", dimension: "现实层", place: "钟楼废墟", fear: "记忆与身份", task: "寻找遗失的钥匙" };
appState.currentRecord = structuredClone(records[0]);
appState.toastTimer = undefined;

export function settingsFromRecord(record = {}) {
  const profile = genreProfiles[record.genre] || genreProfiles.horror;
  const dimension = profile.dimensions.includes(record.dimension) ? record.dimension : profile.defaults.dimension;
  return {
    genre: profile.id,
    type: String(record.type || profile.defaults.type).split(" · "),
    level: difficultyIdFromRecord(record),
    size: record.size || "中型副本",
    style: profile.styles.includes(record.style) ? record.style : profile.defaults.style,
    dimension,
    place: profile.places.includes(record.place) ? record.place : profile.defaults.place,
    fear: profile.sources.includes(record.fear) ? record.fear : profile.defaults.fear,
    task: profile.tasks.includes(record.task) ? record.task : profile.defaults.task,
  };
}

export function genrePreviewRecord(profile) {
  if (profile.id === "horror") return structuredClone(records[0]);
  const dimension = profile.defaults.dimension;
  const martial = profile.id === "urban_martial";
  return {
    ...records[0], id: `PREVIEW-${profile.id}`, genre: profile.id,
    title: martial ? "第七号训练场" : "云海试剑台",
    place: profile.defaults.place, dimension, fear: profile.defaults.fear, task: profile.defaults.task,
    type: profile.defaults.type, style: profile.defaults.style,
    image: profile.image, label: `${profile.name} · 题材预览`,
    intro: martial
      ? "夜间训练结束后，武道学院的林教练发现第七号场地的计分屏仍在刷新。最后一名学员的成绩每隔九分钟上升一阶，门禁记录却显示场内无人。你需要在巡查队到来前查清原因。"
      : "外门弟子沈砚奉命去云海试剑台取回一枚断裂的玉简。每当山风穿过三座石环，台阶上的阵纹就会亮起一层；昨夜留守弟子的名牌仍挂在入口，灵灯却少了一盏。",
    mechanism: martial
      ? "训练场的模拟阵列每九分钟重置一次，计分屏记录的是阵列上一轮残留的气劲。关闭主阵会停止刷新，但必须先从地面刻痕找出安全断路顺序。"
      : "试剑台的三座石环按风向依次聚拢灵气，玉简每次只显出一行阵纹。若按错误次序注入灵力，石阶会退回入口；日影和石环缺口可以验证当前顺序。",
    truth: martial
      ? "阵列保留了毕业学员最后一次演练数据，维修人员为省时跳过了清空步骤。残余气劲持续喂给计分屏，误把空场识别成新的挑战者。"
      : "沈砚的师兄曾在试剑台留下未完成的护阵誓约。玉简每次显出一行，是誓约阵眼按风向依次校验；缺失的灵灯对应他没有归还的本命灯芯。",
    rules: martial
      ? ["计分屏跳阶时先记录地面三道气劲刻痕。", "主阵未停前不要同时触碰两侧铜柱。", "巡查门禁亮红灯时沿灰线退出训练区。"]
      : ["石环缺口朝向山谷时，只能向玉简注入一缕灵力。", "阵纹亮到第三层后先核对日影，再踏上石阶。", "入口灵灯少于三盏时不可触碰正中的剑柄。"],
    entities: martial
      ? [{ name: "复演武者", form: "训练阵列投射出的半透明人影，护腕亮起时会复现上次学员的起手动作。", behavior: "沿场地边缘重复同一套进攻，收势后停顿两秒。", tell: "右肩蓄力比左肩早半拍，地面刻痕也指向它的攻击侧。" }]
      : [{ name: "守阵剑侍", form: "石台边的青衣剑侍由阵纹凝成，衣袖下露出一截缺口相同的旧剑穗。", behavior: "只在石环转亮后移动，沿顺时针方向巡过三座阵眼。", tell: "它经过西侧阵眼时，剑穗会短暂朝逆风方向垂下。" }],
    reward: martial ? "训练阵列的完整行动记录与一枚武馆徽章" : "记有护阵次序的玉简与一枚旧剑穗",
    cost: martial ? "离场后一天内无法稳定输出全力一击" : "离开后本命灵力会暂时与试剑台保持共鸣",
    keyChoices: martial
      ? [{ choice: "先关掉主阵保存现场，还是立刻切断能量供给", consequence: "保存会留下完整证据但让复演武者再行动一轮；断能能保护巡查队，却会损坏训练记录。" }]
      : [{ choice: "先补上玉简缺失的阵纹，还是带着现有线索退出", consequence: "补纹有机会让剑侍停下，但会消耗本命灵力；先退出能保住修为，却无法取回完整誓约。" }],
    endings: martial
      ? [
          { title: "阵列归零", condition: "看清情报并按战术行动后关闭主阵", text: "最后一道气劲散去，计分屏停在毕业学员留下的成绩。你把行动记录交给学院，巡查队撤下封锁线，场地终于恢复正常。" },
          { title: "空场挑战者", condition: "冒进强攻主阵并让复演继续", text: "红灯熄灭时阵列也停止了，但训练记录被一并清空。第二天学院通报系统故障，只有你的护腕上留着一道无法解释的灼痕。" },
        ]
      : [
          { title: "誓约归位", condition: "悟出阵眼次序并依照功法补全玉简", text: "石环一座座沉入云海，玉简补出师兄留下的最后一笔。守阵剑侍收剑退回石台，你带着完整誓约返回宗门。" },
          { title: "灵力留痕", condition: "冒进强行破阵并带走残缺玉简", text: "洞天把你送回入口，玉简只剩半页。剑侍没有追来，但你的灵力每逢山风转向都会短暂回应远处的阵铃。" },
        ],
    source: "preview",
  };
}

// 新题材各附一份可试玩样章，让用户能先看结构与手感，再决定要不要生成。
records.push(genrePreviewRecord(genreProfiles.urban_martial), genrePreviewRecord(genreProfiles.cultivation));
