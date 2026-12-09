// @ts-check
/**
 * quota.mjs —— 额度与限流的所有闸门。
 *
 *   - 生成：站级每日额度（落库，跨进程/重启不丢）+ 每 IP 每小时（内存）
 *   - 配图：每人每天（落库）+ 每 IP 每小时（内存）
 *   - 分享页公开读 / 恢复码：各自独立的每 IP 每小时桶
 */

import { CFG, IMAGE_LIMITS, ASSIST_DAILY_CAP, AUTH_RATE_PER_IP, ADVERSARY_DAILY_CAP, ADVERSARY_RATE_PER_IP } from '../config.mjs';
import { beijingDayKey } from '../daykey.mjs';
import { readDailyUsage, takeDailyUsage } from '../db.mjs';
import { SlidingWindowLimiter } from './rate-limit.mjs';

/** 生成 / 局部重生成 / AI 审查 / NPC 交涉共用的每 IP 每小时桶 */
export const generateLimiter = new SlidingWindowLimiter({ limit: CFG.ratePerIp });

/** 配图每 IP 每小时 */
export const imageLimiter = new SlidingWindowLimiter({ limit: IMAGE_LIMITS.ratePerIp });

/** 公开读的限流，单独一个桶，别和生成额度混在一起 */
export const SHARE_RATE_PER_HOUR = 120;
export const shareLimiter = new SlidingWindowLimiter({ limit: SHARE_RATE_PER_HOUR });

/**
 * 恢复码接口单独限流。
 *
 * 恢复码有 30^16 的熵，理论上猜不动；但这是唯一免登录改密码的入口，
 * 不限流就等于把账号爆破的尝试次数交给攻击者决定。
 * 生成和验证共用一个桶：正常用户不会一分钟点十次。
 */
export const RECOVERY_RATE_PER_HOUR = 20;
export const recoveryLimiter = new SlidingWindowLimiter({ limit: RECOVERY_RATE_PER_HOUR });

/**
 * 登录 / 注册每 IP 每 15 分钟的尝试次数。
 * 之前完全不限，密码可以无限次撞；scrypt 的成本也可以被拿来拖垮 CPU。
 */
export const authLimiter = new SlidingWindowLimiter({ limit: AUTH_RATE_PER_IP, windowMs: 15 * 60 * 1000 });

/**
 * 局部重生成 / AI 审查 / NPC 交涉的站级每日额度（落库）。
 * 它们同样消耗模型调用，之前只受每 IP 每小时限制，可以绕开 DAILY_CAP 无限刷。
 */
export function assistTake() {
  return takeDailyUsage({
    day: beijingDayKey(),
    scope: 'assist',
    actor: USAGE_ACTOR,
    limit: ASSIST_DAILY_CAP,
  }).ok;
}

/** v4「它」每 IP 每小时 */
export const adversaryLimiter = new SlidingWindowLimiter({ limit: ADVERSARY_RATE_PER_IP });

/**
 * 「它」这一回合能不能用模型。先查每小时（内存），再扣每日（落库）。
 * ADVERSARY_DAILY_CAP=0 表示不用模型。
 * @param {string} ip
 * @returns {{ ok: true } | { ok: false, reason: 'off' | 'hourly' | 'daily' }}
 */
export function adversaryTake(ip) {
  if (ADVERSARY_DAILY_CAP === 0) return { ok: false, reason: 'off' };
  if (!adversaryLimiter.allow(ip)) return { ok: false, reason: 'hourly' };
  const r = takeDailyUsage({ day: beijingDayKey(), scope: 'adversary', actor: USAGE_ACTOR, limit: ADVERSARY_DAILY_CAP });
  return r.ok ? { ok: true } : { ok: false, reason: 'daily' };
}

/** @param {string} ip */
export const rateAllow = (ip) => generateLimiter.allow(ip);

/**
 * 站级每日生成额度。
 *
 * 计数落在 usage_daily 表里，不再存进程内存 —— 之前每次部署重启
 * 额度就归零，等于部署一次额度就重置（实测用户能无限刷）。
 */
const USAGE_ACTOR = 'site';
export const USAGE_KEEP_DAYS = 30;

export function dailyUsed() {
  return readDailyUsage({ day: beijingDayKey(), scope: 'generate', actor: USAGE_ACTOR });
}

export function dailyTake() {
  return takeDailyUsage({
    day: beijingDayKey(),
    scope: 'generate',
    actor: USAGE_ACTOR,
    limit: CFG.dailyCap,
  }).ok;
}

/**
 * 配图额度。
 *
 * 生图比生成文字贵（每张 30-60 秒、真金白银），所以单独一套闸：
 *   - 每人每天 IMAGE_DAILY_CAP 张（游客也算一个人，就是它的隐藏账号）→ 落库，重启不丢
 *   - 每个 IP 每小时 IMAGE_RATE_PER_IP 张 → 留在内存，本来就是短窗口，重启清零无所谓
 *
 * 先查每小时（内存，便宜），再扣每天（数据库），顺序和语义都不能反：
 * 反了的话被小时限制挡回的请求会白白吃掉一个日额度。
 *
 * @param {string} actorId
 * @param {string} ip
 * @returns {{ ok: true, remaining: number | null } | { ok: false, reason: 'hourly' | 'daily' }}
 */
export function imageQuotaTake(actorId, ip) {
  if (!imageLimiter.allow(ip)) return { ok: false, reason: 'hourly' };
  const result = takeDailyUsage({
    day: beijingDayKey(),
    scope: 'image',
    actor: actorId,
    limit: IMAGE_LIMITS.dailyCap,
  });
  if (!result.ok) return { ok: false, reason: 'daily' };
  return { ok: true, remaining: result.remaining };
}
