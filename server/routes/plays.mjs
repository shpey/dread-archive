/**
 * routes/plays.mjs —— 对局记录与战绩。
 */

import { beijingDayKey, beijingMinuteOfDay } from '../daykey.mjs';
import {
  findCaseForUser,
  findSharePayload,
  insertPlay,
  listPlays,
  playStats,
  casePopularity,
  unlockedEndings,
  listPlaysByDay,
  dailyStats,
  bestPlayForCase,
  bestPlayForDay,
  playSummary,
  dailySummary,
  seriesOverview,
} from '../db.mjs';
import { clip } from '../input.mjs';
import { ACTIONS } from '../../src/play-engine.mjs';
import { readJsonBody, rejectCrossOrigin, sendJson } from '../lib/http.mjs';
import { compactMemory } from '../../src/adversary.mjs';
import { SLOT_IDS } from '../../src/personal.mjs';
import { cleanIntent } from './adversary.mjs';

/**
 * v4：对局里「它」的回放数据。只收结构化的东西：槽位名、压缩后的记忆、清洗过的意图。
 * 不合法 → undefined（整局拒收）；没传 → null（老客户端 / 没开对手）。
 */
export function cleanAdversaryRecord(raw, choiceCount) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const slots = Array.isArray(raw.slots) ? raw.slots.map(String) : [];
  if (slots.length > SLOT_IDS.length || !slots.every((x) => SLOT_IDS.includes(x))) return undefined;
  const intents = Array.isArray(raw.intents) ? raw.intents : [];
  if (intents.length > choiceCount) return undefined;
  const cleaned = intents.map((it) => (it === null ? null : cleanIntent(it, slots)));
  if (cleaned.some((it, i) => it === null && intents[i] !== null)) return undefined;
  return { slots, memory: compactMemory(raw.memory), intents: cleaned };
}

// 直接取引擎的行动表：之前手抄的白名单漏了 useItem / investigate，
// 用过道具或追查真相的对局一律 400，前端还不提示
export const PLAY_ACTIONS = new Set(Object.keys(ACTIONS));
export const PLAY_ENDINGS = new Set(['best', 'normal', 'bad', 'lost']);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function toCount(value, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const int = Math.trunc(n);
  if (int < 0 || int > max) return null;
  return int;
}

export async function handlePlayCreate(req, res, user) {
  if (rejectCrossOrigin(req, res)) return;
  const body = await readJsonBody(req, res);
  if (body === undefined) return;

  const choices = Array.isArray(body?.choices) ? body.choices : null;
  if (!choices || choices.length < 1 || choices.length > 64) {
    sendJson(res, 400, { ok: false, kind: 'badinput', message: '选择序列不合法' });
    return;
  }
  if (!choices.every((id) => PLAY_ACTIONS.has(String(id)))) {
    sendJson(res, 400, { ok: false, kind: 'badinput', message: '出现了未知行动' });
    return;
  }
  const adversary = cleanAdversaryRecord(body?.adversary, choices.length);
  if (adversary === undefined) {
    sendJson(res, 400, { ok: false, kind: 'badinput', message: '对手数据不合法' });
    return;
  }
  const endingKind = String(body?.endingKind || '');
  if (!PLAY_ENDINGS.has(endingKind)) {
    sendJson(res, 400, { ok: false, kind: 'badinput', message: '结局类型不合法' });
    return;
  }

  const turns = toCount(body?.turns, 1000);
  const clue = toCount(body?.clue, 100);
  const sanity = toCount(body?.sanity, 100);
  const timeLeft = toCount(body?.timeLeft, 1000);
  if (turns === null || clue === null || sanity === null || timeLeft === null) {
    sendJson(res, 400, { ok: false, kind: 'badinput', message: '结算数值不合法' });
    return;
  }

  // caseKey 要么为空（本地样例），要么必须是自己的副本 ——
  // 否则别人可以把对局记录挂到你的副本上，把战绩统计污染掉。
  // 例外：分享链接的持有者可以用 shareToken 记一局（分享出去就是为了让人玩）。
  let caseKey = body?.caseKey ? String(body.caseKey) : null;
  const shareToken = body?.shareToken ? String(body.shareToken) : null;
  // 每日副本：不接受任何 caseKey（全站同一份，由前端按日期确定内容）
  const challengeDay = body?.challengeDay ? String(body.challengeDay) : null;
  if (challengeDay) {
    if (!DAY_RE.test(challengeDay)) {
      sendJson(res, 400, { ok: false, kind: 'badinput', message: '日期格式不对' });
      return;
    }
    /**
     * 允许"昨天"的每日副本在零点后 10 分钟内结算。
     * 23:58 开局、00:01 结束的玩家不该因为跨天白玩一局。
     */
    const today = beijingDayKey();
    const yesterday = beijingDayKey(Date.now() - 24 * 3600 * 1000);
    const graceYesterday = challengeDay === yesterday && beijingMinuteOfDay() < 10;
    if (challengeDay !== today && !graceYesterday) {
      sendJson(res, 400, { ok: false, kind: 'badinput', message: '只能记录今天的每日副本' });
      return;
    }
    if (caseKey || shareToken) {
      sendJson(res, 400, { ok: false, kind: 'badinput', message: '每日副本不能挂到具体副本上' });
      return;
    }
  } else if (caseKey) {
    const owned = findCaseForUser(caseKey, user.id);
    if (!owned) {
      sendJson(res, 404, { ok: false, kind: 'not-found' });
      return;
    }
  } else if (shareToken) {
    const shared = findSharePayload(shareToken);
    if (!shared) {
      sendJson(res, 404, { ok: false, kind: 'not-found' });
      return;
    }
    caseKey = shared.caseKey;
  }

  const id = insertPlay({
    caseKey,
    challengeDay,
    userId: user.id,
    recordId: clip(body?.recordId, 24),
    title: clip(body?.title, 60),
    difficulty: clip(body?.difficulty, 12),
    choices,
    turns,
    clue,
    sanity,
    timeLeft,
    endingKind,
    endingTitle: clip(body?.endingTitle, 40),
    adversary,
  });

  sendJson(res, 200, { ok: true, id });
}

export function handlePlayList(req, res, user, caseKey, shareToken, day) {
  // 每日副本：按天返回"我的记录 + 全站战况"
  if (day) {
    if (!DAY_RE.test(day)) {
      sendJson(res, 400, { ok: false, kind: 'badinput' });
      return;
    }
    sendJson(res, 200, {
      ok: true,
      day,
      plays: listPlaysByDay(user.id, day),
      daily: dailyStats(day),
      best: bestPlayForDay(user.id, day),
    });
    return;
  }

  // 分享页上玩的人没有 caseKey，用 token 反解
  let resolved = caseKey;
  if (!resolved && shareToken) {
    const shared = findSharePayload(shareToken);
    if (!shared) {
      sendJson(res, 404, { ok: false, kind: 'not-found' });
      return;
    }
    resolved = shared.caseKey;
  }

  const plays = listPlays(user.id, { caseKey: resolved, limit: 30 });
  sendJson(res, 200, {
    ok: true,
    plays,
    stats: resolved ? playStats(user.id, resolved) : null,
    popularity: resolved ? casePopularity(resolved) : null,
    unlocked: resolved ? unlockedEndings(user.id, resolved) : [],
    best: resolved ? bestPlayForCase(user.id, resolved) : null,
  });
}

/** GET /api/plays/summary —— 战绩册总览 */
export function handlePlaySummary(req, res, user) {
  sendJson(res, 200, {
    ok: true,
    cases: playSummary(user.id),
    daily: dailySummary(user.id),
    series: seriesOverview(user.id),
  });
}
