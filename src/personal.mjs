// @ts-check
/**
 * personal.mjs —— 「它知道你」：开局问卷、答案清洗、占位符渲染。
 *
 * 前端、服务端、试玩引擎共用这一份（纯函数，不碰 DOM / 存储 / 网络）。
 *
 * ── 隐私设计 ─────────────────────────────────────────────────────────
 * 玩家的答案**从不进入副本数据，也从不发给模型**。
 * 副本、对局记录、模型输出里只出现占位符（如 {{P.name}}），
 * 只有在玩家自己的屏幕上渲染时才换成真实答案。于是：
 *   - 分享页、导出文件、对局记录天然不含答案（里面只有占位符，渲染时换成「某个人」这类泛称）；
 *   - 提示词注入无从谈起：答案根本不在提示词里；
 *   - 清除答案 = 删掉本机那一份（登录后再删服务端那一份），历史对局自动「失忆」。
 *
 * 答案仍然要清洗：它会被插进页面文字、会存到服务端，长度和字符集都要收紧。
 */

/**
 * 问卷题目。看起来平常，是故意的。
 * kind=number 的题只收 1–99 的整数。
 * @type {ReadonlyArray<{ id: string, q: string, hint: string, kind: 'text' | 'number', max: number, redacted: string }>}
 */
export const QUESTIONS = Object.freeze([
  { id: 'floor', q: '小时候住的那套房子，在几楼？', hint: '填一个数字', kind: 'number', max: 2, redacted: '某' },
  { id: 'sound', q: '哪种声音会让你半夜醒过来？', hint: '比如：滴水声、电梯到站的叮', kind: 'text', max: 12, redacted: '某种声音' },
  { id: 'name', q: '一个很久没联系的人，你以前怎么叫 TA？', hint: '小名、外号都行', kind: 'text', max: 8, redacted: '某个人' },
  { id: 'road', q: '你常走的一条路，叫什么？', hint: '路名，或者「学校后门那条」', kind: 'text', max: 12, redacted: '那条路' },
  { id: 'door', q: '家里哪扇门，你总是忘了关？', hint: '比如：阳台门、冰箱门', kind: 'text', max: 8, redacted: '那扇门' },
  { id: 'hour', q: '你通常几点才睡着？', hint: '填一个钟点，0–23', kind: 'number', max: 2, redacted: '深夜' },
]);

export const SLOT_IDS = Object.freeze(QUESTIONS.map((q) => q.id));
const BY_ID = Object.fromEntries(QUESTIONS.map((q) => [q.id, q]));

/** 占位符：{{P.name}}。只认这几个槽位，别的花括号一律不当占位符 */
export const TOKEN_RE = /\{\{P\.(floor|sound|name|road|door|hour)\}\}/g;
export const token = (/** @type {string} */ id) => `{{P.${id}}}`;

/**
 * 清洗一个答案。返回 '' 表示无效（等同没填）。
 *
 * 只留中文、字母、数字、空格和少量常见标点；去掉一切能构成标记或模板的字符
 * （< > { } ` $ \ 引号等）和控制字符。长度按题目截断。
 * @param {string} id
 * @param {unknown} value
 */
export function sanitizeAnswer(id, value) {
  const q = BY_ID[id];
  if (!q) return '';
  let s = String(value ?? '').normalize('NFKC');
  if (q.kind === 'number') {
    const m = s.match(/\d{1,3}/);
    if (!m) return '';
    const n = Number(m[0]);
    if (id === 'hour') return n >= 0 && n <= 23 ? String(n) : '';
    return n >= 1 && n <= 99 ? String(n) : '';
  }
  s = s
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/[^\p{Script=Han}\p{L}\p{N} ·、，。！？\-_]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(s).slice(0, q.max).join('').trim();
}

/**
 * 清洗整份答案。未知字段丢弃，空答案丢弃。
 * @param {unknown} raw
 * @returns {Record<string, string>}
 */
export function sanitizeProfile(raw) {
  /** @type {Record<string, string>} */
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const id of SLOT_IDS) {
    const v = sanitizeAnswer(id, /** @type {any} */ (raw)[id]);
    if (v) out[id] = v;
  }
  return out;
}

/** 填了哪些槽位（只有名字，不含答案）。引擎和对局记录只拿这个 */
export function slotsOf(/** @type {Record<string,string> | null | undefined} */ profile) {
  return SLOT_IDS.filter((id) => profile && profile[id]);
}

/**
 * 把占位符换成文字。
 * profile 为空 → 换成泛称（分享页 / 导出 / 别人看你的回放都走这条）。
 * 返回的是纯文本，调用方照常做 HTML 转义。
 * @param {unknown} text
 * @param {Record<string,string> | null | undefined} profile
 */
export function renderTokens(text, profile) {
  return String(text ?? '').replace(TOKEN_RE, (_, id) => {
    const v = profile && profile[id] ? profile[id] : '';
    return v || BY_ID[id].redacted;
  });
}

/** 把所有占位符换成泛称：分享页 / 导出前对任意 JSON 结构做一遍 */
export function redactDeep(/** @type {any} */ value) {
  if (typeof value === 'string') return renderTokens(value, null);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value && typeof value === 'object') {
    /** @type {Record<string, any>} */
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v);
    return out;
  }
  return value;
}

/**
 * 模型输出里的占位符清理：只保留允许的槽位，其余 {{...}} 全删。
 * @param {unknown} text
 * @param {ReadonlyArray<string>} allowed
 */
export function keepAllowedTokens(text, allowed = SLOT_IDS) {
  return String(text ?? '').replace(/\{\{\s*([^{}]{0,24})\s*\}\}/g, (m, inner) => {
    const mm = /^P\.(\w+)$/.exec(String(inner).trim());
    return mm && allowed.includes(mm[1]) ? token(mm[1]) : '';
  });
}

/* ── 回收点：开局后在哪些地方「想起」你 ───────────────────────────── */

/**
 * 给这一局织进个人化内容：返回一份副本的浅拷贝，原副本不动。
 *
 * 只用占位符，不碰答案本身 —— 所以这份拷贝写进对局记录、拿去回放都不会泄露。
 * 位置都选在中后期，开头几回合一切正常，是故意的。
 * @param {any} record
 * @param {ReadonlyArray<string>} slots
 */
export function weaveRecord(record, slots) {
  if (!record || !slots || !slots.length) return record;
  const has = (/** @type {string} */ id) => slots.includes(id);
  const rules = Array.isArray(record.rules) ? [...record.rules] : [];
  // 第三条规矩：玩家照做到这里时，已经过了好几回合
  if (has('sound')) {
    rules.splice(Math.min(2, rules.length), 0, `听见${token('sound')}时，不要回头，也不要数它响了几下。`);
  } else if (has('door')) {
    rules.splice(Math.min(2, rules.length), 0, `${token('door')}要关好。你知道你总是忘。`);
  }
  if (has('hour') && rules.length >= 3) {
    rules.push(`${token('hour')}点以后，不要回应任何叫你小名的声音。`);
  }
  return { ...record, rules, personalSlots: [...slots] };
}

/**
 * 某一回合的环境回收（门牌、广播、墙上的字）。确定性：只看回合与槽位。
 * @param {number} turn
 * @param {ReadonlyArray<string>} slots
 * @returns {string | null}
 */
export function personalEchoFor(turn, slots) {
  if (!slots || !slots.length) return null;
  const has = (/** @type {string} */ id) => slots.includes(id);
  if (turn === 4 && has('floor')) return `你抬头看门牌：${token('floor')}0${(turn % 7) + 1}。和你小时候住的那层，是同一层。`;
  if (turn === 5 && has('road')) return `墙上的指示牌被人用指甲刻过，只剩几个字还看得清：「${token('road')}」。`;
  if (turn === 6 && has('sound')) return `走廊尽头传来${token('sound')}。一下，又一下。你没数，但它好像在等你数。`;
  if (turn === 7 && has('door')) return `身后的${token('door')}开着。你记得出门前关过。`;
  if (turn === 8 && has('hour')) return `墙上的钟停在 ${token('hour')} 点。你每天差不多就是这个时候才睡着。`;
  return null;
}
