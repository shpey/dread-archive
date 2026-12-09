/**
 * router.mjs —— URL → 处理函数。
 *
 * 只做分发：鉴权身份解析（登录用户或游客）、路径参数解码，
 * 具体逻辑都在 routes/*。顺序有讲究，改动前看注释。
 *
 * 错误处理统一：处理函数抛出的异常由 server.mjs 的顶层 try/catch 接住，
 * 回 500（OAuth 回调例外，回跳登录失败页）。
 */

import { resolveActor } from './auth.mjs';
import { sendJson, fail, errorText, safeDecode, rejectCrossOrigin } from './lib/http.mjs';
import { handleGenerate, handleGenerateStream } from './routes/generate.mjs';
import { handleMeta, handleHealth, handleStats } from './routes/meta.mjs';
import {
  handleAuthConfig,
  handleMe,
  handleRegister,
  handleLogin,
  handleLogout,
  handlePasswordChange,
  handleRecover,
  handleRecoveryIssue,
  handleLinuxdoStart,
  handleLinuxdoCallback,
} from './routes/auth.mjs';
import { handleAccountImport, handleAccountExport, handleAccountDelete, handleAccountSummary } from './routes/account.mjs';
import {
  handleCasesList,
  handleCasesCreate,
  handleCaseDelete,
  handleCaseUpdate,
  handleCaseRegenerateSection,
  handleCaseAiReview,
  handleSeriesGet,
  handleSeriesRename,
} from './routes/cases.mjs';
import { handleIllustrateBatch, handleIllustrate, handleCaseImages, serveMedia } from './routes/images.mjs';
import { handleShareCreate, handleShareRevoke, handleSharedView, handleSharedArt, handleShortLink } from './routes/share.mjs';
import { handleWorldState, handleNpcInteract } from './routes/world.mjs';
import { handleAdversaryIntent, handleProfile } from './routes/adversary.mjs';
import { handlePlayCreate, handlePlayList, handlePlaySummary } from './routes/plays.mjs';
import { serveStatic } from './routes/static.mjs';

/**
 * 取当前操作者：登录用户优先，其次是该浏览器的游客身份。
 *
 * 为什么不再一律 401：把配图和保存卡在登录后面，等于让"完整副本"的核心体验
 * 先注册才能用。改成游客身份后，隔离仍然成立（每个浏览器一个隐藏账号），
 * 成本由单独的配图额度兜住。
 */
function requireActor(req, res) {
  const actor = resolveActor(req, res);
  if (!actor.user) {
    sendJson(res, 500, { ok: false, kind: 'server', message: '无法建立会话' });
    return null;
  }
  return actor;
}

/**
 * /api/cases/<key>/<suffix> → key（已解码）；不匹配返回 null。
 * 编码非法时返回 ''：调用方按"找不到"处理（之前 decodeURIComponent 直接抛，回 500）。
 */
function caseKeyWithSuffix(pathname, suffix) {
  if (!pathname.startsWith('/api/cases/') || !pathname.endsWith(suffix)) return null;
  return safeDecode(pathname.slice('/api/cases/'.length, -suffix.length)) ?? '';
}

/** 只匹配 /api/cases/<key> 这一层，避免吃掉更深的子路径 */
function bareCaseKey(pathname) {
  if (!pathname.startsWith('/api/cases/') || pathname.split('/').filter(Boolean).length !== 3) return null;
  return safeDecode(pathname.slice('/api/cases/'.length)) ?? '';
}

export async function route(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  const pathname = url.pathname;
  const query = url.searchParams;
  const method = req.method;

  /* ── 生成（游客也能用，有每日额度与限流兜底）── */
  if (pathname === '/api/generate/stream') {
    try {
      await handleGenerateStream(req, res);
    } catch (err) {
      console.error(`[dread] 流式异常: ${errorText(err)}`);
      if (!res.headersSent) sendJson(res, 200, { ok: false, kind: 'server' });
    }
    return;
  }
  if (pathname === '/api/generate') {
    try {
      await handleGenerate(req, res);
    } catch (err) {
      console.error(`[dread] 未捕获异常: ${errorText(err)}`);
      if (!res.headersSent) sendJson(res, 200, { ok: false, kind: 'server', message: '服务端异常' });
    }
    return;
  }
  if (pathname === '/api/meta') return handleMeta(req, res);
  if (pathname === '/api/health') return handleHealth(req, res);
  if (pathname === '/api/stats') return handleStats(req, res);

  /* ── 账号 ── */
  if (pathname === '/api/auth/config') return handleAuthConfig(req, res);
  if (pathname === '/api/auth/me') return handleMe(req, res);

  /* ── 账号数据：导入 / 导出 / 注销 / 总览 ── */
  const accountRoutes = {
    'POST /api/account/import': handleAccountImport,
    'GET /api/account/export': handleAccountExport,
    'DELETE /api/account': handleAccountDelete,
    'GET /api/account/summary': handleAccountSummary,
  };
  const accountHandler = accountRoutes[`${method} ${pathname}`];
  if (accountHandler) {
    const actor = requireActor(req, res);
    if (!actor) return;
    return accountHandler(req, res, actor);
  }

  const authRoutes = {
    'POST /api/auth/register': handleRegister,
    'POST /api/auth/login': handleLogin,
    'POST /api/auth/logout': handleLogout,
    'POST /api/auth/password': handlePasswordChange,
    'POST /api/auth/recover': handleRecover,
    'POST /api/account/recovery': handleRecoveryIssue,
  };
  const authHandler = authRoutes[`${method} ${pathname}`];
  if (authHandler) return authHandler(req, res);

  /* ── linux.do OAuth ── */
  if (pathname === '/auth/linuxdo') return handleLinuxdoStart(req, res);
  if (pathname === '/auth/linuxdo/callback') {
    try {
      await handleLinuxdoCallback(req, res, query);
    } catch (err) {
      fail(res, err, true);
    }
    return;
  }

  /* ── 副本与配图：登录用户或该浏览器的游客身份，都按 user_id 隔离 ── */
  if (pathname === '/api/cases') {
    const actor = requireActor(req, res);
    if (!actor) return;
    if (method === 'GET') return handleCasesList(req, res, actor.user, actor.isGuest);
    if (method === 'POST') return handleCasesCreate(req, res, actor.user, actor.isGuest);
    sendJson(res, 405, { ok: false, kind: 'badinput' });
    return;
  }

  /** /api/cases/<key>/<子资源> 的 (方法, 后缀) → 处理函数 */
  const caseSubRoutes = [
    ['GET', '/images', handleCaseImages],
    ['POST', '/illustrate', handleIllustrateBatch],
    ['POST', '/regenerate-section', handleCaseRegenerateSection],
    ['POST', '/ai-review', handleCaseAiReview],
  ];
  for (const [m, suffix, handler] of caseSubRoutes) {
    if (method !== m) continue;
    const caseKey = caseKeyWithSuffix(pathname, suffix);
    if (caseKey === null) continue;
    const actor = requireActor(req, res);
    if (!actor) return;
    return handler(req, res, actor.user, caseKey);
  }

  /* ── 分享（创建/撤销要登录；读取公开）──
     必须排在「删除副本」之前：DELETE /api/cases/<key>/share 也是
     /api/cases/ 开头，路由顺序反了会被删副本那条抢先吃掉（实测踩到）。 */
  const shareKey = caseKeyWithSuffix(pathname, '/share');
  if (shareKey !== null) {
    const actor = requireActor(req, res);
    if (!actor) return;
    if (method === 'POST') return handleShareCreate(req, res, actor.user, shareKey);
    if (method === 'DELETE') return handleShareRevoke(req, res, actor.user, shareKey);
    sendJson(res, 405, { ok: false, kind: 'badinput' });
    return;
  }
  if (method === 'PATCH' || method === 'DELETE') {
    const caseKey = bareCaseKey(pathname);
    if (caseKey !== null) {
      const actor = requireActor(req, res);
      if (!actor) return;
      if (method === 'PATCH') return handleCaseUpdate(req, res, actor.user, caseKey);
      // 删除也是改状态的操作，和其它写接口一样核对 Origin
      if (rejectCrossOrigin(req, res)) return;
      return handleCaseDelete(req, res, actor.user, caseKey);
    }
  }
  if (pathname === '/api/illustrate' && method === 'POST') {
    const actor = requireActor(req, res);
    if (!actor) return;
    return handleIllustrate(req, res, actor.user);
  }

  /* ── V3.0 跨周目动态世界记忆 & NPC 实时交涉 ── */
  if (pathname === '/api/world-state') {
    const actor = requireActor(req, res);
    if (!actor) return;
    return handleWorldState(req, res, actor.user, query);
  }
  /* ── v4：「它」的模型意图；「它知道你」的问卷答案 ── */
  if (pathname === '/api/play/adversary' && method === 'POST') {
    const actor = requireActor(req, res);
    if (!actor) return;
    return handleAdversaryIntent(req, res, actor.user);
  }
  if (pathname === '/api/profile') {
    const actor = requireActor(req, res);
    if (!actor) return;
    return handleProfile(req, res, actor.user);
  }
  if (pathname === '/api/play/npc-interact' && method === 'POST') {
    const actor = requireActor(req, res);
    if (!actor) return;
    return handleNpcInteract(req, res, actor.user);
  }

  /* ── 系列：一条副本的整条续作链 ── */
  const seriesMatch = pathname.match(/^\/api\/cases\/([A-Za-z0-9-]+)\/series$/);
  if (seriesMatch && (method === 'GET' || method === 'PATCH' || method === 'POST')) {
    const actor = requireActor(req, res);
    if (!actor) return;
    if (method === 'GET') return handleSeriesGet(req, res, actor.user, seriesMatch[1], query);
    return handleSeriesRename(req, res, actor.user, seriesMatch[1]);
  }

  /* ── 对局记录（游客也记，方便看自己战绩）── */
  if (pathname === '/api/plays/summary') {
    const actor = requireActor(req, res);
    if (!actor) return;
    return handlePlaySummary(req, res, actor.user);
  }
  if (pathname === '/api/plays') {
    const actor = requireActor(req, res);
    if (!actor) return;
    if (method === 'POST') return handlePlayCreate(req, res, actor.user);
    if (method === 'GET') {
      return handlePlayList(req, res, actor.user, query.get('caseKey') || null, query.get('shareToken') || null, query.get('day') || null);
    }
    sendJson(res, 405, { ok: false, kind: 'badinput' });
    return;
  }
  if (pathname.startsWith('/api/shared/')) {
    const rest = pathname.slice('/api/shared/'.length).split('/');
    const token = safeDecode(rest[0] || '');
    if (!token) {
      sendJson(res, 404, { ok: false, kind: 'not-found' });
      return;
    }
    // /api/shared/<token>/art/<target>
    if (rest.length === 3 && rest[1] === 'art') return handleSharedArt(req, res, token, safeDecode(rest[2] || '') || '');
    if (rest.length === 1) return handleSharedView(req, res, token);
    sendJson(res, 404, { ok: false, kind: 'not-found' });
    return;
  }
  if (pathname.startsWith('/s/')) return handleShortLink(req, res, pathname);
  if (pathname.startsWith('/media/')) return serveMedia(req, res, pathname);

  try {
    await serveStatic(req, res, pathname);
  } catch (err) {
    console.error(`[dread] 静态文件异常: ${errorText(err)}`);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('500');
    }
  }
}
