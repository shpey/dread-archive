/**
 * routes/meta.mjs —— 元数据、健康检查、运维统计。
 */

import { createHash, timingSafeEqual } from 'node:crypto';

import {
  difficultyBrief,
  dimensionBrief,
  genreBrief,
  DEFAULT_DIFFICULTY,
  FEAR_SOURCES,
  STYLES,
  SIZES,
  TYPES,
  TASKS,
  PLACES,
} from '../catalog.mjs';
import { CFG, STATS_TOKEN } from '../config.mjs';
import { isLoopback, sendJson } from '../lib/http.mjs';
import { dailyUsed } from '../lib/quota.mjs';
import { metricsSnapshot } from '../lib/metrics.mjs';
import { imageQueueLength } from './images.mjs';

export function handleMeta(req, res) {
  sendJson(res, 200, {
    ok: true,
    schemaVersion: 1,
    dimensions: dimensionBrief(),
    genres: genreBrief(),
    difficulties: difficultyBrief(),
    defaultDimension: 'reality',
    defaultDifficulty: DEFAULT_DIFFICULTY,
    fears: FEAR_SOURCES,
    styles: STYLES,
    sizes: SIZES,
    types: TYPES,
    tasks: TASKS,
    places: PLACES.map((p) => p.name),
  });
}

export function handleHealth(req, res) {
  sendJson(res, 200, {
    ok: true,
    configured: CFG.configured,
    model: CFG.model,
    maxTokens: CFG.maxTokens > 0 ? CFG.maxTokens : 'upstream-default',
    dailyUsed: dailyUsed(),
    dailyCap: CFG.dailyCap,
    dimensions: dimensionBrief().length,
    imageQueueLength: imageQueueLength(),
  });
}

/** 定长时间比较，避免按响应时间逐字节猜 token */
function safeEqual(a, b) {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** 一个需要鉴权的运维接口：只给看数字，不给看用户数据 */
export function handleStats(req, res) {
  // 没配 token 就只在回环地址上开放，避免公网裸奔
  if (STATS_TOKEN) {
    const provided = String(req.headers['x-stats-token'] || '');
    if (!safeEqual(provided, STATS_TOKEN)) {
      sendJson(res, 403, { ok: false, kind: 'forbidden' });
      return;
    }
  } else if (!isLoopback(req)) {
    sendJson(res, 404, { ok: false, kind: 'not-found' });
    return;
  }
  sendJson(res, 200, { ok: true, ...metricsSnapshot() });
}
