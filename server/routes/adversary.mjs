/**
 * routes/adversary.mjs —— v4「它」的模型意图 + 「它知道你」的问卷答案。
 *
 *   POST   /api/play/adversary   { view }  → { ok, mode: 'ai' | 'rule', intent, reason? }
 *   GET    /api/profile                    → { ok, answers | null }
 *   PUT    /api/profile          { answers } → { ok, answers }
 *   DELETE /api/profile                    → { ok, deleted }
 *
 * 意图接口永远 200：没配模型、额度用尽、模型超时或胡说，都返回 mode='rule'，
 * 前端改用启发式对手，游戏不中断。返回的意图只做结构清洗；合法性由前端引擎按实时状态再裁一次。
 */

import { CFG } from '../config.mjs';
import { buildAdversaryPrompt } from '../prompt.mjs';
import { extractJson } from '../validate.mjs';
import { clientIp, readJsonBody, rejectCrossOrigin, sendJson } from '../lib/http.mjs';
import { callUpstream } from '../lib/upstream.mjs';
import { adversaryTake } from '../lib/quota.mjs';
import { ADV_ACTS, cleanLine } from '../../src/adversary.mjs';
import { ACTIONS } from '../../src/play-engine.mjs';
import { sanitizeProfile, SLOT_IDS } from '../../src/personal.mjs';
import { getProfile, saveProfile, deleteProfile } from '../db.mjs';

/** 「它」每回合等模型的上限。等太久不如降级 */
export const ADVERSARY_TIMEOUT_MS = 8000;

/**
 * 把客户端传来的视图收紧成有界的纯数据：字符串截断、数组截断、深度受限、只留基本类型。
 * 视图本来就不含个人答案；这一步防的是有人拿这个接口当免费的模型代理。
 */
export function boundView(value, depth = 0) {
  if (depth > 4) return null;
  if (typeof value === 'string') return value.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 80);
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 12).map((v) => boundView(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 24)) out[String(k).slice(0, 32)] = boundView(v, depth + 1);
    return out;
  }
  return null;
}

/** 模型输出 → 结构干净的意图（不保证合法：合法性要看实时状态，由引擎判） */
export function cleanIntent(raw, slots) {
  if (!raw || typeof raw !== 'object') return null;
  const act = String(raw.act || '');
  if (!ADV_ACTS.includes(act)) return null;
  const out = { act };
  if (raw.target !== undefined) {
    const target = String(raw.target);
    if (!Object.hasOwn(ACTIONS, target)) return null;
    out.target = target;
  }
  if (act === 'whisper' || act === 'betray') {
    out.line = cleanLine(raw.line, 60, slots);
    if (!out.line) return null;
    out.truthful = act === 'whisper' && raw.truthful === true;
  }
  out.why = cleanLine(raw.why, 40, []);
  return out;
}

export async function handleAdversaryIntent(req, res, user) {
  if (rejectCrossOrigin(req, res)) return;
  const body = await readJsonBody(req, res, { maxBytes: 16 * 1024 });
  if (body === undefined) return;
  const view = body?.view && typeof body.view === 'object' ? boundView(body.view) : null;
  if (!view || !view.legal || !Array.isArray(view.legal.acts)) {
    sendJson(res, 400, { ok: false, kind: 'badinput', message: '缺少对手视图' });
    return;
  }
  const rule = (reason) => sendJson(res, 200, { ok: true, mode: 'rule', intent: null, reason });
  if (!CFG.configured) return rule('demo');

  const quota = adversaryTake(clientIp(req));
  if (!quota.ok) return rule(quota.reason);

  // 占位符只认视图里列出的那几个槽位
  const slots = (view.legal.tokens || [])
    .map((t) => /^\{\{P\.(\w+)\}\}$/.exec(String(t))?.[1])
    .filter((id) => id && SLOT_IDS.includes(id));
  const { system, user: prompt } = buildAdversaryPrompt(view);
  const up = await callUpstream(system, prompt, { timeoutMs: ADVERSARY_TIMEOUT_MS });
  if (!up.ok) return rule('upstream');
  const intent = cleanIntent(extractJson(up.text), slots);
  if (!intent) return rule('invalid');
  console.log(`[dread] v4 它 user=${user.username} act=${intent.act}${intent.target ? `→${intent.target}` : ''}`);
  sendJson(res, 200, { ok: true, mode: 'ai', intent });
}

/** 游客的隐藏账号不存答案：答案只能跟着正式账号走，游客只存本机 */
const isGuest = (user) => String(user?.username || '').startsWith('guest_');

export async function handleProfile(req, res, user) {
  if (isGuest(user)) {
    sendJson(res, 403, { ok: false, kind: 'login-required', message: '登录后才能把答案保存到账号；未登录时答案只存在这台设备上。' });
    return;
  }
  if (req.method === 'GET') {
    const found = getProfile(user.id);
    sendJson(res, 200, { ok: true, answers: found ? sanitizeProfile(found.answers) : null, updatedAt: found?.updatedAt || null });
    return;
  }
  if (rejectCrossOrigin(req, res)) return;
  if (req.method === 'PUT') {
    const body = await readJsonBody(req, res, { maxBytes: 4 * 1024 });
    if (body === undefined) return;
    const answers = sanitizeProfile(body?.answers);
    if (!Object.keys(answers).length) {
      sendJson(res, 400, { ok: false, kind: 'badinput', message: '没有可保存的答案' });
      return;
    }
    saveProfile(user.id, answers);
    sendJson(res, 200, { ok: true, answers });
    return;
  }
  if (req.method === 'DELETE') {
    sendJson(res, 200, { ok: true, deleted: deleteProfile(user.id) });
    return;
  }
  sendJson(res, 405, { ok: false, kind: 'badinput' });
}
