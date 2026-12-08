/**
 * routes/world.mjs —— V3.0 跨周目动态世界记忆 & NPC 实时交涉。
 */

import { CFG, RECORD_BODY_BYTES } from '../config.mjs';
import { getWorldState, saveWorldState, resetWorldState } from '../db.mjs';
import { buildNpcInteractPrompt } from '../prompt.mjs';
import { extractJson } from '../validate.mjs';
import { clientIp, readJsonBody, rejectCrossOrigin, sendJson } from '../lib/http.mjs';
import { callUpstream } from '../lib/upstream.mjs';
import { rateAllow, assistTake } from '../lib/quota.mjs';

/** scope 键：去空白，最长 80 字 */
const scopeKey = (value) => String(value || '').trim().slice(0, 80);

/** /api/world-state  GET ?scope= | PUT {scope,state} | DELETE ?scope= */
export async function handleWorldState(req, res, user, query) {
  if (req.method === 'GET') {
    const scope = scopeKey(query.get('scope'));
    if (!scope) {
      sendJson(res, 400, { ok: false, kind: 'badinput' });
      return;
    }
    sendJson(res, 200, { ok: true, state: getWorldState(user.id, scope) });
    return;
  }
  if (rejectCrossOrigin(req, res)) return;
  if (req.method === 'PUT') {
    const body = await readJsonBody(req, res);
    if (body === undefined) return;
    const scope = scopeKey(body?.scope);
    if (!scope || !body?.state || typeof body.state !== 'object') {
      sendJson(res, 400, { ok: false, kind: 'badinput' });
      return;
    }
    if (!saveWorldState(user.id, scope, body.state)) {
      sendJson(res, 413, { ok: false, kind: 'too-large', message: '世界状态过大' });
      return;
    }
    sendJson(res, 200, { ok: true });
    return;
  }
  if (req.method === 'DELETE') {
    const scope = scopeKey(query.get('scope'));
    if (!scope) {
      sendJson(res, 400, { ok: false, kind: 'badinput' });
      return;
    }
    resetWorldState(user.id, scope);
    sendJson(res, 200, { ok: true });
    return;
  }
  sendJson(res, 405, { ok: false, kind: 'badinput' });
}

/** 没有模型 / 模型失败时的确定性回应，保证交涉永远有反馈 */
export function deterministicNpcFallback(npcState, playerMessage) {
  const msg = String(playerMessage || '');
  const friendly = /善意|合作|交易|帮忙|请教|遵守|规矩|线索/.test(msg);
  const hostile = /威胁|强闯|逼问|破坏|无视|攻击/.test(msg);
  const delta = hostile ? -8 : friendly ? 6 : 2;
  const attitude = npcState?.attitude || '中立';
  const name = npcState?.name || '守望者';
  const mem = npcState?.memories?.length ? `（它似乎还记得：${npcState.memories[npcState.memories.length - 1]}）` : '';
  const reply = hostile
    ? `${name}的目光骤然冷了下来，脚步向你逼近半寸，空气里多了一丝压迫感。${mem}`
    : friendly
      ? `${name}微微颔首，沉默片刻后压低声音提醒你留意脚下与时间的变化。${mem}`
      : `${name}没有正面回答，只是顺着你的话停顿了半拍，像是在掂量你的分量。${mem}`;
  const clueHint = friendly && (attitude === '友善' || attitude === '信任') && npcState?.tell
    ? `隐约看出端倪：${npcState.tell}`
    : '';
  return {
    reply,
    attitudeDelta: delta,
    memorySnippet: `玩家交涉：「${msg.slice(0, 18) || '试探'}」`,
    clueHint,
  };
}

const asObject = (v) => (v && typeof v === 'object' ? v : null);

export async function handleNpcInteract(req, res, user) {
  if (rejectCrossOrigin(req, res)) return;
  // 请求里带整份副本，16KB 不够
  const body = await readJsonBody(req, res, { maxBytes: RECORD_BODY_BYTES });
  if (body === undefined) return;

  const record = asObject(body?.record);
  const npcState = asObject(body?.npcState);
  const worldClock = asObject(body?.worldClock) || {};
  const faction = asObject(body?.faction) || {};
  const message = String(body?.message || '').trim().slice(0, 200);
  if (!record || !npcState || !message) {
    sendJson(res, 400, { ok: false, kind: 'badinput', message: '缺少交涉对象或对话内容' });
    return;
  }

  const fallback = () => sendJson(res, 200, { ok: true, mode: 'deterministic', ...deterministicNpcFallback(npcState, message) });

  if (!CFG.configured) {
    fallback();
    return;
  }

  const ip = clientIp(req);
  if (!rateAllow(ip)) {
    sendJson(res, 429, { ok: false, kind: 'ratelimit', message: '交涉太频繁，请稍后再试' });
    return;
  }
  if (!assistTake()) {
    fallback();
    return;
  }

  const { system, user: userPrompt } = buildNpcInteractPrompt(record, npcState, worldClock, faction, message);
  const up = await callUpstream(system, userPrompt);
  if (!up.ok) {
    fallback();
    return;
  }
  const parsed = extractJson(up.text);
  if (!parsed || typeof parsed !== 'object' || !String(parsed.reply || '').trim()) {
    fallback();
    return;
  }

  const attitudeDelta = Math.max(-15, Math.min(15, Math.round(Number(parsed.attitudeDelta) || 0)));
  console.log(`[dread] V3 NPC交涉 user=${user.username} npc=${npcState.name} delta=${attitudeDelta}`);
  sendJson(res, 200, {
    ok: true,
    mode: 'ai',
    reply: String(parsed.reply).trim().slice(0, 220),
    attitudeDelta,
    memorySnippet: String(parsed.memorySnippet || `交涉：${message.slice(0, 18)}`).trim().slice(0, 80),
    clueHint: String(parsed.clueHint || '').trim().slice(0, 120),
  });
}
