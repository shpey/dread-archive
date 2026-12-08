// @ts-check
/**
 * metrics.mjs —— 进程内轻量计数器。
 *
 * 为什么不做成落库：这是"最近变没变慢"的观测数据，重启清零可以接受，
 * 而且每 5 分钟写一次库反而会把简单的事搞复杂。真要看历史就翻
 * journalctl 的结构化日志。
 *
 * 环形窗口：只留最近 N 条耗时，避免长期运行内存无限涨。
 */

const DURATION_WINDOW = 200;

export const METRICS = {
  startedAt: Date.now(),
  generate: { ok: 0, fail: 0, salvaged: 0, retried: 0, /** @type {number[]} */ durations: [] },
  image: { ok: 0, fail: 0, /** @type {number[]} */ durations: [] },
  // 失败原因分类，方便一眼看出是模型通道还是校验问题
  /** @type {Record<string, number>} */
  failKinds: {},
};

/** @param {number[]} list @param {number} ms */
export function noteDuration(list, ms) {
  list.push(ms);
  if (list.length > DURATION_WINDOW) list.shift();
}

/** 生成成功打点 @param {{ ms: number, attempt: number, salvaged?: boolean }} info */
export function noteGenerateOk({ ms, attempt, salvaged = false }) {
  METRICS.generate.ok += 1;
  noteDuration(METRICS.generate.durations, ms);
  if (salvaged) METRICS.generate.salvaged += 1;
  if (attempt > 1) METRICS.generate.retried += 1;
}

/** 生成失败打点：记下最后一次失败的类型 @param {unknown} kind */
export function noteGenerateFail(kind) {
  METRICS.generate.fail += 1;
  const failKind = String(kind || 'unknown');
  METRICS.failKinds[failKind] = (METRICS.failKinds[failKind] || 0) + 1;
}

/** @param {number[]} list @param {number} p */
export function pct(list, p) {
  if (!list.length) return null;
  const sorted = [...list].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

export function metricsSnapshot() {
  /** @param {number[]} list */
  const avg = (list) => (list.length ? Math.round(list.reduce((a, b) => a + b, 0) / list.length) : null);
  const gen = METRICS.generate;
  const genTotal = gen.ok + gen.fail;
  const img = METRICS.image;
  const imgTotal = img.ok + img.fail;

  return {
    uptimeSeconds: Math.round((Date.now() - METRICS.startedAt) / 1000),
    generate: {
      total: genTotal,
      ok: gen.ok,
      fail: gen.fail,
      successRate: genTotal ? Math.round((gen.ok / genTotal) * 100) : null,
      // 平均与 p95 都只统计成功的，失败没有"耗时"意义
      avgMs: avg(gen.durations),
      p95Ms: pct(gen.durations, 95),
      salvaged: gen.salvaged,
      retried: gen.retried,
    },
    image: {
      total: imgTotal,
      ok: img.ok,
      fail: img.fail,
      successRate: imgTotal ? Math.round((img.ok / imgTotal) * 100) : null,
      avgMs: avg(img.durations),
      p95Ms: pct(img.durations, 95),
    },
    failKinds: { ...METRICS.failKinds },
  };
}
