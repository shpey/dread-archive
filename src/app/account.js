/**
 * account.js —— 账号状态、API 封装与云端副本同步
 */
import { appState } from "./state.js";
import { setCoverIllustrating } from "./art.js";
import { artMarkup, showToast } from "./markup.js";
import { renderView } from "./render.js";

/* ─────────────────────────────────────────────────────────────────────
   账号与云端副本
   ─────────────────────────────────────────────────────────────────────
   - 未登录：生成和浏览照常可用，收藏与历史存在本浏览器（localStorage）。
   - 已登录：副本身份落到服务端，按账号隔离；配图也在服务端生成，
     每张图都要过归属校验，别人的图拿不到。
   - 会话用 HttpOnly cookie，前端不接触任何 token，也不碰密码存储。
   ───────────────────────────────────────────────────────────────────── */

appState.account = { user: null, linuxdo: false, images: false };
appState.cloudCases = [];
/** 续作上下文：非空表示这次生成要接上前一份档案 */
appState.pendingSeries = null;
/** 账号总览缓存：注销前要用它告诉用户会失去什么 */
appState.accountOverviewData = null;

/** 配图是否正在推进（串行，同一时间只跑一轮） */
appState.illustrateBusy = false;
/** 单张重画的并发闸：target -> true */
export const redoBusy = new Set();
/**
 * 配图轮次令牌。
 *
 * 为什么需要：配图是逐张串行的，一轮可能跑好几分钟。
 * 这期间用户可能注册、切视图、或者又点了一次生成 —— 页面一重渲染，
 * 旧那一轮的 DOM 引用就失效了，但它还在跑，还占着 illustrateBusy，
 * 新一轮直接被挡回去，结果一张图都没有（实测踩到）。
 * 每次取消就把令牌 +1，旧循环在下一个 await 后自行退出。
 */
appState.illustrateToken = 0;

export function cancelIllustration() {
  appState.illustrateToken += 1;
  appState.illustrateBusy = false;
  setCoverIllustrating(false);
}
/** 配图是否正在推进（串行，同一时间只跑一轮） */

export function isLoggedIn() {
  return Boolean(appState.account.user);
}

/** 统一的接口调用：自动带 cookie，统一解析 JSON 与错误 */
export async function api(path, { method = "GET", body = null } = {}) {
  const init = { method, headers: { Accept: "application/json" }, credentials: "same-origin" };
  if (body !== null) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const response = await fetch(path, init);
  const contentType = response.headers.get("content-type") || "";
  const data = contentType.includes("application/json") ? await response.json().catch(() => null) : null;
  return { status: response.status, ok: response.ok, data };
}

export async function loadAccount() {
  try {
    const [me, cfg] = await Promise.all([api("/api/auth/me"), api("/api/auth/config")]);
    appState.account.user = me.data?.user || null;
    appState.account.linuxdo = Boolean(cfg.data?.linuxdo);
    appState.account.images = Boolean(cfg.data?.images);
  } catch {
    appState.account = { user: null, linuxdo: false, images: false };
  }
  reflectAccount();
  // 首屏渲染时还没拿到 /api/auth/config，配图区会先按"未启用"画。
  // 配置回来后重绘那一块，否则要等下一次生成才纠正过来。
  if (!appState.inflight && !appState.illustrateBusy) refreshArtBlock();
  return appState.account;
}

/** 只重绘配图区，不动表单和其它内容 */
export function refreshArtBlock() {
  const host = document.querySelector("#case-art");
  if (!host || !appState.currentRecord) return;
  host.innerHTML = artMarkup(appState.currentRecord);
}

/** 侧栏与导航的账号态 */
export function reflectAccount() {
  const name = document.querySelector("#profile-name");
  const note = document.querySelector("#profile-note");
  const avatar = document.querySelector("#profile-avatar");
  const navLabel = document.querySelector("#nav-account-label");
  const user = appState.account.user;

  if (name) name.textContent = user ? user.displayName || user.username : "未登录";
  if (note) note.textContent = user ? "云端档案 · 按账号隔离" : "本地档案模式";
  if (avatar) {
    const text = user ? String(user.displayName || user.username).slice(0, 1) : "?";
    avatar.textContent = text.toUpperCase();
    avatar.classList.toggle("is-user", Boolean(user));
  }
  if (navLabel) navLabel.textContent = user ? "我的账号" : "登录 / 注册";

  // 右上角那颗：原来写死"管理者"还跳到系统设置，跟账号无关（用户反馈懵）
  const topLabel = document.querySelector("#top-account-label");
  const topAvatar = document.querySelector("#top-avatar");
  if (topLabel) topLabel.textContent = user ? user.displayName || user.username : "登录 / 注册";
  if (topAvatar) {
    const text = user ? String(user.displayName || user.username).slice(0, 1).toUpperCase() : "";
    if (text) {
      topAvatar.textContent = text;
      topAvatar.dataset.letter = "true";
    } else {
      // 未登录时恢复成默认的人形图标
      topAvatar.textContent = "";
      delete topAvatar.dataset.letter;
      if (!topAvatar.querySelector("svg")) {
        topAvatar.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.2"/><path d="M5.5 20c.7-3.7 2.9-5.6 6.5-5.6s5.8 1.9 6.5 5.6"/></svg>';
      }
    }
  }
}

/** 登录/注册成功后统一收尾 */
export async function afterAuthSuccess(message) {
  await loadAccount();
  // 登录前存在本地的副本不动：它们是"这台设备上的"，不上传也不删除
  if (isLoggedIn()) await syncCloudCases();
  showToast(message);
  renderView("workbench");
  reflectAccount();
}

export async function syncCloudCases() {
  // 游客也有服务端档案（挂在它的隐藏身份下），所以不再按登录与否清空
  try {
    const res = await api("/api/cases");
    appState.cloudCases = res.data?.cases || [];
  } catch {
    appState.cloudCases = [];
  }
  return appState.cloudCases;
}
