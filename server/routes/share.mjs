/**
 * routes/share.mjs —— 分享链接：创建 / 撤销 / 公开只读 / 公开取图 / 带 og 标签的短链页。
 */

import { redactDeep, renderTokens } from '../../src/personal.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { CONTENT_SECURITY_POLICY } from './static.mjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { PUBLIC_DIR, PUBLIC_ORIGIN } from '../config.mjs';
import {
  findCaseForUser,
  findActiveShare,
  createShare,
  revokeShares,
  findSharePayload,
  incrementShareViews,
  listImages,
  findImage,
  casePopularity,
} from '../db.mjs';
import { base64url } from '../oauth.mjs';
import { clientIp, readJsonBody, redirect, rejectCrossOrigin, sendJson } from '../lib/http.mjs';
import { sendImage } from '../lib/files.mjs';
import { shareLimiter } from '../lib/quota.mjs';

/** 分享必须是登录用户：游客 7 天后会被清理，链接会莫名其妙失效 */
export async function handleShareCreate(req, res, user, caseKey) {
  if (rejectCrossOrigin(req, res)) return;
  if (String(user.username || '').startsWith('guest_')) {
    sendJson(res, 200, { ok: false, kind: 'need-login', message: '分享需要登录账号（游客档案 7 天后会被清理）' });
    return;
  }
  const owned = findCaseForUser(caseKey, user.id);
  if (!owned) {
    sendJson(res, 404, { ok: false, kind: 'not-found' });
    return;
  }

  /**
   * 有效期：请求里给 days（0 = 永久），没给就按 30 天。
   * 默认不给永久，是因为分享链接一旦泄露，作者多半不会记得回来撤销。
   */
  let days = 30;
  // 只在实际带了请求体时才解析：POST 不带 body 时 Content-Length 是 "0"，
  // 直接解析会得到"不是合法 JSON"，把合法的无参分享挡掉
  if (Number(req.headers['content-length'] || 0) > 0) {
    const body = await readJsonBody(req, res);
    if (body === undefined) return;
    if (body?.days !== undefined) days = Math.max(0, Math.min(365, Math.trunc(Number(body.days)) || 0));
  }

  const existing = findActiveShare(caseKey);
  let share = existing;
  if (!share) {
    share = createShare({ token: base64url(randomBytes(32)), caseKey, userId: user.id, days });
    console.log(`[dread] 创建分享 user=${user.username} key=${caseKey} token=${share.token.slice(0, 8)}…`);
  }
  sendJson(res, 200, {
    ok: true,
    token: share.token,
    path: `/s/${share.token}`,
    views: share.views,
    // 已有分享时沿用旧的，expiresAt 可能和这次请求的 days 不一致，前端要如实显示
    expiresAt: share.expiresAt || null,
    reused: Boolean(existing),
  });
}

export function handleShareRevoke(req, res, user, caseKey) {
  if (rejectCrossOrigin(req, res)) return;
  const owned = findCaseForUser(caseKey, user.id);
  if (!owned) {
    sendJson(res, 404, { ok: false, kind: 'not-found' });
    return;
  }
  const done = revokeShares(caseKey, user.id);
  sendJson(res, 200, { ok: true, revoked: done });
}

/** GET /api/shared/:token —— 公开读取，不需要任何 cookie */
export function handleSharedView(req, res, token) {
  if (!shareLimiter.allow(clientIp(req))) {
    sendJson(res, 429, { ok: false, kind: 'ratelimit', message: '访问太频繁，稍后再试' });
    return;
  }
  const payload = findSharePayload(token);
  if (!payload) {
    sendJson(res, 404, { ok: false, kind: 'not-found', message: '链接不存在或已撤销' });
    return;
  }
  incrementShareViews(token);

  // 只暴露分享需要的东西：正文 + 有哪些配图，不给 caseKey / userId
  const images = listImages(payload.caseKey).filter((i) => i.status === 'ready');
  sendJson(res, 200, {
    ok: true,
    // v4：副本里的个人化占位符一律换成泛称——分享出去的东西不能带任何人的答案
    record: redactDeep(payload.record),
    ownerName: payload.ownerName,
    sharedAt: payload.sharedAt,
    views: payload.views + 1,
    art: images.map((i) => ({ target: i.target, kind: i.kind, url: `/api/shared/${token}/art/${i.target}` })),
    // 这份副本被玩过多少次：分享页上给点"有人玩过"的证明
    popularity: casePopularity(payload.caseKey),
    playable: true,
  });
}

/** 公开取图：token 就是凭证 */
export async function handleSharedArt(req, res, token, target) {
  if (!shareLimiter.allow(clientIp(req))) {
    sendJson(res, 429, { ok: false, kind: 'ratelimit' });
    return;
  }
  const payload = findSharePayload(token);
  if (!payload) {
    sendJson(res, 404, { ok: false, kind: 'not-found' });
    return;
  }
  // 链接本身就是凭证，可以让中间层缓存一天，减少回源
  await sendImage(res, findImage(payload.caseKey, target), 'public, max-age=86400');
}

/** HTML 属性/文本转义 */
export const escapeHtml = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * /s/:token —— 短链：爬虫不跑 JS，所以这里直接把带 og 标签的 HTML 吐出来；
 * 人访问时前端会接管渲染成完整只读页。
 */
export async function handleShortLink(req, res, pathname) {
  const token = pathname.slice('/s/'.length).replace(/[^A-Za-z0-9_-]/g, '');
  if (!token) {
    redirect(res, '/');
    return;
  }
  const shared = findSharePayload(token);
  if (!shared) {
    redirect(res, '/?share=' + token);
    return;
  }
  let html = '';
  try {
    html = await readFile(join(PUBLIC_DIR, 'index.html'), 'utf8');
  } catch {
    redirect(res, `/?share=${token}`);
    return;
  }
  const title = `${renderTokens(shared.record.title || '副本', null)} · 歧路档案`;
  const inlineScript = `history.replaceState(null,'','/?share=${token}');`;
  const intro = renderTokens(String(shared.record.intro || ''), null).slice(0, 110);
  const scene = findImage(shared.caseKey, 'scene');
  const imageUrl = scene && scene.status === 'ready' ? `${PUBLIC_ORIGIN}/api/shared/${token}/art/scene` : `${PUBLIC_ORIGIN}/assets/covers/clocktower.webp`;
  html = html
    .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(title)}</title>`)
    .replace(/<meta name="description" content="[^"]*"/, `<meta name="description" content="${escapeHtml(intro)}"`)
    .replace(/<meta property="og:title" content="[^"]*"/, `<meta property="og:title" content="${escapeHtml(title)}"`)
    .replace(/<meta property="og:description" content="[^"]*"/, `<meta property="og:description" content="${escapeHtml(intro)}"`)
    .replace(/<meta property="og:image" content="[^"]*"/, `<meta property="og:image" content="${escapeHtml(imageUrl)}"`)
    // 前端启动时仍然按 ?share= 走只读视图
    .replace('<head>', `<head>\n    <script>${inlineScript}</script>`);

  // 和静态页一样的安全头；内联脚本按内容哈希放行（之前这一页没有 CSP，也能被 iframe 嵌入）
  const scriptHash = createHash('sha256').update(inlineScript).digest('base64');
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': CONTENT_SECURITY_POLICY.replace("script-src 'self'", `script-src 'self' 'sha256-${scriptHash}'`),
  });
  res.end(html);
}
