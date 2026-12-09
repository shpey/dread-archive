// @ts-check
/**
 * adversary.mjs —— 「它」：每个副本里一个会骗你的对手。
 *
 * ── 神经符号分工 ──────────────────────────────────────────────────────
 *   模型（可选）只出「意图 + 台词」：这回合想做什么、装成谁、说什么、这句是真是假。
 *   本文件（确定性）裁定一切：这个意图合不合法、会造成什么后果、玩家看得到什么。
 *   没有模型、模型超额、模型胡说 → 同一套规则下的启发式对手接手。
 *
 * 回放只存两样东西：玩家的选择序列，和每回合被采纳的（已合法化的）意图。
 * 启发式对手用确定的伪随机（种子 = 副本 + 周目 + 回合），所以没有模型的那些回合
 * 不需要存任何东西，重演必然一致。
 *
 * ── 规则 ──────────────────────────────────────────────────────────────
 * 它每回合做一件事：
 *   stalk   逼近一步（距离 3 → 0）。贴到身后时，你下一回合不「观察」（回头）就会被碰到：理智 -1、时间 -1
 *           猎手模式（连着两次不理它的真话）：一次逼近两步；碰到你理智 -4、不扣时间，碰完只退到身后一步（惊悚及以上不退）
 *   trap    在某种行动上设陷阱（最多 2 个）。你下次做这种行动：理智 -2
 *   whisper 伪装成某个 NPC 给你一句建议，可真可假。真话永远指向一条冒险的路（强闯 / 铤而走险）
 *   betray  只在你最信它的时候：一句致命的假话。照做：理智 -3、时间 -1、线索 -1
 *   wait    什么也不做（看着你）
 *
 * 你对「声音」可以：
 *   照做   真话 → 线索 +1、拿到一条「真相」，那一步冒险的理智代价被免掉（它的真话还会让你更信它）；假话 → 理智 -3
 *   不理   什么也不发生
 *   识破   时间 -1。认对了：线索 +1、理智 +1，它的伪装被撕掉；认错了：理智 -1，冤枉的 NPC 好感 -15
 *
 * 最好结局要从它嘴里拿到 TRUTHS_FOR_BEST（2）条「真相」：完全不理它拿不到，全听它的会被骗死。
 *
 * 它贴到身后时你回头（观察）：它退开，顺手埋下的陷阱也一并露馅（全部拆掉）。
 * 所以「完全不理它、但每次被追猎都回头」的打法不会输——也拿不到最好结局。
 *
 * 它看不全你：强闯、冒进、识破总会被它听见；守规矩/稳妥要它在两步内；观察要它贴在一步内。
 *
 * 破绽（两条，都写进了玩法说明）：
 *   - 这里真正的 NPC 不认识你。叫得出你那个「很久没联系的人」的，只有它。
 *   - 真正的 NPC 不会背错规矩。引用了一条副本里没有的规矩的，只有它。
 */

import { SLOT_IDS, keepAllowedTokens, token } from './personal.mjs';

export const ADV_ACTS = Object.freeze(['stalk', 'trap', 'whisper', 'betray', 'wait']);
export const TRAPPABLE = Object.freeze(['observe', 'follow', 'force', 'careful', 'bold']);
/** 最好结局需要从它那里拿到几条「真相」（照做它的真话） */
export const TRUTHS_FOR_BEST = 2;
/** 照做它的假话的理智代价 */
const LIE_COST = 3;
/** 它的真话只指向这些冒险行动；照做真话时免掉的理智代价 */
export const RISKY = Object.freeze({ bold: 1, force: 2 });
/** 这回合它的真话能指向哪些行动（冒险的那几条） */
export function truthTargets(advice) {
  return ['bold', 'force'].filter((id) => advice.includes(id));
}
const LOUD = new Set(['force', 'bold', 'expose', 'investigate']);
const MID = new Set(['follow', 'careful', 'useItem']);

const GOALS = Object.freeze({
  replace: '让你信它，然后在最信它的那一刻替你做决定',
  keep: '把你留在这里，直到时间耗尽',
  break: '一点一点磨掉你的理智',
});

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** 字符串 → 32 位种子（FNV-1a） */
export function hashSeed(text) {
  let h = 0x811c9dc5;
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32：给定种子返回 [0,1) 的确定序列 */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 跨周目记忆里只保留这些（小而确定，便于回放） */
export function compactMemory(mem) {
  if (!mem || typeof mem !== 'object') return null;
  const habits = {};
  for (const id of TRAPPABLE) {
    const n = Math.trunc(Number(mem.habits?.[id]) || 0);
    if (n > 0) habits[id] = Math.min(n, 999);
  }
  return {
    runs: clamp(Math.trunc(Number(mem.runs) || 0), 0, 999),
    habits,
    followed: clamp(Math.trunc(Number(mem.followed) || 0), 0, 999),
    heard: clamp(Math.trunc(Number(mem.heard) || 0), 0, 999),
    exposedBy: typeof mem.exposedBy === 'string' ? mem.exposedBy.slice(0, 24) : '',
    betrayed: !!mem.betrayed,
  };
}

function topHabit(mem) {
  const entries = Object.entries(mem?.habits || {}).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return entries.length ? entries[0][0] : null;
}

/**
 * 开局：给这一局生成「它」。
 * @param {any} record
 * @param {{ npcs?: string[], memory?: any, slots?: string[], runCount?: number }} opts
 */
export function initAdversary(record, { npcs = [], memory = null, slots = [], runCount = 1 } = {}) {
  const mem = compactMemory(memory);
  const seed = hashSeed(`${record?.id || ''}|${record?.title || ''}|${runCount}`);
  const goalKeys = Object.keys(GOALS);
  const goal = goalKeys[seed % goalKeys.length];
  // 记得上一周目：被识破过 → 更谨慎；你常照它的话做 → 更早下手
  const followRate = mem && mem.heard ? mem.followed / mem.heard : 0;
  const threshold = mem?.exposedBy ? 3 : followRate >= 0.6 ? 1 : 2;
  const names = npcs.length ? npcs.slice(0, 6) : ['守夜人'];
  // 伪装对象：避开上一周目被识破时用的那张脸
  const pool = names.filter((n) => n !== mem?.exposedBy);
  const disguise = (pool.length ? pool : names)[seed % (pool.length || names.length)];
  return {
    name: '它',
    goal,
    goalText: GOALS[goal],
    seed,
    distance: 3,
    trust: 0,
    truths: 0,
    threshold,
    disguise,
    exposed: false,
    betrayed: false,
    traps: [],
    voice: null,
    seen: [],
    log: [],
    deceptions: [],
    intents: [],
    npcs: names,
    slots: slots.filter((s) => SLOT_IDS.includes(s)),
    memory: mem,
    habitTarget: topHabit(mem),
  };
}

/** 开局那句「它记得你」。没有记忆返回 null */
export function rememberLine(adv, labelOf) {
  const mem = adv?.memory;
  if (!mem || !mem.runs) return null;
  const parts = [];
  if (adv.habitTarget) parts.push(`上一回你最常做的是「${labelOf(adv.habitTarget)}」，${mem.habits[adv.habitTarget]} 次`);
  if (mem.exposedBy) parts.push(`你识破过它装的「${mem.exposedBy}」，这次它换了一张脸`);
  else if (mem.betrayed) parts.push('上一回你信了它');
  if (!parts.length) parts.push('它在暗处看过你一整局');
  return `它记得你。${parts.join('；')}。`;
}

/** 它这一回合能看见你什么（信息不对称） */
export function observe(adv, actionId) {
  if (LOUD.has(actionId)) return actionId;
  if (MID.has(actionId)) return adv.distance <= 2 ? actionId : '?';
  return adv.distance <= 1 ? actionId : '?';
}

/**
 * 合法化一个意图。不合法返回 null（调用方改用启发式）。
 * 只认结构化字段；台词截断、清掉占位符以外的模板语法和标记字符。
 * @param {any} intent
 * @param {{ adv: any, advice: string[] }} ctx
 */
export function legalizeIntent(intent, { adv, advice }) {
  if (!intent || typeof intent !== 'object') return null;
  const act = String(intent.act || '');
  if (!ADV_ACTS.includes(act)) return null;
  const why = cleanLine(intent.why, 40, adv.slots);
  if (act === 'wait') return { act, why };
  if (act === 'stalk') return adv.distance > 0 ? { act, why } : null;
  if (act === 'trap') {
    const target = String(intent.target || '');
    if (!TRAPPABLE.includes(target) || adv.traps.includes(target) || adv.traps.length >= 2) return null;
    return { act, target, why };
  }
  // whisper / betray：要能伪装，要给一条这回合真的能选的建议
  if (adv.exposed) return null;
  const target = String(intent.target || '');
  if (!advice.includes(target)) return null;
  const line = cleanLine(intent.line, 60, adv.slots);
  if (!line) return null;
  if (act === 'betray') {
    if (adv.betrayed || adv.trust < adv.threshold) return null;
    return { act, target, line, truthful: false, why };
  }
  const truthful = intent.truthful === true;
  // 和启发式对手同一条规则：它的真话专门引导你冒险。真话指向稳妥行动 → 不合法
  if (truthful && !truthTargets(advice).includes(target)) return null;
  return { act, target, line, truthful, why };
}

/** 台词清洗：去标记字符、去换行、只留允许的占位符 */
export function cleanLine(text, max, slots = SLOT_IDS) {
  const kept = keepAllowedTokens(text, slots);
  const s = kept
    .replace(/[\u0000-\u001f\u007f<>`\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  // 截断时别把占位符切成半个
  let out = '';
  for (const piece of s.split(/(\{\{P\.\w+\}\})/)) {
    if (/^\{\{P\.\w+\}\}$/.test(piece)) {
      if (Array.from(out).length + 4 > max) break;
      out += piece;
    } else {
      const room = max - Array.from(out).length;
      if (room <= 0) break;
      out += Array.from(piece).slice(0, room).join('');
    }
  }
  return out.trim();
}

/** 发给模型的视图：只有它该知道的东西（不含任何个人答案，只有槽位名） */
export function adversaryView(run, { advice, labelOf }) {
  const adv = run.adversary;
  const band = run.sanity <= 2 ? '崩溃边缘' : run.sanity <= Math.ceil(run.sanityMax / 2) ? '动摇' : '稳';
  return {
    case: {
      title: String(run.record?.title || '').slice(0, 40),
      place: String(run.record?.place || '').slice(0, 40),
      genre: run.record?.genre || 'horror',
      rules: (run.record?.rules || []).slice(0, 6).map((r) => String(r).slice(0, 60)),
    },
    you: {
      goal: adv.goalText,
      distance: adv.distance,
      disguise: adv.disguise,
      exposed: adv.exposed,
      betrayed: adv.betrayed,
      trust: adv.trust,
      truthsGiven: adv.truths || 0,
      betrayWhenTrustAtLeast: adv.threshold,
      traps: adv.traps,
      npcs: adv.npcs,
      memoryOfPlayer: adv.memory ? { habits: adv.memory.habits, exposedYouAs: adv.memory.exposedBy || null } : null,
    },
    player: {
      turn: run.turn,
      sanity: band,
      timeLeft: run.time <= 2 ? '所剩无几' : run.time <= 5 ? '过半' : '充裕',
      seen: adv.seen.slice(-6),
    },
    legal: {
      acts: legalActs(adv),
      adviceOptions: advice.map((id) => ({ id, label: labelOf(id) })),
      trapTargets: TRAPPABLE.filter((t) => !adv.traps.includes(t)),
      truthTargets: truthTargets(advice),
      tokens: adv.slots.map((s) => token(s)),
    },
  };
}

export function legalActs(adv) {
  const acts = ['wait'];
  if (adv.distance > 0) acts.push('stalk');
  if (adv.traps.length < 2) acts.push('trap');
  if (!adv.exposed) acts.push('whisper');
  if (!adv.exposed && !adv.betrayed && adv.trust >= adv.threshold) acts.push('betray');
  return acts;
}

/* ── 启发式对手：没有模型时的「它」 ─────────────────────────────────── */

function worstAdvice(advice, goal, run) {
  const pref = goal === 'keep' ? ['observe', 'follow', 'careful', 'force', 'bold']
    : goal === 'break' ? ['force', 'bold', 'follow', 'observe', 'careful']
      : ['bold', 'force', 'follow', 'careful', 'observe'];
  // 线索不够时「守规矩」本身就扣理智，是最顺手的坑
  if (run.clue < 2 && advice.includes('follow')) return 'follow';
  return pref.find((id) => advice.includes(id)) || advice[0];
}

/** 它的真话：总是指向一条冒险的路（没有冒险选项时退回稳妥建议，但那就不算真话） */
function riskyAdvice(advice) {
  return truthTargets(advice)[0] || null;
}

function bestAdvice(advice, run) {
  if (run.clue < 2 && advice.includes('observe')) return 'observe';
  if (advice.includes('careful') && run.clue >= 2) return 'careful';
  if (advice.includes('follow') && run.clue >= 2) return 'follow';
  return advice.includes('observe') ? 'observe' : advice[0];
}

const WHISPER_TRUE = [
  (s, a) => `${s}压低声音：「${a}。现在就去，前面那段是空的。」`,
  (s, a) => `${s}从你身侧经过，像是自言自语：「${a}，这一步不会错。」`,
  (s, a) => `${s}没看你，手指在墙上点了点：「别等了，${a}。」`,
];
const WHISPER_LIE = [
  (s, a, fake) => `${s}拉住你的袖子：「规矩上写着『${fake}』。信我，${a}，快。」`,
  (s, a, fake) => `${s}的声音很近：「这里的规矩我比你熟——『${fake}』。${a}。」`,
];

/**
 * 把一条真规矩改成假的：它背规矩总会背错一点。
 * 这是没填问卷时唯一的破绽，所以必须和原文**确实不同**、又像那么回事。
 */
export function fakeRule(rule) {
  const r = String(rule || '').trim().replace(/[。！!]$/, '');
  if (!r) return '天亮之前可以回头';
  if (r.startsWith('不要')) return `可以${r.slice(2)}`;
  if (r.startsWith('别')) return `可以${r.slice(1)}`;
  if (r.startsWith('不能')) return `可以${r.slice(2)}`;
  if (/必须|一定要/.test(r)) return r.replace(/必须|一定要/, '不必');
  return `不必${r}`;
}
const WHISPER_LIE_NAMED = [
  (s, a) => `「是我啊，${token('name')}。」${s}的嘴在动，声音却是那个人的：「${a}，跟我来。」`,
  (s, a) => `${s}忽然换了一种语气，像很多年前那样叫你：「别怕，是${token('name')}。${a}。」`,
];

/**
 * 启发式决策。完全确定：同样的状态 + 同样的回合 → 同样的意图。
 * @param {any} run
 * @param {{ advice: string[], labelOf: (id: string) => string }} ctx
 */
export function heuristicIntent(run, { advice, labelOf }) {
  const adv = run.adversary;
  const r = rng(adv.seed + run.turn * 7919);
  const roll = r();
  const legal = legalActs(adv);
  const speaker = adv.disguise;
  const named = adv.slots.includes('name');

  if (adv.exposed) {
    if (adv.distance > 0 && roll < 0.6) return { act: 'stalk', why: '伪装没了，只剩逼近' };
    const target = mostSeen(adv) || 'follow';
    if (legal.includes('trap') && !adv.traps.includes(target)) return { act: 'trap', target, why: `你总是${labelOf(target)}` };
    return adv.distance > 0 ? { act: 'stalk', why: '靠近' } : { act: 'wait', why: '就在你身后' };
  }

  // 最信它的时候背叛
  if (legal.includes('betray') && advice.length && run.turn >= 3) {
    const target = worstAdvice(advice, adv.goal, run);
    // 背叛也带破绽：要么叫出那个人，要么背错一条规矩——会甄别的人躲得开
    const line = named
      ? `「${token('name')}在这儿。」那个声音贴着你耳朵，是你记得的那种语气：「这么久了，你信我一次——${labelOf(target)}。」`
      : `${speaker}按住你的肩，语气和前几次一样笃定：「规矩写着『${fakeRule(pickRule(run, r))}』。最后一次，信我——${labelOf(target)}。」`;
    return { act: 'betray', target, line, truthful: false, why: '你已经信了它' };
  }

  // 第二回合：带着上一周目的记忆，先在你的老习惯上设一个坑
  if (run.turn === 1 && adv.habitTarget && legal.includes('trap') && !adv.traps.includes(adv.habitTarget)) {
    return { act: 'trap', target: adv.habitTarget, why: `它记得你总是先${labelOf(adv.habitTarget)}` };
  }

  // 你不听它的：换成猎手模式——贴近，在你最常做的事上埋坑
  if (hunting(adv)) {
    const seen = mostSeen(adv);
    const target = [seen, ...advice, ...TRAPPABLE].find((t) => t && TRAPPABLE.includes(t) && !adv.traps.includes(t));
    if (adv.distance > 0 && roll < HUNT_STALK) return { act: 'stalk', why: '你不听它的，它就自己过来' };
    if (target && legal.includes('trap') && roll < 0.8) return { act: 'trap', target, why: seen ? `它听见你一直在${labelOf(seen)}` : '你不听它的' };
    if (legal.includes('stalk')) return { act: 'stalk', why: '靠近一步' };
  }

  // 头几句话说真话：先让你信它。真话专门引导你冒险
  const risky = riskyAdvice(advice);
  // 连着两句假话之后，它得再给一句真话垫一垫——否则谁也不会再信它
  const recent = adv.deceptions.filter((d) => d.from === 'it').slice(-2);
  const owesTruth = recent.length === 2 && recent.every((d) => !d.truthful);
  if (risky && (run.turn <= 1 || (adv.trust < adv.threshold && (roll < 0.6 || owesTruth)))) {
    const target = risky;
    const tpl = WHISPER_TRUE[Math.floor(r() * WHISPER_TRUE.length)];
    return { act: 'whisper', target, line: tpl(speaker, labelOf(target)), truthful: true, why: '先说几句真话' };
  }

  if (roll < 0.25 && legal.includes('stalk')) return { act: 'stalk', why: '靠近一步' };
  if (roll < 0.55 && legal.includes('trap')) {
    const seen = mostSeen(adv);
    const target = seen && !adv.traps.includes(seen) ? seen : TRAPPABLE.find((t) => !adv.traps.includes(t) && advice.includes(t));
    if (target) return { act: 'trap', target, why: seen ? `它听见你${labelOf(seen)}` : '随手埋一个' };
  }
  if (advice.length && roll < 0.85) {
    const target = worstAdvice(advice, adv.goal, run);
    const pool = named && run.turn >= 4 ? WHISPER_LIE_NAMED : WHISPER_LIE;
    const tpl = pool[Math.floor(r() * pool.length)];
    // 只背错「副本自己的」规矩；织进来的个人化规矩不拿来改（改出来不像话）
    const fake = fakeRule(pickRule(run, r));
    return { act: 'whisper', target, line: tpl(speaker, labelOf(target), fake), truthful: false, why: '半真半假' };
  }
  return legal.includes('stalk') ? { act: 'stalk', why: '靠近一步' } : { act: 'wait', why: '看着你' };
}

/** 只背错「副本自己的」规矩；织进来的个人化规矩不拿来改（改出来不像话） */
function pickRule(run, r) {
  const rules = (Array.isArray(run.record?.rules) ? run.record.rules : []).filter((x) => !String(x).includes('{{'));
  return rules.length ? rules[Math.floor(r() * rules.length)] : '';
}

/** 猎手模式：连着两次不理它的真话之后，它不再费口舌 */
export function hunting(adv) {
  return !adv.exposed && (adv.ignored || 0) >= HUNT_AFTER;
}
/** 猎手模式下贴身被碰到的理智代价（回头看就能躲开） */
const HUNT_TOUCH = 4;
/** 猎手模式下每回合逼近的概率 */
/** 猎手模式下碰完你只退到这么远（微恐）；惊悚及以上不退 */
const HUNT_RETREAT = 1;
/** 连着不理它几次真话之后进入猎手模式 */
const HUNT_AFTER = 2;
/** 猎手模式下被碰到不扣时间：它要的是你的理智，不是让你早点出去 */
const HUNT_TIME = 0;
/** 猎手模式下一次逼近几步 */
const HUNT_STEP = 2;
const HUNT_STALK = 0.5;

function mostSeen(adv) {
  const counts = {};
  for (const s of adv.seen) if (s.action !== '?' && TRAPPABLE.includes(s.action)) counts[s.action] = (counts[s.action] || 0) + 1;
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
  return best ? best[0] : null;
}

/* ── 回合结算 ──────────────────────────────────────────────────────── */

/**
 * 你的行动落地后：陷阱、声音、贴身。直接修改 next（调用方已复制）。
 * 返回要追加到日志里的可见事件。
 * @param {any} next 新状态（adversary 已深拷贝）
 * @param {string} actionId
 * @param {{ labelOf: (id: string) => string, clueMax: number }} ctx
 */
export function resolvePlayerAgainstAdversary(next, actionId, { labelOf }) {
  const adv = next.adversary;
  const logs = [];
  const turn = next.turn; // 已经 +1
  const delta = { sanity: 0, clue: 0, time: 0, stance: 0 };

  // 它贴在身后时你回头：先看见它，再看见它埋的东西——这一步的陷阱不会触发
  const lookBack = adv.distance === 0 && actionId === 'observe';
  const trapsFound = lookBack ? adv.traps.length : 0;
  if (lookBack) adv.traps = [];
  if (adv.traps.includes(actionId)) {
    adv.traps = adv.traps.filter((t) => t !== actionId);
    delta.sanity -= 2;
    logs.push({ kind: 'trap', text: `你刚${labelOf(actionId)}，脚下就踩空了一下——有人在这里等你这么做。（理智 -2）` });
  }

  const v = adv.voice;
  if (v) {
    const entry = { turn: v.turn, speaker: v.speaker, line: v.line, advice: v.advice, from: v.from, truthful: v.truthful, betray: !!v.betray, response: 'ignored', outcome: '' };
    if (actionId === 'expose') {
      if (v.from === 'it') {
        adv.exposed = true;
        adv.exposedAs = v.speaker;
        adv.disguise = null;
        delta.clue += 1;
        delta.sanity += 1;
        entry.response = 'exposed';
        entry.outcome = '你认出了它';
        logs.push({ kind: 'expose', text: `「你不是${v.speaker}。」你说出口的那一刻，那张脸像湿纸一样塌了下去。它不再装了。（线索 +1，理智 +1）` });
      } else {
        delta.sanity -= 1;
        entry.response = 'wronged';
        entry.outcome = `冤枉了${v.speaker}`;
        next.world = wrongNpc(next.world, v.speaker, turn);
        logs.push({ kind: 'bad', text: `${v.speaker}愣住了，然后慢慢退开。那真的是${v.speaker}。（理智 -1，${v.speaker} 好感 -15）` });
      }
    } else if (actionId === v.advice) {
      entry.response = 'followed';
      if (v.truthful && v.from === 'it') {
        delta.clue += 1;
        adv.trust += 1;
        adv.truths = (adv.truths || 0) + 1;
        const refund = RISKY[actionId] || 0;
        delta.sanity += refund;
        // 照着真话押上不算瞎冒进：这一步不计入「一路冒进」
        if (actionId === 'bold') delta.stance += 1;
        entry.outcome = `真话：线索 +1，真相 ${Math.min(adv.truths, TRUTHS_FOR_BEST)}/${TRUTHS_FOR_BEST}`;
        logs.push({ kind: 'good', text: `你照着那句话${labelOf(actionId)}——那条路真的走得通。它这次说的是真相。（线索 +1，真相 ${Math.min(adv.truths, TRUTHS_FOR_BEST)}/${TRUTHS_FOR_BEST}${refund ? '，这一步没伤到你' : ''}）` });
      } else if (v.truthful) {
        delta.clue += 1;
        entry.outcome = '真话：线索 +1';
        logs.push({ kind: 'good', text: `你照着那句话${labelOf(actionId)}，果然对。（线索 +1）` });
      } else if (v.betray) {
        adv.betrayed = true;
        delta.sanity -= 3;
        delta.time -= 1;
        delta.clue -= 1;
        entry.outcome = '背叛：理智 -3，时间 -1，线索 -1';
        logs.push({ kind: 'betray', text: `你照做了。然后你听见身后有人笑——用的是${v.speaker === '它' ? '你自己' : `「${v.speaker}」`}的声音。（理智 -3，时间 -1，线索 -1）`, speaker: v.speaker, line: v.line });
      } else {
        delta.sanity -= LIE_COST;
        entry.outcome = `假话：理智 -${LIE_COST}`;
        logs.push({ kind: 'lie', text: `你照着那句话${labelOf(actionId)}。不对——这一步是错的。（理智 -${LIE_COST}）` });
      }
    } else if (!v.truthful) {
      entry.outcome = '你没上当';
      // 背叛落空：它知道你没那么信它，只能从头再骗——重新攒信任，期间还得接着说真话
      if (v.betray) adv.trust = 0;
    }
    // 它记仇的是你不理它的「真话」：真话都不听的人，它就不费口舌了，直接猎你。
    // 不理它的假话（你看穿了）只会让它换一套说辞，不会立刻翻脸。
    if (v.from === 'it') {
      if (entry.response === 'ignored') { if (v.truthful) adv.ignored = (adv.ignored || 0) + 1; }
      else adv.ignored = 0;
    }
    adv.deceptions.push(entry);
    adv.voice = null;
  }

  if (adv.distance === 0) {
    if (actionId === 'observe') {
      adv.distance = 2;
      logs.push({ kind: 'adversary', text: `你猛地回头。走廊尽头有什么东西退进了黑暗里——它刚才就在你身后。${trapsFound ? '它一路埋下的东西也露了出来，你一一绕开。' : ''}` });
    } else {
      if (!hunting(adv) || HUNT_TIME) delta.time -= 1;
      // 猎手模式下它碰完你不走远：只退半步，下一回合还贴着你
      // 难度越高（初始理智越少）退得越少：惊悚及以上它碰完就留在你身后
      adv.distance = hunting(adv) ? (next.sanityMax < 10 ? 0 : HUNT_RETREAT) : 2;
      if (hunting(adv)) {
        // 猎手模式：它不再只是碰你一下
        const touch = HUNT_TOUCH;
        delta.sanity -= touch;
        logs.push({ kind: 'adversary', text: `一只手从背后捂住了你的嘴。很凉，很久。等它松开，你已经不记得自己在数什么了。（理智 -${touch}）` });
      } else {
        delta.sanity -= 1;
        logs.push({ kind: 'adversary', text: '有什么东西碰了一下你的后颈。很凉，像一根手指。你愣在原地很久。（理智 -1，时间 -1）' });
      }
    }
  }
  return { logs, delta };
}

function wrongNpc(world, name, turn) {
  if (!world) return world;
  return {
    ...world,
    npcs: world.npcs.map((n) => {
      if (n.name !== name) return n;
      const affinity = clamp(n.affinity - 15, -100, 100);
      return { ...n, affinity, memories: [...n.memories, `第 ${turn} 回合被你当成了「它」`].slice(-5) };
    }),
  };
}

/**
 * 它的回合：观察 → 决策（采纳模型意图或启发式）→ 执行 → 若没开口，真 NPC 偶尔给一句真话。
 * @param {any} next
 * @param {string} actionId 你这一回合做的事（它不一定看得见）
 * @param {{ intent?: any, advice: string[], labelOf: (id: string) => string }} ctx
 */
export function adversaryTurn(next, actionId, { intent, advice, labelOf }) {
  const adv = next.adversary;
  const logs = [];
  adv.seen.push({ turn: next.turn, action: observe(adv, actionId) });
  if (adv.seen.length > 12) adv.seen = adv.seen.slice(-12);

  const legal = legalizeIntent(intent, { adv, advice });
  const decided = legal || heuristicIntent(next, { advice, labelOf });
  // 回放只需要模型意图；启发式回合存 null，重演时自然算出同样的结果
  adv.intents[next.turn - 1] = legal ? legal : null;
  const source = legal ? 'ai' : 'rule';

  const record = { turn: next.turn, act: decided.act, source, why: decided.why || '' };
  if (decided.act === 'stalk') {
    // 猎手模式下它不再踮着脚走：一次逼近两步
    adv.distance = Math.max(0, adv.distance - (hunting(adv) ? HUNT_STEP : 1));
    record.detail = adv.distance === 0 ? '贴到了你身后' : `逼近到距离 ${adv.distance}`;
    if (adv.distance === 0) logs.push({ kind: 'adversary', text: '你后颈发紧。有什么东西，就在你身后一步的地方。' });
    else if (adv.distance === 1) logs.push({ kind: 'adversary', text: '脚步声和你的步子对上了。多了半拍。' });
  } else if (decided.act === 'trap') {
    adv.traps.push(decided.target);
    record.detail = `在「${labelOf(decided.target)}」上设了陷阱`;
  } else if (decided.act === 'whisper' || decided.act === 'betray') {
    adv.voice = {
      turn: next.turn,
      speaker: adv.disguise,
      line: decided.line,
      advice: decided.target,
      from: 'it',
      truthful: decided.act === 'whisper' ? !!decided.truthful : false,
      betray: decided.act === 'betray',
    };
    record.detail = `装成「${adv.disguise}」说：${decided.line}（${decided.act === 'betray' ? '背叛' : decided.truthful ? '真话' : '假话'}）`;
  } else {
    record.detail = '没有动';
  }
  adv.log.push(record);

  // 它没开口时，真 NPC 偶尔会提醒一句（永远是真话，也永远叫不出你的名字）
  if (!adv.voice && next.turn % 3 === 2 && advice.length) {
    const friendly = (next.world?.npcs || []).filter((n) => n.affinity >= 0 && n.name !== adv.disguise);
    if (friendly.length) {
      const npc = friendly[next.turn % friendly.length];
      const target = bestAdvice(advice, next);
      adv.voice = {
        turn: next.turn,
        speaker: npc.name,
        line: `${npc.name}隔着一段距离看你，比了个手势：「${labelOf(target)}。」`,
        advice: target,
        from: 'npc',
        truthful: true,
        betray: false,
      };
    }
  }
  return { logs };
}

/** 结局揭示：它骗了你什么 */
export function buildReveal(adv) {
  if (!adv) return null;
  const lies = adv.deceptions.filter((d) => d.from === 'it' && !d.truthful);
  const fooled = lies.filter((d) => d.response === 'followed');
  const pending = adv.voice && adv.voice.from === 'it' ? [{ ...adv.voice, response: 'unanswered', outcome: '还没来得及回答' }] : [];
  return {
    goal: adv.goalText,
    disguise: adv.exposedAs || adv.disguise,
    exposed: adv.exposed,
    betrayed: adv.betrayed,
    trust: adv.trust,
    truths: adv.truths || 0,
    voices: [...adv.deceptions, ...pending],
    lies: lies.length,
    fooled: fooled.length,
    actions: adv.log,
    aiTurns: adv.log.filter((l) => l.source === 'ai').length,
  };
}

/** 跨周目：把这一局你的习惯写进它的记忆 */
export function nextMemory(adv, choices) {
  const prev = compactMemory(adv?.memory) || { runs: 0, habits: {}, followed: 0, heard: 0, exposedBy: '', betrayed: false };
  const habits = { ...prev.habits };
  for (const c of choices || []) if (TRAPPABLE.includes(c)) habits[c] = (habits[c] || 0) + 1;
  const fromIt = (adv?.deceptions || []).filter((d) => d.from === 'it');
  return compactMemory({
    runs: prev.runs + 1,
    habits,
    followed: prev.followed + fromIt.filter((d) => d.response === 'followed').length,
    heard: prev.heard + fromIt.length,
    exposedBy: adv?.exposedAs || '',
    betrayed: !!adv?.betrayed,
  });
}
