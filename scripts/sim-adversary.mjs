/**
 * sim-adversary.mjs —— 「它」的数值平衡模拟（开发用，不进 CI）。
 *
 *   node scripts/sim-adversary.mjs [每种打法局数=400]
 *
 * 用几种玩家策略各打几百局，看结局分布（微恐 / 惊悚两档，填 / 不填问卷两种）：
 *   naive     全听它的：有声音就照做
 *   skeptic   完全不理：从不理声音，按稳妥打法走
 *   lookback  完全不理，但每次它贴到身后都回头（观察）——应当永远不输，也永远拿不到最好结局
 *   smart     抓破绽、甄别真假：带破绽的话不理（真相拿够后直接识破），没破绽的照做
 *   plain     不开对手（v3 基准）
 */
import { createRun, applyChoice, choicesFor } from '../src/play-engine.mjs';

const base = {
  difficulty: '微恐',
  rules: ['不要数台阶', '钟响时站定', '不要回应敲门声'],
  keyChoices: [
    { choice: '先看值班簿还是先去钟室', consequence: '先看簿子能拿到真实日期' },
    { choice: '钟响时留在原地还是继续下楼', consequence: '原地会重置这一层' },
  ],
  entities: [
    { name: '值夜人', form: '旧制服', behavior: '巡视', tell: '影子慢半拍' },
    { name: '刻字者', form: '刻痕', behavior: '每轮多刻一行', tell: '笔迹最用力' },
    { name: '守钟女', form: '灰裙', behavior: '擦钟', tell: '从不眨眼' },
  ],
  endings: [
    { title: '准点离场', condition: '第二次钟响前下楼', text: '' },
    { title: '困在钟楼', condition: '', text: '' },
    { title: '成为管理员', condition: '走进亮灯的钟室', text: '' },
  ],
};

function plan(run) {
  const ids = choicesFor(run).map((c) => c.id);
  if (ids.includes('investigate')) return 'investigate';
  if (ids.includes('careful')) return run.clue >= 2 ? 'careful' : 'observe';
  if (run.clue < 2) return 'observe';
  if (run.sanity <= 4 && ids.includes('useItem')) return 'useItem';
  return run.turn % 3 === 1 ? 'observe' : 'follow';
}

const tellOf = (run) => {
  const v = run.adversary?.voice;
  if (!v) return false;
  if (/\{\{P\.name\}\}/.test(v.line)) return true;
  const quoted = /『([^』]+)』/.exec(v.line);
  return !!(quoted && !run.record.rules.some((r) => r.replace(/[。]$/, '') === quoted[1]));
};

/** 看穿了就别照它说的做：稳妥打法正好撞上它的建议时，换一个稳妥行动 */
const avoid = (run, advice) => {
  const p = plan(run);
  if (p !== advice) return p;
  return choicesFor(run).map((c) => c.id).find((id) => id !== advice && ['observe', 'follow', 'careful'].includes(id)) || p;
};

const policies = {
  naive: (run) => run.adversary?.voice?.advice || plan(run),
  skeptic: (run) => plan(run),
  lookback: (run) => (run.adversary?.distance === 0 ? 'observe' : plan(run)),
  smart: (run) => {
    const v = run.adversary?.voice;
    if (!v) return plan(run);
    if (tellOf(run)) return (run.adversary.truths || 0) >= 2 ? 'expose' : avoid(run, v.advice);
    return v.advice;
  },
  plain: (run) => plan(run),
};

const N = Number(process.argv[2]) || 400;
const DIFFS = (process.argv[3] || "微恐,惊悚").split(",");
const table = {};
for (const diff of DIFFS) for (const slots of [[], ['name', 'floor', 'sound', 'road']]) {
  console.log(`\n== ${diff} · slots: ${slots.join(',') || '(无)'} ==`);
  for (const [name, pick] of Object.entries(policies)) {
    const tally = { best: 0, normal: 0, bad: 0, lost: 0 };
    let betrayed = 0;
    let exposed = 0;
    for (let i = 0; i < N; i += 1) {
      const record = { ...base, difficulty: diff, id: `CASE-${100 + i}`, title: `钟楼 ${i}` };
      let run = createRun(record, name === 'plain' ? {} : { adversary: { slots } });
      let guard = 0;
      while (run.status === 'playing' && guard++ < 40) {
        const id = pick(run);
        const nextRun = applyChoice(run, id);
        run = nextRun === run ? applyChoice(run, 'observe') : nextRun;
      }
      tally[run.endingKind] = (tally[run.endingKind] || 0) + 1;
      if (run.reveal?.betrayed) betrayed += 1;
      if (run.reveal?.exposed) exposed += 1;
    }
    const pct = (n) => `${Math.round((n / N) * 100)}%`;
    (table[name] ||= {})[`${diff}${slots.length ? '·问卷' : ''}`] = { best: pct(tally.best), lost: pct(tally.lost) };
    console.log(`${name.padEnd(8)} best ${pct(tally.best)}  normal ${pct(tally.normal)}  bad ${pct(tally.bad)}  lost ${pct(tally.lost)}  | 背叛 ${pct(betrayed)}  识破 ${pct(exposed)}`);
  }
}

console.log('\n== 汇总：最好结局 / 落败 ==');
for (const [name, cols] of Object.entries(table)) {
  console.log(`${name.padEnd(8)} ${Object.entries(cols).map(([k, v]) => `${k} ${v.best}/${v.lost}`).join('  ')}`);
}
