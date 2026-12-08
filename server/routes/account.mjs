/**
 * routes/account.mjs —— 账号数据：导入 / 导出 / 注销 / 总览。
 */

import { findUserById, accountOverview, exportUserData, deleteUserAccount, importUserData } from '../db.mjs';
import { destroySession, clearCookie, verifyPassword } from '../auth.mjs';
import { readJsonBody, rejectCrossOrigin, sendJson } from '../lib/http.mjs';
import { removeImageFiles } from '../lib/files.mjs';

/** 导出文件可能上百 KB，默认 16KB 的 body 上限不够 */
export const IMPORT_MAX_BYTES = 4 * 1024 * 1024;

/** POST /api/account/import —— 把"可带走"补成"能带回来" */
export async function handleAccountImport(req, res, actor) {
  if (actor.isGuest) {
    sendJson(res, 403, { ok: false, kind: 'guest', message: '先登录再导入。' });
    return;
  }
  if (rejectCrossOrigin(req, res)) return;
  const body = await readJsonBody(req, res, { maxBytes: IMPORT_MAX_BYTES });
  if (body === undefined) return;
  if (body?.format && body.format !== 'dread-archive/v1') {
    sendJson(res, 400, { ok: false, kind: 'badformat', message: '不认识的文件格式。' });
    return;
  }
  const result = importUserData(actor.user.id, body);
  console.log(
    `[dread] 导入 user=${actor.user.username} cases=${result.casesImported} plays=${result.playsImported} skipped=${result.skipped}`
  );
  sendJson(res, 200, { ok: true, ...result });
}

/** GET /api/account/export —— 导出我的全部数据 */
export function handleAccountExport(req, res, actor) {
  const data = exportUserData(actor.user.id);
  if (!data) {
    sendJson(res, 404, { ok: false, kind: 'not-found' });
    return;
  }
  const filename = `dread-archive-${data.user.username}-${new Date().toISOString().slice(0, 10)}.json`;
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename.replace(/[^\w.-]/g, '_')}"`,
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data, null, 2));
}

/** DELETE /api/account —— 注销账号：要输用户名 + 当前密码，删完不可恢复 */
export async function handleAccountDelete(req, res, actor) {
  if (actor.isGuest) {
    sendJson(res, 403, { ok: false, kind: 'guest', message: '游客身份没有可注销的账号。' });
    return;
  }
  if (rejectCrossOrigin(req, res)) return;
  const body = await readJsonBody(req, res);
  if (body === undefined) return;
  if (String(body?.confirm || '') !== actor.user.username) {
    sendJson(res, 400, { ok: false, kind: 'confirm-mismatch', message: '请输入完整的用户名以确认。' });
    return;
  }
  /**
   * 有本地密码的账号必须验密码。
   *
   * 不能用 actor.user.hasPassword —— toActor() 只暴露公开字段，没有这个属性，
   * 判断会恒为 false，密码校验被静默跳过（实测：随便填个密码就能删号）。
   * 这里直接读库里的 password_hash。
   */
  const fullUser = findUserById(actor.user.id);
  if (fullUser?.password_hash) {
    if (!body?.password || !verifyPassword(String(body.password), fullUser.password_hash)) {
      sendJson(res, 400, { ok: false, kind: 'bad-password', message: '当前密码不正确。' });
      return;
    }
  }
  const removed = deleteUserAccount(actor.user.id);
  if (!removed) {
    sendJson(res, 404, { ok: false, kind: 'not-found' });
    return;
  }
  // 图片文件不在事务里，单独清；删失败不影响账号已经删掉这件事
  const removedFiles = removeImageFiles(removed.files);
  console.log(`[dread] 注销账号 user=${removed.username} files=${removedFiles}`);
  destroySession(req);
  sendJson(res, 200, { ok: true, removedFiles }, { 'Set-Cookie': clearCookie() });
}

/** GET /api/account/summary —— 这个人在这站留下了什么 */
export function handleAccountSummary(req, res, actor) {
  sendJson(res, 200, { ok: true, overview: accountOverview(actor.user.id) });
}
