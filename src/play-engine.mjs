/**
 * play-engine.mjs —— 「试玩」的状态机（纯逻辑，不碰 DOM）。
 *
 * 为什么单独成文件：解谜规则要能被 Node 直接 import 做单测。
 * 前端用动态 import('/play-engine.mjs') 懒加载，不进首屏包。
 *
 * ── 玩法 ──────────────────────────────────────────────────────────────
 * 三条资源，互相拉扯，必须做取舍：
 *   理智 SANITY  归零即失败
 *   时间 TIME    每回合消耗；归零时结算（不是失败，看你带着多少线索出来）
 *   线索 CLUE    决定结局质量，只有「观察」能拿
 *
 * 每回合三个行动：
 *   观察 OBSERVE   时间 -1，线索 +1        ← 拿线索的唯一方式
 *   守规 FOLLOW    时间 -1，线索≥2 时理智 +1，否则 -1
 *   强闯 FORCE     时间 -0，理智 -2        ← 省时间，但拿命换
 *
 * 每 3 回合一次「规则判定」：线索≥2 站得住（理智 +1），否则 -2。
 *
 * 核心张力：想拿好结局要多观察，但观察吃时间；强闯省时间却烧理智。
 * 因此不存在"全选一个选项"的必胜路线 —— 这是它算谜题而不是点击流程的原因。
 *
 * 全部确定性，没有随机数：同样的选择序列必然得到同样的结局，便于测试与复盘。
 */

import { RESOURCE_DEFAULTS, DIFFICULTY_SANITY } from './play-config.mjs';
import {
  initAdversary,
  rememberLine,
  resolvePlayerAgainstAdversary,
  adversaryTurn,
  adversaryView,
  buildReveal,
  nextMemory,
  compactMemory,
  TRAPPABLE,
  TRUTHS_FOR_BEST,
  observe as observeAction,
} from './adversary.mjs';
import { weaveRecord, personalEchoFor, SLOT_IDS } from './personal.mjs';

export { TRUTHS_FOR_BEST };

export const ACTIONS = {
  observe: {
    id: 'observe',
    label: '观察',
    desc: '停下来读现场细节：时间 -1，线索 +1',
    time: -1,
    clue: 1,
  },
  follow: {
    id: 'follow',
    label: '守规矩',
    desc: '按已知规则行事：时间 -1；线索够则理智 +1，不够则 -1',
    time: -1,
  },
  force: {
    id: 'force',
    label: '强闯',
    desc: '不等想明白就冲过去：时间不变，理智 -2',
    time: 0,
    sanity: -2,
  },
  /* 下面两个只在"抉择回合"出现：它们是这一局的方向性选择，
     会一直影响最后落到哪个结局。 */
  careful: {
    id: 'careful',
    label: '谨慎行事',
    desc: '按已知线索走稳妥路线：时间 -1；线索够则理智 +1，不够则 -1；偏向好结局',
    time: -1,
    stance: 1,
  },
  bold: {
    id: 'bold',
    label: '铤而走险',
    desc: '不等确认就押上：时间不变，理智 -1，线索 +1；偏向失败结局',
    time: 0,
    sanity: -1,
    clue: 1,
    stance: -1,
  },
  /* 手里有道具时才出现：用掉一件换回资源 */
  useItem: {
    id: 'useItem',
    label: '用道具',
    desc: '消耗一件在场景里捡到的东西：时间 -1，线索 +2、理智 +1',
    time: -1,
    clue: 2,
    sanity: 1,
  },
  /* 追查真相：只有照做过足够多的规矩、线索也够的时候才出现。
     这是"隐藏真相"这个字段第一次真正参与玩法——之前它只在结算屏被念一遍。 */
  /* v4：有「声音」对你说话时才出现——指认它是「它」装的 */
  expose: {
    id: 'expose',
    label: '识破',
    desc: '指认刚才那个声音是「它」装的：时间 -1；认对了线索 +1、理智 +1，认错了理智 -1',
    time: -1,
  },
  investigate: {
    id: 'investigate',
    label: '追查真相',
    desc: '顺着已经照做的规矩追下去：时间 -2，线索 +1，直接收束到最好结局',
    time: -2,
    clue: 1,
  },
};

/**
 * 隐藏路线有没有解锁。
 *
 * 条件全部来自这份副本自己的内容：
 *   - 至少要有两条规矩（照做了才算数，ruleCursor 推进）
 *   - 线索够拿到最好结局
 *
 * 不满足就不能选「追查真相」——否则"隐藏真相"就成了一个随时可用的保底按钮，
 * 拿它换最好结局太容易，这个机制就没有重量了。
 */
export function hiddenUnlocked(run) {
  const rules = Array.isArray(run?.record?.rules) ? run.record.rules : [];
  if (rules.length < 2) return false;
  if ((run.ruleCursor || 0) < 2) return false;
  if ((run.clue || 0) < RESOURCE_DEFAULTS.clueForBest) return false;
  // v4：开了「它」的局，真相也得从它嘴里拿够
  if (run.adversary && !truthsEnough(run)) return false;
  return run.status === 'playing';
}

/**
 * v4：从「它」那里拿到的「真相」够不够最好结局。没开对手的局永远够（与 v3 一致）。
 * 完全不理它就拿不到真相——所以想赢，你不得不听；又不能全听。
 */
export function truthsEnough(run) {
  if (!run?.adversary) return true;
  return (run.adversary.truths || 0) >= TRUTHS_FOR_BEST;
}

/** 抉择回合才给的两个方向性选项 */
export const STANCE_ACTIONS = ['careful', 'bold'];

const PLAY_TERMS = {
  urban_martial: { sanity: '战意', clue: '情报', item: '战利品', rule: '战术', observe: '侦察', follow: '按战术行动', force: '强攻', investigate: '追查源头' },
  cultivation: { sanity: '心神', clue: '悟机', item: '灵物', rule: '法则', observe: '探查', follow: '依照功法', force: '强行破阵', investigate: '追溯因果' },
};

export function playTerms(record) {
  return PLAY_TERMS[record?.genre] || { sanity: '理智', clue: '线索', item: '残片', rule: '规矩', observe: '观察', follow: '守规矩', force: '强闯', investigate: '追查真相' };
}

function localizePlayText(text, record) {
  if (!record?.genre || record.genre === 'horror') return text;
  const terms = playTerms(record);
  return String(text).replaceAll('理智', terms.sanity).replaceAll('线索', terms.clue)
    .replaceAll('残片', terms.item).replaceAll('规矩', terms.rule)
    .replaceAll('规则判定', `${terms.rule}检定`).replaceAll('规则反噬', `${terms.rule}反噬`)
    .replaceAll('规则', terms.rule);
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** 行动在这个题材里叫什么（观察 / 侦察 / 探查…） */
export function actionLabel(record, id) {
  const terms = playTerms(record);
  if (id === 'observe') return terms.observe;
  if (id === 'follow') return terms.follow;
  if (id === 'force') return terms.force;
  if (id === 'investigate') return terms.investigate;
  return ACTIONS[id]?.label || id;
}

/** 开一局。record 只需要 endings / entities / keyChoices / difficulty 这几项。 */
export function createRun(record, options = {}) {
  const difficulty = String(record?.difficulty || '微恐');
  const difficultyById = { mild: '微恐', thriller: '惊悚', gloomy: '阴沉', nightmare: '极致' };
  const startSanity = DIFFICULTY_SANITY[difficulty] || DIFFICULTY_SANITY[difficultyById[record?.difficultyId]] || DIFFICULTY_SANITY['微恐'];

  /*
   * v4「它」：只有调用方明确要（options.adversary）才开。
   * 老的对局记录里没有对手数据，回放时不开，结果与 v3 逐位一致。
   */
  const advOpt = options.adversary ? (typeof options.adversary === 'object' ? options.adversary : {}) : null;
  const slots = advOpt && Array.isArray(advOpt.slots) ? advOpt.slots.filter((x) => SLOT_IDS.includes(x)) : [];
  const sourceRecord = record;
  record = slots.length ? weaveRecord(record, slots) : record;
  const world = initWorldState(record, options.worldMemory || null);
  const run = {
    record,
    sourceRecord,
    turn: 0,
    sanity: startSanity,
    sanityMax: startSanity,
    time: options.time || RESOURCE_DEFAULTS.time,
    clue: 0,
    clueMax: RESOURCE_DEFAULTS.clueMax,
    bestClue: 0,
    log: [],
    status: 'playing',
    ending: null,
    endingKind: null,
    choicesMade: [],
    // 场景里捡到的东西：只影响资源，不改结局判定，保证回放可复现
    items: [],
    // 抉择的代价累积：冒进和强闯都会加代价，最后落成一条副作用
    cost: 0,
    // 照做过几条规矩：每次成功的"守规矩"吃掉一条，从记录的规则里按顺序取
    ruleCursor: 0,
    // V3.0 动态世界推演状态：世界时钟、NPC 记忆与态度、势力好感度
    world,
  };
  if (advOpt) {
    const memory = advOpt.memory !== undefined ? compactMemory(advOpt.memory) : compactMemory(options.worldMemory?.adversary);
    run.adversary = initAdversary(record, { npcs: world.npcs.map((n) => n.name), memory, slots, runCount: world.runCount });
    // 回放要的全部输入：槽位名 + 开局时它的记忆（意图在每回合追加）
    run.adversaryInit = { slots, memory };
  }
  const terms = playTerms(record);
  run.log.push({ kind: 'start', text: `你踏进「${record?.title || '副本'}」。${terms.sanity} ${startSanity}，时间 ${run.time}。` });
  if (world.runCount > 1) {
    const remembering = world.npcs.filter((n) => n.memories.length > 0);
    const memoHint = remembering.length
      ? `${remembering[0].name}仍记得上一周目的事：「${remembering[0].memories[remembering[0].memories.length - 1]}」`
      : `世界保留了你前 ${world.runCount - 1} 次推演的余波。`;
    run.log.push({ kind: 'memory', text: `第 ${world.runCount} 周目 · ${memoHint}` });
  }
  if (run.adversary) {
    const line = rememberLine(run.adversary, (id) => actionLabel(record, id));
    run.log.push({ kind: 'adversary', text: line || '这里不止你一个。有什么东西在学你走路的样子。' });
  }
  return run;
}

const DEFAULT_PHASES = [
  { phase: '初始阶段', title: '踏入现场' },
  { phase: '第一阶段', title: '异常初现' },
  { phase: '第二阶段', title: '实体介入' },
  { phase: '第三阶段', title: '规则冲突' },
  { phase: '最终阶段', title: '终局逼近' },
];

function attitudeForAffinity(score) {
  if (score >= 35) return '信任';
  if (score >= 10) return '友善';
  if (score <= -35) return '敌对';
  if (score <= -10) return '警惕';
  return '中立';
}

function factionLabelFor(standing) {
  if (standing >= 40) return '结盟';
  if (standing >= 15) return '友善';
  if (standing <= -40) return '敌视';
  if (standing <= -15) return '冷淡';
  return '中立';
}

function factionNameFor(genre) {
  if (genre === 'urban_martial') return '城市防线与武道协会';
  if (genre === 'cultivation') return '宗门秩序与灵脉气运';
  return '场域秩序与留存意识';
}

function initWorldState(record, prevMemory) {
  const phases = Array.isArray(record?.timeline) && record.timeline.length >= 2
    ? record.timeline.map((t, i) => ({ phase: t.phase || `第${i + 1}阶段`, title: t.title || '局势推进', event: t.event || '' }))
    : DEFAULT_PHASES;
  const prevNpcs = prevMemory && typeof prevMemory.npcs === 'object' ? prevMemory.npcs : {};
  const rawEntities = Array.isArray(record?.entities) && record.entities.length
    ? record.entities
    : [{ name: '场域守望者', form: '隐于暗处', behavior: '注视一切越界者', tell: '只在规则被触动时现身' }];

  const npcs = rawEntities.slice(0, 6).map((e) => {
    const name = String(e?.name || '无名实体').trim();
    const prev = prevNpcs[name];
    // 跨周目保留 75% 好感惯性，避免完全重置也避免永久锁死
    const affinity = prev ? clamp(Math.round(Number(prev.affinity || 0) * 0.75), -100, 100) : 0;
    const memories = Array.isArray(prev?.memories) ? prev.memories.slice(-5).map(String) : [];
    return {
      name,
      role: String(e?.form || '').slice(0, 32),
      tell: String(e?.tell || '').slice(0, 60),
      affinity,
      attitude: attitudeForAffinity(affinity),
      memories,
      interactions: Number(prev?.interactions || 0),
    };
  });

  const prevStanding = Number(prevMemory?.factionStanding || 0);
  const standing = clamp(Math.round(prevStanding * 0.8), -100, 100);
  return {
    runCount: Math.max(1, Number(prevMemory?.runCount || 0) + 1),
    clock: {
      phaseIndex: 0,
      phaseLabel: phases[0].phase,
      phaseTitle: phases[0].title,
      totalPhases: phases.length,
      tension: 15,
      phases,
    },
    faction: {
      name: factionNameFor(record?.genre),
      standing,
      label: factionLabelFor(standing),
    },
    npcs,
    unlockedEndings: Array.isArray(prevMemory?.unlockedEndings) ? prevMemory.unlockedEndings.slice(0, 12) : [],
  };
}

function advanceWorldOnTurn(world, actionId, turn) {
  if (!world) return { world: null, phaseEvent: null };
  const phases = world.clock?.phases || DEFAULT_PHASES;
  const nextIdx = Math.min(phases.length - 1, Math.floor(turn / 2));
  const crossed = nextIdx > (world.clock?.phaseIndex ?? 0);
  const aggressive = actionId === 'force' || actionId === 'bold';
  const careful = actionId === 'observe' || actionId === 'follow' || actionId === 'careful';

  const tensionDelta = aggressive ? 14 : careful ? 5 : 8;
  const nextTension = clamp((world.clock?.tension || 15) + tensionDelta, 0, 100);
  const standingDelta = aggressive ? -8 : careful ? 6 : 2;
  const nextStanding = clamp((world.faction?.standing || 0) + standingDelta, -100, 100);

  const activeNpcIdx = world.npcs.length ? (turn - 1) % world.npcs.length : -1;
  const npcs = world.npcs.map((npc, idx) => {
    if (idx !== activeNpcIdx) return npc;
    const delta = aggressive ? -10 : careful ? 7 : 3;
    const affinity = clamp(npc.affinity + delta, -100, 100);
    const memo = aggressive
      ? `第 ${turn} 回合强行试探边界，引起戒备`
      : careful
        ? `第 ${turn} 回合守住规矩并仔细观察`
        : `第 ${turn} 回合与你短暂交锋`;
    const memories = [...npc.memories, memo].slice(-5);
    return { ...npc, affinity, attitude: attitudeForAffinity(affinity), memories };
  });

  const nextWorld = {
    ...world,
    clock: {
      ...world.clock,
      phaseIndex: nextIdx,
      phaseLabel: phases[nextIdx].phase,
      phaseTitle: phases[nextIdx].title,
      tension: nextTension,
    },
    faction: {
      ...world.faction,
      standing: nextStanding,
      label: factionLabelFor(nextStanding),
    },
    npcs,
  };
  const phaseEvent = crossed
    ? `世界时钟推进至【${phases[nextIdx].phase} · ${phases[nextIdx].title}】${phases[nextIdx].event ? `：${phases[nextIdx].event}` : ''}`
    : null;
  return { world: nextWorld, phaseEvent };
}

/** V3.0：把实时 NPC 交涉的结果确定性地写回 run.world，不破坏主回合流程 */
export function applyNpcInteraction(run, npcName, { reply = '', attitudeDelta = 0, memorySnippet = '', clueHint = '' } = {}) {
  if (!run || !run.world) return run;
  const delta = clamp(Math.round(Number(attitudeDelta) || 0), -20, 20);
  const npcs = run.world.npcs.map((npc) => {
    if (npc.name !== npcName) return npc;
    const affinity = clamp(npc.affinity + delta, -100, 100);
    const memories = memorySnippet ? [...npc.memories, String(memorySnippet).slice(0, 80)].slice(-5) : npc.memories;
    return {
      ...npc,
      affinity,
      attitude: attitudeForAffinity(affinity),
      memories,
      interactions: (npc.interactions || 0) + 1,
    };
  });
  const standing = clamp((run.world.faction?.standing || 0) + Math.round(delta / 2), -100, 100);
  const gainClue = clueHint && delta >= 5 && run.clue < run.clueMax ? 1 : 0;
  const nextLog = [
    ...run.log,
    {
      kind: delta < 0 ? 'bad' : 'world',
      text: `【交涉 · ${npcName}】${reply || '对方沉默地注视着你。'}${delta !== 0 ? `（态度 ${delta > 0 ? `+${delta}` : delta}）` : ''}${gainClue ? '（获得额外线索 +1）' : ''}`,
    },
  ];
  return {
    ...run,
    clue: clamp(run.clue + gainClue, 0, run.clueMax),
    bestClue: Math.max(run.bestClue, run.clue + gainClue),
    log: nextLog,
    world: {
      ...run.world,
      faction: { ...run.world.faction, standing, label: factionLabelFor(standing) },
      npcs,
    },
  };
}

/** V3.0：对局结束时提取跨周目世界记忆快照（供持久化到 SQLite） */
export function extractWorldMemorySnapshot(run, prevMemory = null) {
  const npcs = {};
  for (const n of run?.world?.npcs || []) {
    npcs[n.name] = {
      affinity: n.affinity,
      attitude: n.attitude,
      memories: (n.memories || []).slice(-5),
      interactions: n.interactions || 0,
    };
  }
  const prevEndings = Array.isArray(prevMemory?.unlockedEndings) ? prevMemory.unlockedEndings : [];
  const nextEndings = new Set(prevEndings);
  if (run?.ending?.title) nextEndings.add(run.ending.title);
  return {
    runCount: run?.world?.runCount || Math.max(1, Number(prevMemory?.runCount || 0) + 1),
    factionStanding: run?.world?.faction?.standing ?? 0,
    npcs,
    unlockedEndings: Array.from(nextEndings).slice(0, 12),
    lastEnding: run?.ending?.title || '',
    // v4：它记住你这一局的套路；没开对手的局沿用上一份
    ...(run?.adversary
      ? { adversary: nextMemory(run.adversary, run.choicesMade) }
      : prevMemory?.adversary
        ? { adversary: compactMemory(prevMemory.adversary) }
        : {}),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * 这一回合对应哪一条关键选择。
 *
 * 开局一次，之后每 3 回合一次；条数不够就绕回去复用。
 * 抽出来是因为「展示」和「结算」都要用同一个下标，各写一遍迟早对不上。
 */
export function choiceIndexFor(turn, count) {
  if (!count) return -1;
  return (turn === 0 ? 0 : turn === 3 ? 1 : 2) % count;
}

/** 当前回合要面对什么：优先主线选择，其次实体遭遇，都没有就走通用场面 */
export function currentEncounter(run) {
  const enc = baseEncounter(run);
  if (!enc) return enc;
  // v4「它知道你」：中后期在场景里回收你的答案（只有占位符，渲染时才换成你的答案）
  const echo = run.adversary ? personalEchoFor(run.turn, run.adversary.slots) : null;
  const voice = run.adversary?.voice || null;
  return { ...enc, ...(echo ? { echo } : {}), ...(voice ? { voice: { speaker: voice.speaker, line: voice.line, advice: voice.advice } } : {}) };
}

function baseEncounter(run) {
  if (run.status !== 'playing') return null;
  const turn = run.turn;
  const choices = Array.isArray(run.record?.keyChoices) ? run.record.keyChoices : [];
  const entities = Array.isArray(run.record?.entities) ? run.record.entities : [];

  // 开局就是一次主线抉择，之后每 3 回合再来一次（keyChoices 通常 2-3 条）
  const choiceTurn = turn === 0 || turn === 3 || turn === 6;
  if (choiceTurn && choices.length) {
    const item = choices[choiceIndexFor(turn, choices.length)];
    return {
      kind: 'choice',
      title: '抉择',
      text: item.choice,
      hint: item.consequence ? `可能的后果：${item.consequence}` : '',
    };
  }

  if (entities.length) {
    const entity = entities[turn % entities.length];
    return {
      kind: 'entity',
      title: entity.name || '未知实体',
      text: [entity.form, entity.behavior ? `它${entity.behavior}` : ''].filter(Boolean).join('。'),
      hint: run.clue >= RESOURCE_DEFAULTS.clueForRuleCheck && entity.tell ? `你注意到的破绽：${entity.tell}` : '你还看不出它的破绽。',
    };
  }

  const fallback = run.record?.genre === 'cultivation'
    ? { title: '灵脉岔口', text: '两条石阶都沾着新鲜灵露，远处的阵铃每隔一刻响一次。' }
    : run.record?.genre === 'urban_martial'
      ? { title: '街区交界', text: '警戒线外的路灯仍亮着，巡查广播每隔一刻更新一次封锁范围。' }
      : { title: '走廊', text: '走廊尽头又是一段楼梯，你分不清来过几次。' };
  return { kind: 'plain', ...fallback, hint: '' };
}

/** 本回合可用的行动：抉择回合给方向性选项，其余给常规三种 */
export function choicesFor(run) {
  const enc = currentEncounter(run);
  const onChoiceTurn = enc && enc.kind === 'choice';
  const base = onChoiceTurn ? [...STANCE_ACTIONS, 'observe'] : ['observe', 'follow', 'force'];
  // 手里有道具时多一个选项，放在最后
  const withVoice = run.adversary?.voice && !run.adversary.exposed ? [...base, 'expose'] : base;
  const ids = run.items?.length ? [...withVoice, 'useItem'] : withVoice;
  // 隐藏路线解锁时再往后加一个，永远放最后，避免把常规选项挤掉
  const idsFinal = hiddenUnlocked(run) ? [...ids, 'investigate'] : ids;

  return idsFinal.map((id) => {
    const action = ACTIONS[id];
    const label = actionLabel(run.record, id);
    let note = '';
    if (id === 'expose') note = `指认「${run.adversary.voice.speaker}」`;
    if (id === 'follow' || id === 'careful') {
      note =
        run.clue >= RESOURCE_DEFAULTS.clueForRuleCheck
          ? '线索够，心里有底：理智 +1'
          : '线索不够，只能凭感觉：理智 -1';
    }
    return { id, label, desc: localizePlayText(action.desc, run.record), note: localizePlayText(note, run.record) };
  });
}

/**
 * 执行一个行动，返回新的 run（不改传入对象）。
 * 非法行动直接返回原 run，调用方据此忽略。
 */
export function applyChoice(run, actionId, opts = {}) {
  if (run.status !== 'playing') return run;
  const action = ACTIONS[actionId];
  if (!action) return run;
  // 识破只在有声音、它还没被撕掉伪装时合法
  if (actionId === 'expose' && !(run.adversary?.voice && !run.adversary.exposed)) return run;

  const next = {
    ...run,
    turn: run.turn + 1,
    log: [...run.log],
    choicesMade: [...run.choicesMade, actionId],
    // 对手状态整棵复制：引擎对外保持「不改传入对象」
    ...(run.adversary ? { adversary: JSON.parse(JSON.stringify(run.adversary)) } : {}),
  };

  next.time = clamp(next.time + (action.time || 0), 0, 99);
  if (action.clue) next.clue = clamp(next.clue + action.clue, 0, next.clueMax);
  next.bestClue = Math.max(next.bestClue, next.clue);

  if (actionId === 'observe') {
    next.log.push({ kind: 'good', text: `你停下来观察，记下一处细节。（线索 ${next.clue}，时间 ${next.time}）` });
    // 每第 4 回合、且手上不到两件时，从实体附近"捡"到一件东西。
    // 用回合数取模而不是随机：回放只存选择序列，引擎必须完全确定。
    const entityList = Array.isArray(run.record?.entities) ? run.record.entities : [];
    if (entityList.length && next.turn % 4 === 0 && next.items.length < 2) {
      const pick = entityList[next.turn % entityList.length];
      const terms = playTerms(run.record);
      const item = {
        name: `${pick?.name || '无名之物'}的${terms.item}`,
        from: pick?.name || '',
        turn: next.turn,
      };
      next.items = [...next.items, item];
      next.log.push({
        kind: 'item',
        text: `你在${item.from ? `「${item.from}」附近` : '角落里'}捡到一件东西：${item.name}。`,
      });
    }
  } else if (actionId === 'follow') {
    // 守规矩真正的收益，是照做这条副本自己的规则。
    // 规则文本来自 record.rules，所以不同副本的手感真的不一样，而不是只换个标题。
    const rules = Array.isArray(run.record?.rules) ? run.record.rules : [];
    const ruleIndex = Math.min(next.ruleCursor || 0, rules.length - 1);
    const rule = rules.length ? rules[ruleIndex] : null;
    if (run.clue >= RESOURCE_DEFAULTS.clueForRuleCheck) {
      next.sanity = clamp(next.sanity + 1, 0, next.sanityMax);
      // 只算成功的一次：线索不够时照做的不算数，规矩不能白吃
      next.ruleCursor = Math.min(rules.length, (run.ruleCursor || 0) + 1);
      next.log.push({
        kind: 'good',
        text: rule
          ? `你照着「${rule}」做，判断稳得住。（理智 ${next.sanity}，已照做 ${Math.min(next.ruleCursor || 0, rules.length)}/${rules.length} 条）`
          : `你按规则行事，确认了自己的判断。（理智 ${next.sanity}）`,
      });
    } else {
      next.sanity = clamp(next.sanity - 1, 0, next.sanityMax);
      next.log.push({ kind: 'bad', text: `规则你记不全，只能照着猜。（理智 ${next.sanity}）` });
    }
  } else if (actionId === 'force') {
    next.sanity = clamp(next.sanity - 2, 0, next.sanityMax);
    // 强闯是最重的代价：不看清就撞，账最后一起算
    next.cost = clamp((next.cost || 0) + 2, 0, 99);
    next.log.push({ kind: 'bad', text: `你不等想明白就冲了过去，心跳得厉害。（理智 ${next.sanity}）` });
  } else if (actionId === 'careful') {
    // 方向性选择：这一次的取舍会一路影响最后落到哪个结局
    next.stance = (next.stance || 0) + 1;
    if (run.clue >= RESOURCE_DEFAULTS.clueForRuleCheck) {
      next.sanity = clamp(next.sanity + 1, 0, next.sanityMax);
      next.log.push({ kind: 'good', text: `你选了稳妥的那条路，线索对得上。（理智 ${next.sanity}，倾向 ${next.stance > 0 ? '谨慎' : '中立'}）` });
      // 抉择回合上稳妥地按「已知后果」行事：预想得到验证，读懂了更多
      // —— keyChoices[].consequence 以前只当提示念一遍，这是它第一次影响结果
      // 只有抉择回合才算：careful 正常只在那几回合出现，但 applyChoice 不挑回合，
      // 不加这道判断的话任何一次稳妥都能白拿线索
      const items = Array.isArray(run.record?.keyChoices) ? run.record.keyChoices : [];
      const onChoiceTurn = currentEncounter(run)?.kind === 'choice';
      const at = onChoiceTurn ? choiceIndexFor(run.turn, items.length) : -1;
      const picked = at >= 0 ? items[at] : null;
      if (picked?.consequence) {
        next.clue = clamp(next.clue + 1, 0, next.clueMax);
        next.resolvedChoices = [
          ...(next.resolvedChoices || []),
          { choice: picked.choice, consequence: picked.consequence, at: run.turn },
        ];
        next.log.push({
          kind: 'good',
          text: `你按「${picked.consequence}」的判断走，路子和预想对上了。（线索 ${next.clue}）`,
        });
      }
    } else {
      next.sanity = clamp(next.sanity - 1, 0, next.sanityMax);
      next.log.push({ kind: 'bad', text: `你想稳妥，可手里没有能确认的线索。（理智 ${next.sanity}）` });
    }
  } else if (actionId === 'bold') {
    next.stance = (next.stance || 0) - 1;
    // 时间不减，但理智要自己扣：通用分支只处理 time/clue，sanity 一律在分支里算
    next.sanity = clamp(next.sanity - 1, 0, next.sanityMax);
    next.cost = clamp((next.cost || 0) + 1, 0, 99);
    next.log.push({ kind: 'bad', text: `你押了一把，换回一点线索。（理智 ${next.sanity}，线索 ${next.clue}）` });
    // 同一个抉择回合，冒进走的是另一条：不验证预想，也就不拿那一点线索
    const boldItems = Array.isArray(run.record?.keyChoices) ? run.record.keyChoices : [];
    const boldOnChoiceTurn = currentEncounter(run)?.kind === 'choice';
    const boldAt = boldOnChoiceTurn ? choiceIndexFor(run.turn, boldItems.length) : -1;
    const boldPick = boldAt >= 0 ? boldItems[boldAt] : null;
    if (boldPick?.consequence) {
      next.resolvedChoices = [
        ...(next.resolvedChoices || []),
        { choice: boldPick.choice, consequence: boldPick.consequence, at: run.turn, bold: true },
      ];
      next.log.push({
        kind: 'bad',
        text: `你没按「${boldPick.consequence}」的预想走，选了自己那条。`,
      });
    }
  } else if (actionId === 'investigate') {
    // 用进入这次行动之前的状态判断：next 里已经加过这条行动自己的线索，
    // 拿 next 判断会让人差 1 点线索也能解锁
    if (!hiddenUnlocked(run)) {
      return run;
    }
    next.hiddenRevealed = true;
    next.log.push({
      kind: 'hidden',
      text: run.record?.truth
        ? `你顺着照过的规矩追下去，摸到了这份副本的真相：${run.record.truth}`
        : '你顺着照过的规矩追下去，这一路终于连起来了。',
    });
    const ended = finish(next, 'best');
    // 追查出局时把真相放进结局正文：这是"隐藏真相"唯一一次直接作用在结果上
    const base = ended.ending || {};
    return {
      ...ended,
      ending: run.record?.truth ? { ...base, text: run.record.truth } : base,
    };
  } else if (actionId === 'useItem') {
    if (!next.items.length) {
      // 没东西可用就当没发生：不动资源，也不记这一步
      return run;
    }
    const used = next.items[next.items.length - 1];
    next.items = next.items.slice(0, -1);
    next.sanity = clamp(next.sanity + (action.sanity || 0), 0, next.sanityMax);
    next.itemsUsed = [...(next.itemsUsed || []), used];
    next.log.push({
      kind: 'item',
      text: `你用掉了${used.name}，它替你挡下一点动静。（理智 ${next.sanity}，线索 ${next.clue}）`,
    });
  }

  // v4：陷阱、声音、贴身 —— 你的行动落地之后，它的布置开始兑现
  if (next.adversary) {
    const labelOf = (id) => actionLabel(run.record, id);
    const { logs, delta } = resolvePlayerAgainstAdversary(next, actionId, { labelOf });
    next.sanity = clamp(next.sanity + delta.sanity, 0, next.sanityMax);
    next.clue = clamp(next.clue + delta.clue, 0, next.clueMax);
    next.time = clamp(next.time + delta.time, 0, 99);
    if (delta.stance) next.stance = (next.stance || 0) + delta.stance;
    next.bestClue = Math.max(next.bestClue, next.clue);
    next.log.push(...logs);
  }

  // 每 3 回合一次规则判定
  if (next.turn % 3 === 0 && next.sanity > 0) {
    if (next.clue >= RESOURCE_DEFAULTS.clueForRuleCheck) {
      next.sanity = clamp(next.sanity + 1, 0, next.sanityMax);
      next.log.push({ kind: 'rule-good', text: `规则判定：你手里的线索对得上，这一轮站住了。（理智 +1 → ${next.sanity}）` });
    } else {
      next.sanity = clamp(next.sanity - 2, 0, next.sanityMax);
      next.log.push({ kind: 'rule-bad', text: `规则判定：你什么都没看清，规则反噬。（理智 -2 → ${next.sanity}）` });
    }
  }

  // V3.0 动态世界时钟、NPC 态度记忆与势力立场推进（不改动理智/线索核心数值，保持回放完全确定）
  if (next.world) {
    const stepped = advanceWorldOnTurn(next.world, actionId, next.turn);
    next.world = stepped.world;
    if (stepped.phaseEvent) {
      next.log.push({ kind: 'world', text: stepped.phaseEvent });
    }
  }

  if (next.sanity <= 0) {
    return finish(next, 'lost');
  }
  if (next.time <= 0) {
    return finish(next, 'out-of-time');
  }
  // v4：它的回合（只在这一局还没结束时）
  if (next.adversary && !opts.skipAdversaryTurn) {
    const labelOf = (id) => actionLabel(run.record, id);
    const advice = adviceOptionsFor(next);
    const { logs } = adversaryTurn(next, actionId, { intent: opts.intent || null, advice, labelOf });
    next.log.push(...logs);
  }
  if (run.record?.genre && run.record.genre !== 'horror') {
    for (let i = run.log.length; i < next.log.length; i += 1) {
      next.log[i] = { ...next.log[i], text: localizePlayText(next.log[i].text, run.record) };
    }
  }
  return next;
}

/** 下一回合可以被「建议」的行动：只算常规行动，不含识破/道具/追查 */
export function adviceOptionsFor(run) {
  const enc = baseEncounter(run);
  const base = enc && enc.kind === 'choice' ? [...STANCE_ACTIONS, 'observe'] : ['observe', 'follow', 'force'];
  return base.filter((id) => TRAPPABLE.includes(id));
}

/**
 * 给模型看的「它」的视角：玩家下一步要做 actionId 时，它能知道什么。
 * 前端在请求模型意图前调用；返回值不含任何个人答案。
 */
export function adversaryViewFor(run, actionId) {
  if (!run?.adversary || run.status !== 'playing') return null;
  // 先把玩家这一步落地，在「落地后」的状态上让它决策——和 applyChoice 里的时序一致
  const before = applyChoice(run, actionId, { skipAdversaryTurn: true });
  if (before === run || before.status !== 'playing') return null;
  const labelOf = (id) => actionLabel(run.record, id);
  const adv = before.adversary;
  const withSeen = { ...adv, seen: [...adv.seen, { turn: before.turn, action: observeAction(adv, actionId) }] };
  return adversaryView({ ...before, adversary: withSeen }, { advice: adviceOptionsFor(before), labelOf });
}

/**
 * 代价的落点：这一路你欠下的东西，最后会留下什么。
 *
 * 不影响结局档位（那是线索决定的），只影响"离开时身上多了什么"。
 * 这样选择和结果之间多一层：同一个结局，因为走法不同，收尾也不一样。
 */
export function sideEffectFor(cost = 0, genre = 'horror') {
  const n = Math.max(0, Number(cost) || 0);
  if (n === 0) return null;
  if (genre === 'urban_martial') {
    if (n <= 2) return { level: 'light', text: '代价较轻：离场后肌肉仍在发颤，短时间无法稳定运劲。' };
    if (n <= 5) return { level: 'medium', text: '代价明显：气血运行变慢，下一次训练必须从基础调息开始。' };
    return { level: 'heavy', text: '代价沉重：一段时间内无法调动惯用招式，行动记录也留下了你的真实身份。' };
  }
  if (genre === 'cultivation') {
    if (n <= 2) return { level: 'light', text: '代价较轻：离场后灵力运行迟滞，需要静坐一刻才能恢复。' };
    if (n <= 5) return { level: 'medium', text: '代价明显：一缕神识留在阵中，短期内无法完整运转本命功法。' };
    return { level: 'heavy', text: '代价沉重：境界根基出现裂隙，必须偿还一段未结的因果才能修复。' };
  }
  if (n <= 2) return { level: 'light', text: '代价较轻：事后只是有点恍惚，像是少睡了一夜。' };
  if (n <= 5) return { level: 'medium', text: '代价明显：你记得每一步，却记不清自己当时为什么那么做。' };
  return { level: 'heavy', text: '代价沉重：有些东西被留在了里面，再也找不回来。' };
}

/**
 * 下一条还没照做的规矩。
 *
 * 给 UI 用：玩家看到"该照哪条做"，"守规矩"才不是一句空话，
 * 而是有具体目标可以对着做的一步。线索不够时标出来，避免照做后反而被罚。
 */
export function nextRuleFor(run) {
  const rules = Array.isArray(run?.record?.rules) ? run.record.rules : [];
  if (!rules.length) return { done: 0, total: 0, rule: null, knowable: false };
  const done = Math.min(run.ruleCursor || 0, rules.length);
  if (done >= rules.length) return { done, total: rules.length, rule: null, knowable: false };
  return {
    done,
    total: rules.length,
    rule: rules[done],
    knowable: run.clue >= RESOURCE_DEFAULTS.clueForRuleCheck,
  };
}
/**
 * 把这一局的行为，和某条结局的「达成条件」对一下，看匹配上几条。
 *
 * `endings[].condition` 以前只在结算屏被念一遍，玩家玩不到它。
 * 现在用它来挑选落点——条件是中文自然语言，没法精确求值，
 * 所以只做**关键词信号**的匹配：条件里提到的东西，这一局有没有真的做到。
 *
 * 匹配不到就是 0 分，绝不为了凑数而给分——匹配不上时走原来的档位逻辑。
 */
export function endingMatchScore(ending, run) {
  const text = String(ending?.condition || '');
  if (!text) return 0;

  const rules = Array.isArray(run.record?.rules) ? run.record.rules : [];
  const signals = {
    rule: (run.ruleCursor || 0) >= Math.max(2, Math.min(2, rules.length)),
    clueHigh: (run.clue || 0) >= RESOURCE_DEFAULTS.clueForBest,
    clueMid: (run.clue || 0) >= RESOURCE_DEFAULTS.clueForRuleCheck,
    bold: (run.stance || 0) <= -1 || (run.cost || 0) >= 2,
    steady: (run.stance || 0) >= 1 && (run.cost || 0) === 0,
    sawItems: (run.items || []).length > 0,
  };

  const keywords = [
    [/照做|守规矩|按规则|规矩|按战术|遵循招式|遵循功法|遵循法则/, signals.rule],
    [/看清|观察|线索|情报|悟机|阵眼/, signals.clueHigh],
    [/冒进|强闯|冒险|押上|闯过/, signals.bold],
    [/稳妥|谨慎/, signals.steady],
    [/道具|残片|随身|战利品|灵物|法器/, signals.sawItems],
  ];

  // 条件里可能是否定句（"没有看清规则就离开"）。只判关键词本身会反着匹配上，
  // 所以先看关键词前面有没有"没/不/未"，有就要求这个信号是**不成立**才给分。
  const negatedBefore = (text, pattern) => {
    const m = pattern.exec(text);
    if (!m) return false;
    const prefix = text.slice(Math.max(0, m.index - 4), m.index);
    return /没|不|未/.test(prefix);
  };

  return keywords.reduce((score, [pattern, hit]) => {
    const neg = negatedBefore(text, pattern);
    if (!pattern.test(text)) return score;
    return score + (neg ? (!hit ? 1 : 0) : (hit ? 1 : 0));
  }, 0);
}

/** 结算：把结局对到 record.endings 上 */
function finish(run, reason) {
  const endings = Array.isArray(run.record?.endings) ? run.record.endings : [];
  const terms = playTerms(run.record);
  const stance = run.stance || 0;

  let kind;
  if (reason === 'lost') kind = 'lost';
  else if (run.clue >= RESOURCE_DEFAULTS.clueForBest) kind = 'best';
  else if (run.clue >= RESOURCE_DEFAULTS.clueForRuleCheck) kind = 'normal';
  else kind = 'bad';

  // 一路冒进（stance <= -2）拿不到最好结局：线索再多也是撞大运
  if (kind === 'best' && stance <= -2) kind = 'normal';
  // v4：没从「它」嘴里拿够真相，线索再多也只是勉强离开
  const truthShort = kind === 'best' && !truthsEnough(run);
  if (truthShort) kind = 'normal';

  // 结局落点：最好结局固定走第一个；"勉强离开"这一档才由抉择方向决定，
  // 谨慎走第一个、冒进走最后一个 —— 这是"选择真的影响结果"的落点
  let index;
  if (kind === 'best') index = 0;
  else if (kind === 'normal') index = stance >= 0 ? 0 : Math.max(0, endings.length - 1);
  else index = Math.max(0, endings.length - 1);

  /**
   * 「勉强离开」这一档本来只看倾向，现在先试着用达成条件来挑：
   * 如果某个结局的条件和你这一局的行为对上了，就落到那个结局上。
   * 其他档位不动——最好/最坏/失败都是明确的档，不该被关键词改写。
   */
  let matchedEnding = null;
  if (kind === 'normal' && endings.length > 2) {
    const scored = endings
      .map((item, at) => ({ item, at, score: endingMatchScore(item, run) }))
      .filter((entry) => entry.score > 0);
    if (scored.length) {
      scored.sort((a, b) => b.score - a.score || (stance >= 0 ? a.at - b.at : b.at - a.at));
      matchedEnding = scored[0];
      index = scored[0].at;
    }
  }

  const ending = endings[index] || null;

  const label = {
    lost: `${terms.sanity}耗尽`,
    best: `带着足够${terms.clue}离开`,
    normal: stance >= 0 ? '勉强离开' : '侥幸离开（冒进）',
    bad: '空手而归',
  }[kind];

  const sideEffect = sideEffectFor(run.cost || 0, run.record?.genre);
  const finalLog = [
      ...run.log,
      {
        kind: 'end',
        text: `结算：${label}（${terms.clue} ${run.clue}，剩余时间 ${run.time}，${terms.sanity} ${run.sanity}，倾向 ${
          stance > 0 ? `谨慎 +${stance}` : stance < 0 ? `冒进 ${stance}` : '中立'
        }）`,
      },
      ...(matchedEnding
        ? [{ kind: 'match', text: `你走到了「${matchedEnding.item.title}」——这一路的做法对上了它的条件：${matchedEnding.item.condition}` }]
        : []),
      ...(sideEffect ? [{ kind: 'cost', text: `代价 ${run.cost}：${sideEffect.text}` }] : []),
      ...(truthShort
        ? [{ kind: 'match', text: `线索够了，可你只从它嘴里拿到 ${run.adversary.truths || 0}/${TRUTHS_FOR_BEST} 条真相——最好的那条路，只有它知道。` }]
        : []),
    ];
  // v4：结局揭示——它这一局到底做了什么、骗了你什么
  const reveal = run.adversary ? buildReveal(run.adversary) : null;
  if (reveal) {
    finalLog.push({
      kind: 'reveal',
      text: reveal.betrayed
        ? `它一直装成「${reveal.disguise}」。你信了它 ${reveal.trust} 次，然后它在那一刻背叛了你。`
        : reveal.exposed
          ? `你认出了它装的「${reveal.disguise}」。它说过 ${reveal.lies} 句假话，你上当 ${reveal.fooled} 次。`
          : `直到最后你也没认出来：它一直是「${reveal.disguise}」。它说过 ${reveal.lies} 句假话，你上当 ${reveal.fooled} 次。`,
    });
  }
  return {
    ...run,
    status: 'ended',
    endingKind: kind,
    ending,
    sideEffect,
    reveal,
    log: run.record?.genre && run.record.genre !== 'horror'
      ? finalLog.map((entry) => ({ ...entry, text: localizePlayText(entry.text, run.record) }))
      : finalLog,
  };
}

/** 给 UI 用的状态摘要 */
export function summarize(run) {
  return {
    turn: run.turn,
    sanity: run.sanity,
    sanityMax: run.sanityMax,
    time: run.time,
    clue: run.clue,
    clueMax: run.clueMax,
    status: run.status,
    endingKind: run.endingKind,
    ending: run.ending,
  };
}

/**
 * 按选择序列重演一局。
 *
 * 回放功能就靠它：引擎是确定性的，同样的序列必然得到同样的结局，
 * 所以记录里只存 choices 就够了，不需要存每一回合的快照。
 */
export function applySequence(record, choices = [], adversary = null) {
  // adversary：{ slots, memory, intents } —— 对局记录里存的那份；没有就按 v3 规则重演
  let run = createRun(record, adversary ? { adversary: { slots: adversary.slots || [], memory: adversary.memory ?? null } } : {});
  const intents = Array.isArray(adversary?.intents) ? adversary.intents : [];
  choices.forEach((action, i) => {
    if (run.status !== 'playing') return;
    run = applyChoice(run, action, { intent: intents[i] || null });
  });
  return run;
}

/** 对局记录里要存的对手数据（回放用）。没开对手返回 null */
export function adversaryRecordOf(run) {
  if (!run?.adversary || !run.adversaryInit) return null;
  return {
    slots: run.adversaryInit.slots,
    memory: run.adversaryInit.memory,
    intents: run.adversary.intents.slice(0, run.choicesMade.length).map((x) => x || null),
  };
}

/** 重演到第 step 步（不含 step 本身），用于逐步回放 */
export function replayToStep(record, choices = [], step = 0, adversary = null) {
  const safeStep = Math.max(0, Math.min(choices.length, step));
  return applySequence(record, choices.slice(0, safeStep), adversary);
}

/**
 * 一个"稳妥打法"的参考解，用来在测试里验证游戏可通关、
 * 也用来确认它不是随便点都能赢。
 */
export function referenceRun(record) {
  let run = createRun(record);
  // 观察两次拿够线索，之后守规矩维持理智，时间耗尽结算
  const plan = ['observe', 'observe', 'follow', 'follow', 'observe', 'follow', 'follow', 'observe', 'follow', 'follow'];
  for (const action of plan) {
    if (run.status !== 'playing') break;
    run = applyChoice(run, action);
  }
  return run;
}









