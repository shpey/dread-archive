/**
 * routes/cases.mjs —— 副本 CRUD、编辑、局部重生成、AI 审查、系列。
 * 所有读写都带 user_id：别人的副本一律 404。
 */

import { CFG, RECORD_BODY_BYTES } from '../config.mjs';
import {
  uuid,
  listCases,
  insertCase,
  findCaseForUser,
  updateCaseForUser,
  deleteCaseForUser,
  seriesOf,
  renameSeries,
} from '../db.mjs';
import { buildSectionRegeneratePrompt, buildAiReviewPrompt, REGENERATE_SECTIONS } from '../prompt.mjs';
import {
  extractJson,
  validateRecord,
  describeFailure,
  salvageRecord,
  normalizeLocations,
  normalizeTimeline,
  normalizeClues,
} from '../validate.mjs';
import { auditCaseRecord } from '../../src/case-auditor.mjs';
import * as playEngine from '../../src/play-engine.mjs';
import { inputFromRecord, keepIdentity } from '../input.mjs';
import { clientIp, readJsonBody, rejectCrossOrigin, sendJson } from '../lib/http.mjs';
import { removeImageFiles } from '../lib/files.mjs';
import { callUpstream } from '../lib/upstream.mjs';
import { rateAllow, assistTake } from '../lib/quota.mjs';

export function handleCasesList(req, res, user, isGuest = false) {
  const items = listCases(user.id, 60);
  sendJson(res, 200, { ok: true, cases: items, guest: isGuest });
}

export async function handleCasesCreate(req, res, user, isGuest = false) {
  if (rejectCrossOrigin(req, res)) return;
  const body = await readJsonBody(req, res, { maxBytes: RECORD_BODY_BYTES });
  if (body === undefined) return;
  const record = body?.record;
  if (!record || typeof record !== 'object' || !record.title) {
    sendJson(res, 400, { ok: false, kind: 'badinput', message: '缺少副本内容' });
    return;
  }

  /**
   * 续作可以挂到前作上。
   *
   * 只认"属于同一个人的父副本"：别人的 key 传进来当父节点，
   * 会变成一条指向不存在副本的链接，系列查询就拿不到了——
   * 这里显式校验，避免把用户数据串起来。
   */
  let parentKey = null;
  if (typeof body.parentKey === 'string' && body.parentKey.trim()) {
    const candidate = findCaseForUser(body.parentKey.trim(), user.id);
    // findCaseForUser 返回的是展开后的 record（带 caseKey），不是原始行
    if (candidate?.caseKey) parentKey = candidate.caseKey;
  }

  const caseKey = uuid();
  insertCase({ caseKey, userId: user.id, record, parentKey });
  console.log(
    `[dread] 保存副本 user=${user.username}${isGuest ? '(游客)' : ''} key=${caseKey}${parentKey ? ` parent=${parentKey}` : ''}`
  );
  sendJson(res, 200, { ok: true, caseKey, parentKey });
}

export function handleCaseDelete(req, res, user, caseKey) {
  const { removed, files } = deleteCaseForUser(caseKey, user.id);
  // 图片文件不在库里，行删完就查不到了，所以由 db 层先把路径带出来
  const removedFiles = removeImageFiles(files);
  sendJson(res, 200, { ok: true, removed, removedFiles });
}

/* ─────────────────────────────────────────── 编辑副本 ───────────────── */

/** 允许在页面里直接改的字段。故意不含 place/dimension 等会改编号与封面的参数。 */
const EDITABLE_FIELDS = ['title', 'intro', 'task', 'mechanism', 'truth', 'reward', 'cost', 'rules', 'locations', 'timeline', 'clues'];

/** 从对象里只挑出白名单字段 */
function pickFields(source, fields) {
  const patch = {};
  for (const field of fields) {
    if (source && Object.prototype.hasOwnProperty.call(source, field)) patch[field] = source[field];
  }
  return patch;
}

export async function handleCaseUpdate(req, res, user, caseKey) {
  if (rejectCrossOrigin(req, res)) return;
  const body = await readJsonBody(req, res, { maxBytes: RECORD_BODY_BYTES });
  if (body === undefined) return;

  const existing = findCaseForUser(caseKey, user.id);
  if (!existing) {
    sendJson(res, 404, { ok: false, kind: 'not-found' });
    return;
  }

  // 只取白名单字段，其余一律忽略（客户端塞什么进来都没用）
  const patch = pickFields(body, EDITABLE_FIELDS);
  if (!Object.keys(patch).length) {
    sendJson(res, 400, { ok: false, kind: 'badinput', message: '没有可更新的字段' });
    return;
  }

  const merged = { ...existing, ...patch };
  const input = inputFromRecord(merged);
  if (!input) {
    sendJson(res, 400, { ok: false, kind: 'badinput' });
    return;
  }

  // 改完照样要过校验：字数和规则质量不能因为手改就放水
  const checked = validateRecord(merged, input);
  if (!checked.ok) {
    sendJson(res, 400, {
      ok: false,
      kind: 'malformed',
      field: checked.field,
      message: describeFailure(checked),
    });
    return;
  }

  // 编号与封面跟着原始记录走，编辑文字不该让它们变
  const next = keepIdentity(checked.record, existing);
  const saved = updateCaseForUser(caseKey, user.id, next);
  if (!saved) {
    sendJson(res, 404, { ok: false, kind: 'not-found' });
    return;
  }
  console.log(`[dread] 编辑副本 user=${user.username} key=${caseKey} fields=${Object.keys(patch).join(',')}`);
  sendJson(res, 200, { ok: true, record: { ...next, caseKey } });
}

/* ─────────────────────────── V2.5 局部模块 AI 重生成 & 独立审查 Agent ── */

const SECTION_FIELDS = {
  world: ['intro', 'mechanism', 'truth', 'reward', 'cost'],
  rules: ['rules'],
  entities: ['entities'],
  choices_endings: ['keyChoices', 'endings'],
  structure: ['locations', 'timeline', 'clues'],
};

export async function handleCaseRegenerateSection(req, res, user, caseKey) {
  if (rejectCrossOrigin(req, res)) return;
  const body = await readJsonBody(req, res);
  if (body === undefined) return;

  const section = String(body?.section || '').trim();
  const instruction = String(body?.instruction || '').trim().slice(0, 260);
  if (!Object.prototype.hasOwnProperty.call(REGENERATE_SECTIONS, section) || !REGENERATE_SECTIONS[section]) {
    sendJson(res, 400, { ok: false, kind: 'badinput', message: '不支持的局部重生成模块' });
    return;
  }
  const existing = findCaseForUser(caseKey, user.id);
  if (!existing) {
    sendJson(res, 404, { ok: false, kind: 'not-found', message: '请先将副本保存到「我的副本」后再使用局部重生成' });
    return;
  }
  if (!CFG.configured) {
    sendJson(res, 503, { ok: false, kind: 'unconfigured', message: '服务端未接入模型，无法执行局部重生成' });
    return;
  }
  const ip = clientIp(req);
  if (!rateAllow(ip)) {
    sendJson(res, 429, { ok: false, kind: 'ratelimit', message: '请求太频繁，请稍后再试' });
    return;
  }
  if (!assistTake()) {
    sendJson(res, 429, { ok: false, kind: 'quota', message: '今日模型额度已用完，明天再来' });
    return;
  }

  const { system, user: userPrompt } = buildSectionRegeneratePrompt(existing, section, instruction);
  const up = await callUpstream(system, userPrompt);
  if (!up.ok) {
    sendJson(res, up.kind === 'quota' ? 429 : 502, { ok: false, kind: up.kind || 'upstream', message: '模型局部重生成失败，请稍后重试' });
    return;
  }
  const parsed = extractJson(up.text);
  if (!parsed || typeof parsed !== 'object') {
    sendJson(res, 502, { ok: false, kind: 'unparsable', message: '模型返回内容不是合法 JSON' });
    return;
  }

  const patch = pickFields(parsed, SECTION_FIELDS[section] || []);
  if (!Object.keys(patch).length) {
    sendJson(res, 502, { ok: false, kind: 'malformed', message: '模型未返回目标模块字段' });
    return;
  }

  let next;
  if (section === 'structure') {
    const locations = normalizeLocations(patch.locations);
    const timeline = normalizeTimeline(patch.timeline);
    const clues = normalizeClues(patch.clues);
    if (!locations.length && !timeline.length && !clues.length) {
      sendJson(res, 502, { ok: false, kind: 'malformed', message: '生成的 V2 结构为空' });
      return;
    }
    next = {
      ...existing,
      ...(locations.length ? { locations } : {}),
      ...(timeline.length ? { timeline } : {}),
      ...(clues.length ? { clues } : {}),
    };
  } else {
    const merged = { ...existing, ...patch };
    const input = inputFromRecord(merged);
    if (!input) {
      sendJson(res, 400, { ok: false, kind: 'badinput' });
      return;
    }
    let checked = validateRecord(merged, input);
    if (!checked.ok) {
      const salvaged = salvageRecord(merged, input);
      if (salvaged) checked = validateRecord(salvaged.raw, input);
    }
    if (!checked.ok) {
      sendJson(res, 422, { ok: false, kind: 'malformed', field: checked.field, message: `重生成结果未通过校验：${describeFailure(checked)}` });
      return;
    }
    next = keepIdentity(checked.record, existing);
  }

  updateCaseForUser(caseKey, user.id, next);
  const audit = auditCaseRecord(next, playEngine);
  console.log(`[dread] 局部重生成 user=${user.username} key=${caseKey} section=${section} score=${audit.score}`);
  sendJson(res, 200, { ok: true, section, record: { ...next, caseKey }, audit });
}

/** AI 审查不可用时，回退到本地确定性审查 */
function deterministicReview(res, audit, message) {
  sendJson(res, 200, { ok: true, mode: 'deterministic', audit, aiReview: null, message });
}

/** 把模型给的数组收敛成有限个短字符串 */
function shortList(value, max, len) {
  return Array.isArray(value) ? value.map((s) => String(s || '').trim().slice(0, len)).filter(Boolean).slice(0, max) : [];
}

export async function handleCaseAiReview(req, res, user, caseKey) {
  if (rejectCrossOrigin(req, res)) return;
  const body = await readJsonBody(req, res, { maxBytes: RECORD_BODY_BYTES });
  if (body === undefined) return;

  let record = null;
  if (caseKey === 'preview' && body?.record && typeof body.record === 'object') {
    record = body.record;
  } else {
    record = findCaseForUser(caseKey, user.id);
  }
  if (!record) {
    sendJson(res, 404, { ok: false, kind: 'not-found' });
    return;
  }

  const audit = auditCaseRecord(record, playEngine);
  if (!CFG.configured) {
    deterministicReview(res, audit, '当前为演示模式，已返回确定性逻辑审查与 4 角色模拟通关报告。');
    return;
  }

  const ip = clientIp(req);
  if (!rateAllow(ip)) {
    sendJson(res, 429, { ok: false, kind: 'ratelimit', message: '审查请求太频繁，请稍后再试' });
    return;
  }
  if (!assistTake()) {
    deterministicReview(res, audit, '今日模型额度已用完，已返回本地确定性审查报告。');
    return;
  }

  const { system, user: userPrompt } = buildAiReviewPrompt(record, audit);
  const up = await callUpstream(system, userPrompt);
  if (!up.ok) {
    deterministicReview(res, audit, 'AI 审查模型暂时繁忙，已回退展示本地确定性审查报告。');
    return;
  }

  const parsed = extractJson(up.text);
  if (!parsed || typeof parsed !== 'object') {
    deterministicReview(res, audit, 'AI 审查输出格式异常，已展示本地确定性审查报告。');
    return;
  }

  const aiReview = {
    overallScore: Math.max(0, Math.min(100, Math.round(Number(parsed.overallScore) || audit.score))),
    verdict: String(parsed.verdict || '').trim().slice(0, 140),
    dimensions: Array.isArray(parsed.dimensions)
      ? parsed.dimensions.slice(0, 6).map((d) => ({
          name: String(d?.name || '维度').trim().slice(0, 20),
          score: Math.max(0, Math.min(100, Math.round(Number(d?.score) || 70))),
          comment: String(d?.comment || '').trim().slice(0, 120),
        }))
      : [],
    strengths: shortList(parsed.strengths, 4, 120),
    weaknesses: shortList(parsed.weaknesses, 5, 120),
    rewriteSuggestions: shortList(parsed.rewriteSuggestions, 4, 140),
  };

  console.log(`[dread] AI 审查完成 user=${user.username} key=${caseKey} score=${aiReview.overallScore}`);
  sendJson(res, 200, { ok: true, mode: 'ai', audit, aiReview });
}

/* ─────────────────────────────────────────── 系列 ───────────────────── */

/** GET /api/cases/:key/series —— full=1 时把每部的完整记录也带回来，供「导出全套」用 */
export function handleSeriesGet(req, res, user, caseKey, query) {
  const chain = seriesOf(user.id, caseKey, { withRecords: query.get('full') === '1' });
  sendJson(res, 200, { ok: true, series: chain });
}

/** PATCH|POST /api/cases/:key/series —— 系列改名：传链上任意一部都行，名字写在根上 */
export async function handleSeriesRename(req, res, user, caseKey) {
  if (rejectCrossOrigin(req, res)) return;
  const body = await readJsonBody(req, res);
  if (body === undefined) return;
  const renamed = renameSeries(user.id, caseKey, body?.name);
  if (!renamed) {
    sendJson(res, 404, { ok: false, kind: 'not-found' });
    return;
  }
  sendJson(res, 200, { ok: true, ...renamed });
}
