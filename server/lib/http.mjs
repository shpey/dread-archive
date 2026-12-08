// @ts-check
/**
 * http.mjs —— 请求/响应小工具。
 *
 * 所有路由共用的响应格式、请求体读取、同源校验、客户端 IP 解析都在这里，
 * 路由模块不再各自拼响应头。
 */

import { MAX_BODY_BYTES, TRUST_PROXY_HOPS } from '../config.mjs';

/** @typedef {import('node:http').IncomingMessage} Req */
/** @typedef {import('node:http').ServerResponse} Res */

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

/**
 * JSON 响应。extraHeaders 主要用于 Set-Cookie。
 * @param {Res} res
 * @param {number} status
 * @param {unknown} payload
 * @param {Record<string, string | string[]>} [extraHeaders]
 */
export function sendJson(res, status, payload, extraHeaders = {}) {
  const buf = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, { ...JSON_HEADERS, 'Content-Length': buf.length, ...extraHeaders });
  res.end(buf);
}

/** 兼容旧名：带额外响应头的 JSON 响应 */
export const sendJsonWith = sendJson;

/**
 * @param {Res} res
 * @param {string} location
 * @param {Record<string, string | string[]>} [extraHeaders]
 */
export function redirect(res, location, extraHeaders = {}) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...extraHeaders });
  res.end();
}

/* ── 常用错误响应：统一 kind / 状态码，路由里不再手写 ── */

/** @param {Res} res */
export const forbidden = (res) => sendJson(res, 403, { ok: false, kind: 'forbidden' });
/** @param {Res} res @param {string} [message] */
export const notFound = (res, message) =>
  sendJson(res, 404, message ? { ok: false, kind: 'not-found', message } : { ok: false, kind: 'not-found' });
/** @param {Res} res @param {string} [message] */
export const badInput = (res, message) =>
  sendJson(res, 400, message ? { ok: false, kind: 'badinput', message } : { ok: false, kind: 'badinput' });
/** @param {Res} res */
export const methodNotAllowed = (res) => sendJson(res, 405, { ok: false, kind: 'badinput' });

/**
 * 同源校验。
 *
 * 会话 cookie 是 SameSite=Lax，跨站的表单提交带不上 cookie，
 * 但为防浏览器实现差异和遗漏，所有改状态的请求再核一次 Origin。
 * 没有 Origin（同源 GET、老浏览器）时放行——此时 SameSite 已足够。
 * @param {Req} req
 */
export function sameOriginOk(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * 同源校验失败时直接回 403。返回 true 表示已拒绝，调用方应 return。
 * @param {Req} req
 * @param {Res} res
 */
export function rejectCrossOrigin(req, res) {
  if (sameOriginOk(req)) return false;
  forbidden(res);
  return true;
}

/**
 * 客户端 IP，用于限流与日志。
 *
 * X-Forwarded-For 形如 "客户端自填, …, 代理1看到的, 代理2看到的"，只有最右边
 * TRUST_PROXY 项是我们自己的代理写进去的，可信；最左边那项谁都能伪造。
 * @param {Req} req
 * @param {number} [hops]
 */
export function clientIp(req, hops = TRUST_PROXY_HOPS) {
  const socketIp = req.socket?.remoteAddress || 'unknown';
  if (hops <= 0) return socketIp;
  const xff = req.headers['x-forwarded-for'];
  const raw = Array.isArray(xff) ? xff.join(',') : xff;
  if (typeof raw !== 'string' || !raw.trim()) return socketIp;
  const chain = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!chain.length) return socketIp;
  return chain[Math.max(0, chain.length - hops)];
}

/**
 * 只允许本机访问的接口用：nginx 反代时看 X-Forwarded-For 也不行，必须直连。
 * @param {Req} req
 */
export function isLoopback(req) {
  // 经过反代的请求一定带 X-Forwarded-For，此时 socket 地址是 nginx 的 127.0.0.1，
  // 只看 socket 会把公网流量误判成本机（曾经就是这样漏出去的）
  if (req.headers['x-forwarded-for']) return false;
  const addr = req.socket?.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

/**
 * 路径参数解码；非法的百分号编码返回 null（调用方回 400，而不是抛成 500）。
 * @param {string} value
 */
export function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** 日志里只记 IP 前缀 @param {unknown} ip */
export function maskIp(ip) {
  if (typeof ip !== 'string') return 'unknown';
  if (ip.includes(':')) return ip.split(':').slice(0, 3).join(':') + '::';
  const parts = ip.split('.');
  return parts.length === 4 ? `${parts[0]}.${parts[1]}.${parts[2]}.0` : 'unknown';
}

/**
 * 读完整请求体，超过上限立刻断开。
 * @param {Req} req
 * @param {number} [maxBytes]
 * @returns {Promise<Buffer>}
 */
export function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    /** @type {Buffer[]} */
    const chunks = [];
    /** @param {Error} err */
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      // 之前这里写死了 MAX_BODY_BYTES，调用方传的 maxBytes 被忽略：
      // 导入上百 KB 的导出文件永远 413
      if (size > maxBytes) {
        req.destroy();
        fail(Object.assign(new Error('too large'), { tooLarge: true }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('aborted', () => fail(new Error('aborted')));
    req.on('error', (err) => fail(err));
  });
}

/**
 * 读 JSON 请求体。失败时已经回了 4xx，返回 undefined，调用方直接 return。
 * @param {Req} req
 * @param {Res} res
 * @param {{ maxBytes?: number }} [options]
 * @returns {Promise<any>}
 */
export async function readJsonBody(req, res, { maxBytes = MAX_BODY_BYTES } = {}) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    sendJson(res, 413, { ok: false, kind: 'badinput', message: '请求体过大' });
    return undefined;
  }
  let raw;
  try {
    raw = await readBody(req, maxBytes);
  } catch (err) {
    sendJson(res, /** @type {any} */ (err)?.tooLarge ? 413 : 400, { ok: false, kind: 'badinput', message: '请求体读取失败' });
    return undefined;
  }
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    sendJson(res, 400, { ok: false, kind: 'badinput', message: '不是合法 JSON' });
    return undefined;
  }
}

/**
 * 统一的兜底错误处理：不把堆栈和内部信息回给浏览器。
 * @param {Res} res
 * @param {unknown} err
 * @param {boolean} [isRedirect]
 */
export function fail(res, err, isRedirect = false) {
  console.error(`[dread] 请求异常: ${errorText(err).slice(0, 200)}`);
  if (res.headersSent) return;
  if (isRedirect) {
    redirect(res, '/?login=failed');
    return;
  }
  sendJson(res, 500, { ok: false, kind: 'server', message: '服务端异常' });
}

/** 把任意抛出值变成日志可用的一行文本 @param {unknown} err */
export function errorText(err) {
  return String(/** @type {any} */ (err)?.message || err);
}
