// @ts-check
/**
 * rate-limit.mjs —— 进程内滑动窗口限流。
 *
 * 之前 server.mjs 里有四份几乎一样的实现（生成 / 配图 / 分享 / 恢复码），
 * 只有生成那份会清理过期 key，其余三个 Map 只增不减。这里统一成一个类，
 * 每个桶各自一个实例，全部按同样的规则清理。
 *
 * 短窗口计数留在内存：重启清零可以接受；跨进程共享的额度在 usage_daily 表里。
 */

export class SlidingWindowLimiter {
  /**
   * @param {{ limit: number, windowMs?: number, maxKeys?: number }} options
   *   limit <= 0 表示不限流；maxKeys 超过后顺手清理过期 key，防止内存无限涨。
   */
  constructor({ limit, windowMs = 60 * 60 * 1000, maxKeys = 5000 }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
    /** @type {Map<string, number[]>} */
    this.hits = new Map();
  }

  /**
   * 记一次并判断是否放行。被拒绝的请求不计数。
   * @param {string} key
   * @param {number} [now]
   */
  allow(key, now = Date.now()) {
    if (this.limit <= 0) return true;
    if (this.hits.size > this.maxKeys) this.prune(now);
    let list = this.hits.get(key);
    if (!list) {
      list = [];
      this.hits.set(key, list);
    }
    let drop = 0;
    while (drop < list.length && now - list[drop] >= this.windowMs) drop += 1;
    if (drop) list.splice(0, drop);
    if (list.length >= this.limit) return false;
    list.push(now);
    return true;
  }

  /** 清掉整个窗口内都没有请求的 key @param {number} [now] */
  prune(now = Date.now()) {
    for (const [key, list] of this.hits) {
      if (!list.length || now - list[list.length - 1] >= this.windowMs) this.hits.delete(key);
    }
  }

  get size() {
    return this.hits.size;
  }
}
