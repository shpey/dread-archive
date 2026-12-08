/**
 * auth.mjs —— 注册 / 登录 / 会话。
 *
 * 零依赖，全部用 node:crypto。
 *
 * 安全约定（改动前先读）：
 *   1. 密码用 scrypt + 每用户随机盐，存成 `scrypt$N$r$p$salt$hash`，可以随时换参数。
 *   2. 会话 token 只在浏览器里出现一次，库里只存 sha256(token)。
 *      库被拖走也换不出可用会话。
 *   3. Cookie 一律 HttpOnly + SameSite=Lax；走 HTTPS 时再加 Secure。
 *   4. 登录失败**不区分**「用户不存在」和「密码错误」，避免账号枚举。
 *   5. 用户名/邮箱不允许出现空白字符与大小写歧义（统一 lower 后比较）。
 */

import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import {
  clearUserRecovery,
  createSession,
  createUser,
  deleteSession,
  deleteSessionsForUser,
  findSession,
  findUserByEmail,
  findUserById,
  findUserByUsername,
  purgeExpiredSessions,
  setUserRecovery,
  updateUserPassword,
} from './db.mjs';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000; // 30 天
export const SESSION_COOKIE = 'dread_sid';

/* ─────────────────────────────────────────── 密码 ───────────────────── */

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }).toString('hex');
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt}$${hash}`;
}

export function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, salt, expected] = parts;
  let actual;
  try {
    actual = scryptSync(password, salt, SCRYPT.keylen, { N: Number(N), r: Number(r), p: Number(p) }).toString('hex');
  } catch {
    return false;
  }
  const a = Buffer.from(actual, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/* ─────────────────────────────────────────── 校验 ───────────────────── */

export function validateUsername(name) {
  const value = String(name || '').trim();
  if (value.length < 3 || value.length > 24) return { ok: false, error: '用户名需要 3-24 个字符' };
  if (!/^[A-Za-z0-9_\u4e00-\u9fa5-]+$/.test(value)) return { ok: false, error: '用户名只能包含中英文、数字、下划线和连字符' };
  // guest_ 是游客隐藏账号的命名空间：真实账号占用它会被当成游客（不能分享、
  // 不能注销），并在游客清理时连同数据一起被删掉
  if (/^guest_/i.test(value)) return { ok: false, error: '用户名不能以 guest_ 开头' };
  return { ok: true, value };
}

export function validateEmail(email) {
  const value = String(email || '').trim();
  if (!value) return { ok: true, value: null };
  if (value.length > 160) return { ok: false, error: '邮箱过长' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return { ok: false, error: '邮箱格式不正确' };
  return { ok: true, value: value.toLowerCase() };
}

export function validatePassword(password) {
  const value = String(password || '');
  if (value.length < 8) return { ok: false, error: '密码至少 8 位' };
  if (value.length > 200) return { ok: false, error: '密码过长' };
  return { ok: true, value };
}

/* ─────────────────────────────────────────── 注册 / 登录 ────────────── */

export function register({ username, email, password }) {
  const u = validateUsername(username);
  if (!u.ok) return { ok: false, error: u.error };
  const e = validateEmail(email);
  if (!e.ok) return { ok: false, error: e.error };
  const p = validatePassword(password);
  if (!p.ok) return { ok: false, error: p.error };

  if (findUserByUsername(u.value)) return { ok: false, error: '这个用户名已经被占用了' };
  if (e.value && findUserByEmail(e.value)) return { ok: false, error: '这个邮箱已经注册过了' };

  const user = createUser({
    username: u.value,
    email: e.value,
    passwordHash: hashPassword(p.value),
    displayName: u.value,
  });
  return { ok: true, user };
}

export function login({ username, password }) {
  const account = String(username || '').trim();
  // 允许用用户名或邮箱登录
  const user = findUserByUsername(account) || findUserByEmail(account);
  // 统一失败文案：不泄露账号是否存在
  const fail = { ok: false, error: '用户名或密码不正确' };
  if (!user) {
    // 仍然跑一次 scrypt，避免用响应时间区分「无此用户」
    verifyPassword(String(password || ''), hashPassword('dummy'));
    return fail;
  }
  if (!user.password_hash) return { ok: false, error: '这个账号是用 linux.do 登录的，请走 linux.do 登录' };
  if (!verifyPassword(String(password || ''), user.password_hash)) return fail;
  return { ok: true, user };
}

/* ─────────────────────────────────────────── 改密码 ─────────────────── */

/**
 * 已登录状态下改密码。
 *
 * 安全要求：必须验旧密码（防止会话被劫持后直接改掉），
 * 成功后吊销**其他**设备上的会话，但保留当前这条，别把用户自己踢下线。
 */
export function changePassword({ userId, currentPassword, newPassword, keepTokenHash = null }) {
  const user = findUserById(userId);
  if (!user) return { ok: false, error: '账号不存在' };

  if (!user.password_hash) {
    return {
      ok: false,
      error: '这个账号是用 linux.do 登录的，没有本地密码。请用 linux.do 登录后继续使用。',
    };
  }
  if (!verifyPassword(String(currentPassword || ''), user.password_hash)) {
    return { ok: false, error: '当前密码不正确' };
  }

  const next = validatePassword(newPassword);
  if (!next.ok) return { ok: false, error: next.error };
  if (String(currentPassword) === next.value) return { ok: false, error: '新密码不能和当前密码相同' };

  updateUserPassword(user.id, hashPassword(next.value));
  const revoked = deleteSessionsForUser(user.id, keepTokenHash);
  return { ok: true, revokedSessions: revoked };
}

const sha256 = (v) => createHash('sha256').update(v).digest('hex');

/* ─────────────────────────────────────── 恢复码 ───────────────────── */

/**
 * 恢复码：没有邮件服务时的自救通道。
 *
 * 注册时不给，由用户在账号页主动生成——因为它是**一次性**的，
 * 生成新的会顶掉旧的，自动发放等于随时可能被覆写。
 *
 * 用去掉易混字符的字母表（没有 0/O/1/I/L），16 位，写成 4-4-4-4。
 * 熵 ≈ 30^16，比密码猜的空间大得多；即便这样，接口层仍然限流。
 */
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const RECOVERY_LENGTH = 16;

export function generateRecoveryCode() {
  const bytes = randomBytes(RECOVERY_LENGTH);
  let out = '';
  for (let i = 0; i < RECOVERY_LENGTH; i += 1) {
    out += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
    if (i % 4 === 3 && i !== RECOVERY_LENGTH - 1) out += '-';
  }
  return out;
}

/** 用户抄下来的格式千奇百怪（空格/小写/漏横线），统一成规范形式 */
export function normalizeRecoveryCode(input) {
  const raw = String(input || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (raw.length !== RECOVERY_LENGTH) return '';
  if ([...raw].some((ch) => !RECOVERY_ALPHABET.includes(ch))) return '';
  return raw;
}

/** 为当前账号生成一枚新恢复码；原文只在这一刻返回，之后库里只有哈希 */
export function issueRecoveryCode(userId) {
  const user = findUserById(userId);
  if (!user) return { ok: false, error: '账号不存在' };
  if (!user.password_hash) {
    return { ok: false, error: '这个账号是用 linux.do 登录的，没有本地密码，不需要恢复码。' };
  }
  const code = generateRecoveryCode();
  setUserRecovery(user.id, hashPassword(normalizeRecoveryCode(code)));
  return { ok: true, code };
}

// 用户不存在时也跑一次 scrypt，避免靠响应时间分出"哪个用户名存在"。
// 惰性初始化：模块加载时跑一次 scrypt 没必要，第一次真需要时再算。
let dummyHashCache = null;
function dummyHash() {
  if (!dummyHashCache) dummyHashCache = hashPassword('dread-archive-dummy-recovery-placeholder');
  return dummyHashCache;
}

/**
 * 用恢复码重设密码。
 *
 * 三条不变式：
 * 1. 「用户名不存在」「没生成过恢复码」「恢复码不对」返回**同一句**提示——
 *    否则这个接口就成了用户名探测器。
 * 2. 成功即作废这枚码（一次性），并且吊销全部会话。
 * 3. 密码规则和改密码走同一套校验，不在这里另立标准。
 */
export function recoverWithCode({ username, code, newPassword }) {
  const normalized = normalizeRecoveryCode(code);
  const user = findUserByUsername(String(username || '').trim());
  const stored = user?.recovery_hash || dummyHash();
  const matched = normalized ? verifyPassword(normalized, stored) : false;

  if (!normalized || !user || !user.recovery_hash || !matched) {
    // 格式错也走这里：错误提示不区分"码格式不对"和"码不对"，少给一条探测线索
    return { ok: false, error: '用户名或恢复码不正确' };
  }

  const next = validatePassword(newPassword);
  if (!next.ok) return { ok: false, error: next.error };

  updateUserPassword(user.id, hashPassword(next.value));
  clearUserRecovery(user.id);
  const revoked = deleteSessionsForUser(user.id);
  return { ok: true, revokedSessions: revoked, username: user.username };
}

export function issueSession(user, { ip, userAgent }) {
  purgeExpiredSessions();
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  createSession({ tokenHash: sha256(token), userId: user.id, expiresAt, ip, userAgent });
  return { token, expiresAt };
}

/** 从请求里取当前用户；无效/过期的会话返回 null */
export function currentUser(req) {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return null;
  const session = findSession(sha256(token));
  if (!session) return null;
  if (Date.parse(session.expires_at) < Date.now()) {
    deleteSession(session.token_hash);
    return null;
  }
  return {
    id: session.user_id,
    username: session.username,
    displayName: session.display_name || session.username,
    avatarUrl: session.avatar_url,
    email: session.email,
  };
}

export function destroySession(req) {
  const token = readCookie(req, SESSION_COOKIE);
  if (token) deleteSession(sha256(token));
}

/* ─────────────────────────────────────────── Cookie ─────────────────── */

export function readCookie(req, name) {
  const raw = req.headers?.cookie;
  if (!raw) return null;
  for (const part of String(raw).split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== name) continue;
    // 非法百分号编码之前会直接抛出，任何带这种 cookie 的 API 请求都变成 500
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * 组装 Set-Cookie。
 * Secure 由调用方按实际协议决定：nginx 反代时看 x-forwarded-proto，
 * 否则本地 http 调试会因为 Secure 而完全拿不到 cookie。
 */
export function sessionCookie(token, { secure, maxAgeSeconds = Math.floor(SESSION_TTL_MS / 1000) }) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function clearGuestCookie() {
  return `${GUEST_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function readGuestUser(req) {
  const existing = readCookie(req, GUEST_COOKIE);
  if (!existing || !/^[a-f0-9]{32}$/.test(existing)) return null;
  const found = findUserByUsername(`guest_${existing}`);
  return found ? toActor(found) : null;
}

export function isSecureRequest(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return proto === 'https';
}

/* ─────────────────────────────────────────── 游客身份 ───────────────── */

/**
 * 未登录也要能保存副本、生成配图 —— 否则核心体验被登录墙卡住。
 *
 * 做法：给每个浏览器一个 HttpOnly 的游客 cookie，服务端为它建一个隐藏账号
 * （用户名 `guest_<随机串>`，没有密码、不能登录）。这样：
 *   - 归属与隔离逻辑完全复用（cases.user_id / images 都挂在它名下）
 *   - 别人拿不到这个游客的副本与图片
 *   - 登录后是另一个账号，游客数据不会自动带过去（需要的话再做迁移）
 *
 * 游客行会积累，服务端定期按创建时间清理（见 purgeGuestAccounts）。
 */
export const GUEST_COOKIE = 'dread_guest';
const GUEST_TTL_SECONDS = 7 * 24 * 3600;

const isGuestUsername = (name) => String(name || '').startsWith('guest_');

function toActor(user) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name || (isGuestUsername(user.username) ? '访客' : user.username),
    avatarUrl: user.avatar_url,
    email: user.email,
  };
}

/**
 * 解析当前请求的身份：登录用户优先，其次游客，最后新建一个游客。
 * 需要下发 cookie 时会自己 setHeader（调用方的 writeHead 会带上）。
 */
export function resolveActor(req, res) {
  const user = currentUser(req);
  if (user) return { user, isGuest: false };

  const existing = readCookie(req, GUEST_COOKIE);
  if (existing && /^[a-f0-9]{32}$/.test(existing)) {
    const found = findUserByUsername(`guest_${existing}`);
    if (found) return { user: toActor(found), isGuest: true };
  }

  const token = randomBytes(16).toString('hex');
  const created = createUser({ username: `guest_${token}`, displayName: '访客' });
  if (!created) return { user: null, isGuest: false };

  if (res && typeof res.setHeader === 'function') {
    const parts = [
      `${GUEST_COOKIE}=${token}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${GUEST_TTL_SECONDS}`,
    ];
    if (isSecureRequest(req)) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
  }
  return { user: toActor(created), isGuest: true };
}


