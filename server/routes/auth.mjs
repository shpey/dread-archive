/**
 * routes/auth.mjs —— 注册 / 登录 / 登出 / 改密码 / 恢复码 / linux.do OAuth。
 */

import { createHash, randomBytes } from 'node:crypto';

import { IMAGE, OAUTH } from '../config.mjs';
import {
  findUserById,
  findUserByUsername,
  findUserByLinuxdoSub,
  createUser,
  touchLogin,
  saveOauthState,
  takeOauthState,
  adoptGuestData,
} from '../db.mjs';
import {
  register as registerUser,
  login as loginUser,
  currentUser,
  destroySession,
  issueSession,
  sessionCookie,
  clearCookie,
  clearGuestCookie,
  readGuestUser,
  isSecureRequest,
  changePassword,
  readCookie,
  SESSION_COOKIE,
  issueRecoveryCode,
  recoverWithCode,
} from '../auth.mjs';
import { buildAuthorizeUrl, exchangeCode, fetchUserinfo, normalizeProfile, base64url } from '../oauth.mjs';
import { clientIp, maskIp, readJsonBody, redirect, rejectCrossOrigin, sendJson, errorText } from '../lib/http.mjs';
import { recoveryLimiter, authLimiter } from '../lib/quota.mjs';

export function handleAuthConfig(req, res) {
  sendJson(res, 200, {
    ok: true,
    register: true,
    linuxdo: OAUTH.enabled,
    images: IMAGE.enabled,
  });
}

/** 若当前浏览器带有游客身份，将其副本/分享/战绩过户到正式账号 */
function adoptCurrentGuest(req, targetUser) {
  const guest = readGuestUser(req);
  if (!guest || guest.id === targetUser.id) return { adopted: false, cases: 0, shares: 0, plays: 0 };
  const moved = adoptGuestData(guest.id, targetUser.id);
  if (moved.cases || moved.plays || moved.shares) {
    console.log(
      `[dread] 游客数据转正 from=${guest.username} to=${targetUser.username} cases=${moved.cases} plays=${moved.plays} shares=${moved.shares}`
    );
  }
  return { adopted: true, ...moved };
}

/**
 * 登录成功的公共收尾：过户游客数据、签发会话、组装 Set-Cookie。
 * 注册 / 密码登录 / linux.do 登录三条路径共用。
 */
function startSession(req, user) {
  const migrated = adoptCurrentGuest(req, user);
  const { token } = issueSession(user, { ip: clientIp(req), userAgent: req.headers['user-agent'] });
  const secure = isSecureRequest(req);
  const cookies = migrated.adopted
    ? [sessionCookie(token, { secure }), clearGuestCookie()]
    : sessionCookie(token, { secure });
  return { migrated, cookies };
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name || user.username,
    avatarUrl: user.avatar_url,
  };
}

/**
 * linux.do 用户名可能含本地不允许的字符、过长、以 guest_ 开头，或已被占用。
 * 规整成合法用户名后逐个尝试后缀，保证唯一。
 */
export function pickOauthUsername(profile) {
  const sub = String(profile.sub || '');
  let base = String(profile.username || '')
    .replace(/[^A-Za-z0-9_\u4e00-\u9fa5-]/g, '')
    .slice(0, 16);
  if (base.length < 3 || /^guest_/i.test(base)) base = `linuxdo_${sub.replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || 'user'}`;
  if (!findUserByUsername(base)) return base;
  for (let i = 0; i < 50; i += 1) {
    const suffix = i === 0 ? sub.replace(/[^A-Za-z0-9]/g, '').slice(0, 4) : randomBytes(3).toString('hex');
    const candidate = `${base.slice(0, 24 - suffix.length - 1)}_${suffix}`;
    if (!findUserByUsername(candidate)) return candidate;
  }
  return `linuxdo_${randomBytes(6).toString('hex')}`;
}

export async function handleRegister(req, res) {
  if (rejectCrossOrigin(req, res)) return;
  if (!authLimiter.allow(clientIp(req))) {
    sendJson(res, 429, { ok: false, kind: 'ratelimit', message: '尝试次数太多，请 15 分钟后再试' });
    return;
  }
  const body = await readJsonBody(req, res);
  if (body === undefined) return;

  const result = registerUser({ username: body?.username, email: body?.email, password: body?.password });
  if (!result.ok) {
    sendJson(res, 400, { ok: false, kind: 'register-failed', message: result.error });
    return;
  }

  const { migrated, cookies } = startSession(req, result.user);
  sendJson(res, 200, { ok: true, migratedCases: migrated.cases, user: publicUser(result.user) }, { 'Set-Cookie': cookies });
  console.log(`[dread] 注册成功 user=${result.user.username} ip=${maskIp(clientIp(req))}`);
}

export async function handleLogin(req, res) {
  if (rejectCrossOrigin(req, res)) return;
  if (!authLimiter.allow(clientIp(req))) {
    sendJson(res, 429, { ok: false, kind: 'ratelimit', message: '尝试次数太多，请 15 分钟后再试' });
    return;
  }
  const body = await readJsonBody(req, res);
  if (body === undefined) return;

  const result = loginUser({ username: body?.username, password: body?.password });
  if (!result.ok) {
    // 登录失败不做区分提示，也不写用户名日志
    sendJson(res, 401, { ok: false, kind: 'login-failed', message: result.error });
    return;
  }

  touchLogin(result.user.id);
  const { migrated, cookies } = startSession(req, result.user);
  sendJson(res, 200, { ok: true, migratedCases: migrated.cases, user: publicUser(result.user) }, { 'Set-Cookie': cookies });
  console.log(`[dread] 登录成功 user=${result.user.username} ip=${maskIp(clientIp(req))}`);
}

/** 会话 token 的哈希（与 auth.mjs 内部一致，用于保留当前会话） */
function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function handleLogout(req, res) {
  // 跨站页面不能把用户登出（登出 CSRF）
  if (rejectCrossOrigin(req, res)) return;
  destroySession(req);
  sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookie() });
}

/** 改密码：要登录，要验旧密码，成功后踢掉其它设备的会话 */
export async function handlePasswordChange(req, res) {
  if (rejectCrossOrigin(req, res)) return;
  const user = currentUser(req);
  if (!user) {
    sendJson(res, 401, { ok: false, kind: 'need-login', message: '请先登录' });
    return;
  }
  const body = await readJsonBody(req, res);
  if (body === undefined) return;

  // 保留当前会话：改完密码不该把自己踢下线
  const token = readCookie(req, SESSION_COOKIE);
  const keepTokenHash = token ? sha256Hex(token) : null;

  const result = changePassword({
    userId: user.id,
    currentPassword: body?.currentPassword,
    newPassword: body?.newPassword,
    keepTokenHash,
  });
  if (!result.ok) {
    sendJson(res, 400, { ok: false, kind: 'password-failed', message: result.error });
    return;
  }
  console.log(`[dread] 改密码 user=${user.username} 吊销其它会话 ${result.revokedSessions} 个`);
  sendJson(res, 200, { ok: true, revokedSessions: result.revokedSessions });
}

/**
 * POST /api/account/recovery —— 生成一枚恢复码（要登录）。
 *
 * 原文只在这里返回一次，之后库里只有哈希。生成新的会顶掉旧的，
 * 所以不存在"旧码还能用"的模糊状态。
 */
export async function handleRecoveryIssue(req, res) {
  if (rejectCrossOrigin(req, res)) return;
  const user = currentUser(req);
  if (!user) {
    sendJson(res, 401, { ok: false, kind: 'need-login', message: '请先登录' });
    return;
  }
  if (!recoveryLimiter.allow(clientIp(req))) {
    sendJson(res, 429, { ok: false, kind: 'ratelimit', message: '操作太频繁，稍后再试' });
    return;
  }

  const result = issueRecoveryCode(user.id);
  if (!result.ok) {
    sendJson(res, 400, { ok: false, kind: 'recovery-failed', message: result.error });
    return;
  }
  console.log(`[dread] 生成恢复码 user=${user.username}`);
  sendJson(res, 200, { ok: true, code: result.code });
}

/**
 * POST /api/auth/recover —— 用恢复码重设密码（公开接口）。
 *
 * 这是唯一不需要登录就能改密码的入口，所以三道闸：
 * 同源、按 IP 限流、失败提示不区分原因。
 */
export async function handleRecover(req, res) {
  if (rejectCrossOrigin(req, res)) return;
  if (!recoveryLimiter.allow(clientIp(req))) {
    sendJson(res, 429, { ok: false, kind: 'ratelimit', message: '尝试太频繁，请稍后再试' });
    return;
  }
  const body = await readJsonBody(req, res);
  if (body === undefined) return;

  const result = recoverWithCode({
    username: body?.username,
    code: body?.code,
    newPassword: body?.newPassword,
  });
  if (!result.ok) {
    // 不写用户名日志：这条路径专门被暴力尝试
    sendJson(res, 400, { ok: false, kind: 'recover-failed', message: result.error });
    return;
  }
  console.log(`[dread] 用恢复码重设密码 user=${result.username} 吊销会话 ${result.revokedSessions} 个`);
  sendJson(res, 200, { ok: true, revokedSessions: result.revokedSessions });
}

export function handleMe(req, res) {
  const user = currentUser(req);
  // 告诉前端这个账号有没有本地密码：linux.do 账号没有，改密码表单要区别对待
  const hasPassword = user ? Boolean(findUserById(user.id)?.password_hash) : false;
  sendJson(res, 200, { ok: true, user: user ? { ...user, hasPassword } : null });
}

/* ─────────────────────────────────────────── linux.do OAuth ─────────── */

export function handleLinuxdoStart(req, res) {
  if (!OAUTH.enabled) {
    sendJson(res, 200, { ok: false, kind: 'oauth-disabled', message: 'linux.do 登录尚未配置' });
    return;
  }
  const state = base64url(randomBytes(24));
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash('sha256').update(verifier).digest());

  saveOauthState({ state, codeVerifier: verifier });
  redirect(res, buildAuthorizeUrl({ config: OAUTH, state, codeChallenge: challenge }));
}

export async function handleLinuxdoCallback(req, res, query) {
  if (!OAUTH.enabled) {
    redirect(res, '/?login=oauth-disabled');
    return;
  }
  const state = query.get('state') || '';
  const code = query.get('code') || '';
  const error = query.get('error');

  if (error) {
    // 把 linux.do 给的原因带回去：最常见的是 redirect_uri_mismatch
    // （应用后台填的回调地址和我们对不上），只提示"已取消"会误导排查方向
    redirect(res, `/?login=denied&reason=${encodeURIComponent(String(error))}`);
    return;
  }
  const saved = (() => {
    try {
      return takeOauthState(state);
    } catch {
      return null;
    }
  })();
  if (!saved || !code) {
    redirect(res, '/?login=state-invalid');
    return;
  }

  try {
    const tokens = await exchangeCode({ config: OAUTH, code, codeVerifier: saved.code_verifier });
    const info = await fetchUserinfo({ config: OAUTH, accessToken: tokens.access_token });
    const profile = normalizeProfile(info);

    // 已绑定的直接登录，否则新建。
    // 不按邮箱自动绑定已有本地账号：本地注册的邮箱没有验证过，谁都能先用别人的邮箱
    // 注册一个号，等对方用 linux.do 登录时把身份"接"过来。（原代码拿邮箱去查用户名，
    // 实际上从未生效。）需要合并的用户可以登录后在账号页绑定。
    let user = findUserByLinuxdoSub(profile.sub);
    if (!user) {
      const username = pickOauthUsername(profile);
      user = createUser({
        username,
        email: null, // 不用 linux.do 邮箱占用本地唯一键，避免和已注册邮箱冲突
        passwordHash: null,
        displayName: profile.displayName,
        linuxdoSub: profile.sub,
        avatarUrl: profile.avatarUrl,
      });
    }

    touchLogin(user.id);
    const { cookies } = startSession(req, user);
    redirect(res, '/?login=ok', { 'Set-Cookie': cookies });
    console.log(`[dread] linux.do 登录成功 user=${user.username}`);
  } catch (err) {
    console.error(`[dread] linux.do 登录失败: ${errorText(err).slice(0, 200)}`);
    redirect(res, '/?login=failed');
  }
}
