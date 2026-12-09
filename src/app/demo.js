/**
 * demo.js —— 演示模式
 */
import { appState } from "./state.js";
import { difficultyLabelsByGenre, difficultyNameFor, dimensionDescriptions, dimensionMechanisms, genrePreviewRecord, genreProfiles, records } from "./samples.js";
import { revealPreview, setGenerateStatus } from "./generation.js";
import { showToast } from "./markup.js";
import { updatePreview } from "./workbench.js";

/* ── 演示模式：没有服务时用预设样例拼一份，并明确标注未调用模型 ── */

export function runDemoGeneration(input, note) {
  const profile = genreProfiles[input.genre] || genreProfiles.horror;
  const base = profile.id === "horror"
    ? (records.find((record) => record.place === input.place) || records[0])
    : genrePreviewRecord(profile);
  const selectedRule =
    {
      记忆与身份: "登记册上的姓名不能替别人填写；看到陌生的旧称呼，先核对同行者的记录。",
      时间与因果: "报时再次响起时先翻值班簿，上面写的日期才是今天的真实日期。",
      空间与方向: "返回时沿着物资留下的痕迹走，不要相信路牌指向。",
      生态与生物: "一夜之间新长出的植物不可采摘，也不可踩过它们的根。",
      经济与交易: "签约前逐项核对数量，账簿不承认任何口头约定。",
      社会与制度: "所有集体决定必须留存原始名单，复写本会少掉一个人。",
      信仰与仪式: "仪式开始后不可补位，离席者的座位也不能由旁人代替。",
      认知与现实: "若两份现场记录互相矛盾，先都留着，不要急着合并。",
      武道等级差: "每次出招前先看对手肩部的蓄力变化，招式收势时再进入攻击范围。",
      异兽灾害: "警戒灯转为蓝色时沿高架通道撤离，不要穿过正在封闭的隔离门。",
      势力争夺: "交接行动记录前核对两份编号，缺号时暂缓签字。",
      资源配给: "领取药剂后先核对封签和批次，口头承诺不计入配给记录。",
      执法边界: "启用武力前先开启执法记录仪，画面会标出禁用区域。",
      秘境失控: "能量潮汐转弱时沿黄色标线返回入口，不要追逐浮空的碎片。",
      功法反噬: "每运转一周功法先核对石灯火色，火色未定不可接续下一周天。",
      宗门因果: "领取师门信物时核对旧印，未登记的信物不能带入内门。",
      灵脉枯竭: "灵泉停止涌水时离开阵眼，不要在枯竭期继续抽取灵气。",
      法器认主: "法器鸣响后先看护手上的旧刻痕，不要立刻滴血认主。",
      境界瓶颈: "突破时若三枚定息石不同步发亮，立即收功并记录先后顺序。",
      上古禁制: "阵眼每次转暗时先退到石兽影子之外，再移动玉简。",
    }[input.fear] || base.rules[0];

  const dimensionText = dimensionDescriptions[input.dimension] || dimensionDescriptions["现实层"];
  appState.currentRecord = {
    ...base,
    genre: profile.id,
    id: `CASE-${String(100 + Math.floor(Math.random() * 800)).padStart(3, "0")}`,
    title: input.title || base.title,
    type: input.type,
    size: input.size,
    difficultyId: input.difficulty,
    difficulty: difficultyNameFor(profile.id, input.difficulty),
    style: input.style,
    image: profile.id === "horror" ? base.image : profile.image,
    dimension: input.dimension,
    fear: input.fear,
    task: input.task,
    label: `${input.size} · ${difficultyLabelsByGenre[profile.id]?.[input.difficulty] || input.difficulty} · ${input.style}`,
    intro: `${input.prompt ? `创作线索：${input.prompt}。` : ""}为${input.task}，主角进入${input.place}的${input.dimension}。${dimensionText} ${base.intro}`,
    mechanism: input.mechanism || `副本以“${input.fear}”为${profile.sourceLabel}；${dimensionMechanisms[input.dimension] || ""} ${base.mechanism}`,
    cost: input.cost || base.cost,
    rules: [selectedRule, ...base.rules.slice(1)],
    keyChoices: base.keyChoices || [],
    endings: base.endings || [],
    source: "demo",
  };
  updatePreview(appState.currentRecord);
  setGenerateStatus("demo", note);
  showToast("演示副本已生成（未调用模型）。");
  // 和真实生成一样：手机上把结果滚进视口，否则点了按钮页面不动，看起来像没反应
  revealPreview();
}
