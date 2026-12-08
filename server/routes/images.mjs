/**
 * routes/images.mjs —— 副本配图：后台串行队列、单张重画、私有媒体读取。
 */

import { IMAGE, IMAGE_DIR } from '../config.mjs';
import { findCaseForUser, upsertImage, listImages, findImage, listPendingImages } from '../db.mjs';
import { buildImagePrompt, planImages, generateImage, saveImage } from '../imagery.mjs';
import { resolveActor } from '../auth.mjs';
import { clientIp, readJsonBody, rejectCrossOrigin, sendJson, errorText, safeDecode } from '../lib/http.mjs';
import { sendImage } from '../lib/files.mjs';
import { imageQuotaTake } from '../lib/quota.mjs';
import { METRICS, noteDuration } from '../lib/metrics.mjs';

/**
 * 同副本同目标的在途生图去重（singleflight）。
 * 自动配图刚发出去、用户又点了重画时，共享同一次上游请求，避免重复扣额度和打爆单并发上游。
 */
const inflightImages = new Map();

/**
 * 进程内串行生图队列（concurrency=1）。
 * 前端触发批量配图后立即返回 202，服务端在后台逐张落盘；
 * 用户切去试玩、切页面或手机切后台都不会打断剩余配图。
 */
const imageQueue = [];
const queuedImageKeys = new Set();
let imageWorkerRunning = false;
let currentImageJobPromise = null;
let stopped = false;

/** 排队 + 正在画的张数 */
export function imageQueueLength() {
  return imageQueue.length + (imageWorkerRunning ? 1 : 0);
}

/** 关停：不再从队列取新任务，返回当前这张的 Promise（没有则 resolve） */
export function stopImageQueue() {
  stopped = true;
  return currentImageJobPromise ? currentImageJobPromise.catch(() => {}) : Promise.resolve();
}

function targetKindFor(record, target) {
  if (target.startsWith('entity-')) return record.genre === 'horror' || !record.genre ? '怪物' : '角色/实体';
  if (target === 'prop') return '道具';
  return '场景';
}

/** 把一张图标记为失败（不带文件） */
function markImageFailed({ caseKey, target, kind, label, prompt, error }) {
  upsertImage({ caseKey, target, kind, label, prompt, file: null, mime: null, status: 'failed', error });
}

async function executeIllustrateTarget({ user, ip, caseKey, target, record, prompt }) {
  const flightKey = `${user.id}:${caseKey}:${target}`;
  const existing = inflightImages.get(flightKey);
  if (existing) {
    const shared = await existing;
    return shared.ok ? { ...shared, coalesced: true } : shared;
  }

  const kind = targetKindFor(record, target);
  const quota = imageQuotaTake(user.id, ip);
  if (!quota.ok) {
    const message =
      quota.reason === 'hourly'
        ? '配图太频繁了，休息一会儿再试（每小时有上限）。'
        : '今天的配图额度用完了，明天再来（登录后额度更高）。';
    markImageFailed({ caseKey, target, kind, label: target, prompt, error: message });
    return { ok: false, kind: 'image-quota', target, message };
  }

  const started = Date.now();
  const task = (async () => {
    try {
      const { buffer, mime } = await generateImage({ config: IMAGE, prompt });
      const { rel } = saveImage({ rootDir: IMAGE_DIR, caseKey, target, buffer, mime });
      upsertImage({ caseKey, target, kind, label: target, prompt, file: rel, mime, status: 'ready' });
      console.log(`[dread] 配图成功 user=${user.username} key=${caseKey} target=${target} ms=${Date.now() - started}`);
      METRICS.image.ok += 1;
      noteDuration(METRICS.image.durations, Date.now() - started);
      return { ok: true, target, url: `/media/${caseKey}/${target}`, kind, mime };
    } catch (err) {
      console.error(`[dread] 配图失败 user=${user.username} key=${caseKey} target=${target}: ${errorText(err).slice(0, 200)}`);
      METRICS.image.fail += 1;
      markImageFailed({ caseKey, target, kind, label: target, prompt, error: '生成失败' });
      return { ok: false, kind: 'image-failed', target, message: '这张图没画出来，可以单独重试' };
    } finally {
      inflightImages.delete(flightKey);
    }
  })();

  inflightImages.set(flightKey, task);
  return task;
}

async function pumpImageQueue() {
  if (imageWorkerRunning) return;
  imageWorkerRunning = true;
  try {
    while (imageQueue.length > 0 && !stopped) {
      const job = imageQueue.shift();
      if (!job) continue;
      const key = `${job.caseKey}:${job.target}`;
      try {
        currentImageJobPromise = executeIllustrateTarget(job);
        await currentImageJobPromise;
      } catch (err) {
        console.error(`[dread] 后台配图队列异常 key=${job.caseKey} target=${job.target}: ${errorText(err).slice(0, 160)}`);
      } finally {
        currentImageJobPromise = null;
        queuedImageKeys.delete(key);
      }
    }
  } finally {
    imageWorkerRunning = false;
  }
}

/** 入队（同一副本同一目标只排一次）。返回是否真的新入队。 */
function enqueueImage(job) {
  const qKey = `${job.caseKey}:${job.target}`;
  if (queuedImageKeys.has(qKey)) return false;
  queuedImageKeys.add(qKey);
  imageQueue.push(job);
  return true;
}

/** 启动时：一小时内的 pending 任务重新入队，更老的标成失败 */
export function resumePendingImages() {
  const rows = listPendingImages();
  if (!rows.length) return;
  const cutoff = Date.now() - 60 * 60 * 1000;
  let resumed = 0;
  let expired = 0;
  for (const row of rows) {
    const createdMs = Date.parse(row.created_at || '');
    const fresh = Number.isFinite(createdMs) && createdMs >= cutoff;
    let record = null;
    try {
      record = JSON.parse(row.record);
    } catch {
      record = null;
    }
    const prompt = row.prompt || (record ? buildImagePrompt(record, row.target) : null);
    if (!IMAGE.enabled || !fresh || !record || !prompt) {
      markImageFailed({
        caseKey: row.case_key,
        target: row.target,
        kind: row.kind || '场景',
        label: row.label || row.target,
        prompt: prompt || '',
        error: '服务重启中断，可点击重画',
      });
      expired += 1;
      continue;
    }
    const added = enqueueImage({
      user: { id: row.user_id, username: row.username },
      ip: '127.0.0.1',
      caseKey: row.case_key,
      target: row.target,
      record,
      prompt,
    });
    if (added) resumed += 1;
  }
  if (resumed) {
    console.log(`[dread] 启动恢复 ${resumed} 个未完成配图任务`);
    pumpImageQueue().catch(() => {});
  }
  if (expired) {
    console.log(`[dread] 清理 ${expired} 个过期 pending 配图任务`);
  }
}

/** 运行期看门狗：每 2 分钟扫描，清理超过 10 分钟且已不在内存队列/在途请求里的孤儿 pending */
export function sweepStalePendingImages() {
  const rows = listPendingImages();
  if (!rows.length) return;
  const staleCutoff = Date.now() - 10 * 60 * 1000;
  let cleaned = 0;
  for (const row of rows) {
    const qKey = `${row.case_key}:${row.target}`;
    const flightKey = `${row.user_id}:${row.case_key}:${row.target}`;
    if (queuedImageKeys.has(qKey) || inflightImages.has(flightKey)) continue;
    const createdMs = Date.parse(row.created_at || '');
    if (Number.isFinite(createdMs) && createdMs > staleCutoff) continue;
    markImageFailed({
      caseKey: row.case_key,
      target: row.target,
      kind: row.kind || '场景',
      label: row.label || row.target,
      prompt: row.prompt || '',
      error: '后台绘制超时中断，可点击重画',
    });
    cleaned += 1;
  }
  if (cleaned) {
    console.log(`[dread] 看门狗清理 ${cleaned} 个卡住的 pending 配图任务`);
  }
}

/** POST /api/cases/:key/illustrate —— 整份副本批量配图，立即 202，后台排队画 */
export async function handleIllustrateBatch(req, res, user, caseKey) {
  if (rejectCrossOrigin(req, res)) return;
  const body = await readJsonBody(req, res);
  if (body === undefined) return;

  const record = findCaseForUser(caseKey, user.id);
  if (!record) {
    sendJson(res, 404, { ok: false, kind: 'not-found' });
    return;
  }
  if (!IMAGE.enabled) {
    sendJson(res, 200, { ok: false, kind: 'images-disabled', message: '生图通道未配置' });
    return;
  }

  const force = Boolean(body?.force);
  const existingMap = new Map(listImages(caseKey).map((item) => [item.target, item]));
  const planned = planImages(record, IMAGE.maxImages);
  const ip = clientIp(req);
  const queued = [];

  for (const item of planned) {
    const prev = existingMap.get(item.target);
    if (!force && prev && prev.status === 'ready') continue;
    const prompt = buildImagePrompt(record, item.target);
    if (!prompt) continue;
    const kind = targetKindFor(record, item.target);
    const qKey = `${caseKey}:${item.target}`;
    if (!queuedImageKeys.has(qKey)) {
      upsertImage({
        caseKey,
        target: item.target,
        kind,
        label: item.label || item.target,
        prompt,
        file: prev?.file || null,
        mime: prev?.mime || null,
        status: 'pending',
        error: null,
      });
      enqueueImage({ user, ip, caseKey, target: item.target, record, prompt });
    }
    queued.push(item.target);
  }

  if (queued.length > 0) {
    pumpImageQueue().catch(() => {});
  }

  sendJson(res, 202, {
    ok: true,
    queued,
    queueLength: imageQueueLength(),
    images: listImages(caseKey),
  });
}

/** POST /api/illustrate —— 单张（重）画，同步等结果 */
export async function handleIllustrate(req, res, user) {
  if (rejectCrossOrigin(req, res)) return;
  const body = await readJsonBody(req, res);
  if (body === undefined) return;

  const caseKey = String(body?.caseKey || '');
  const target = String(body?.target || '');
  if (!caseKey || !target) {
    sendJson(res, 400, { ok: false, kind: 'badinput', message: '缺少 caseKey 或 target' });
    return;
  }

  // 关键：必须带 user_id 查，别人的副本画不了。
  // 这一步放在「生图通道是否可用」之前——否则未配置时先返回 images-disabled，
  // 越权检查永远跑不到，两个分支会互相遮蔽（测试里抓到过）。
  const record = findCaseForUser(caseKey, user.id);
  if (!record) {
    sendJson(res, 404, { ok: false, kind: 'not-found' });
    return;
  }

  if (!IMAGE.enabled) {
    sendJson(res, 200, { ok: false, kind: 'images-disabled', message: '生图通道未配置' });
    return;
  }

  const allowed = planImages(record, IMAGE.maxImages).map((t) => t.target);
  if (!allowed.includes(target)) {
    sendJson(res, 400, { ok: false, kind: 'badinput', message: '这个配图目标不在计划内' });
    return;
  }

  const prompt = buildImagePrompt(record, target);
  if (!prompt) {
    sendJson(res, 400, { ok: false, kind: 'badinput', message: '这个目标没有可用的画面描述' });
    return;
  }

  const outcome = await executeIllustrateTarget({ user, ip: clientIp(req), caseKey, target, record, prompt });
  sendJson(res, 200, outcome);
}

/** GET /api/cases/:key/images */
export function handleCaseImages(req, res, user, caseKey) {
  // 归属校验：不是自己的副本一律 404，连"存在与否"都不透露
  const owned = findCaseForUser(caseKey, user.id);
  if (!owned) {
    sendJson(res, 404, { ok: false, kind: 'not-found' });
    return;
  }
  sendJson(res, 200, { ok: true, images: listImages(caseKey) });
}

/** /media/<caseKey>/<target>：必须是自己的副本（登录用户或本浏览器的游客身份） */
export async function serveMedia(req, res, pathname) {
  const actor = resolveActor(req, res);
  const user = actor.user;
  if (!user) {
    sendJson(res, 401, { ok: false, kind: 'need-login' });
    return;
  }
  const rest = pathname.slice('/media/'.length).split('/');
  const caseKey = safeDecode(rest[0] || '');
  const target = safeDecode(rest[1] || '');
  if (!caseKey || !target || rest.length > 2) {
    sendJson(res, 400, { ok: false, kind: 'badpath' });
    return;
  }

  const owned = findCaseForUser(caseKey, user.id);
  if (!owned) {
    sendJson(res, 404, { ok: false, kind: 'not-found' });
    return;
  }
  // 私有内容：只许浏览器自己缓存，不许中间代理缓存
  await sendImage(res, findImage(caseKey, target), 'private, max-age=86400');
}
