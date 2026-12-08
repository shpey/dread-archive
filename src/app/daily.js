/**
 * daily.js —— 每日副本与对话框键盘陷阱
 */
import { appState } from "./state.js";
import { records } from "./samples.js";
import { api } from "./account.js";
import { closeEditSheet } from "./edit-sheet.js";
import { closeWelcome } from "./welcome.js";
import { startPlay } from "./play.js";
import { esc } from "./markup.js";
import { updatePreview } from "./workbench.js";

/* ─────────────────────────────────────────── 每日副本 ───────────────── */

/** 北京时间的日期键，与后端口径一致（YYYY-MM-DD） */
export function dailyDayKey() {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/** 按日期确定地选一份副本：同一天所有人看到的是同一个 */
export function dailyRecord() {
  const key = dailyDayKey();
  let hash = 0;
  for (const ch of key) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return records[Math.abs(hash) % records.length];
}

appState.dailyStatsCache = null;
/** 上次渲染每日战况时用的日期：跨零点要自动刷新，否则停在前一天的数据上 */
appState.dailyRenderedDay = null;
appState.dailyDayTimer = null;

export function dailyBannerMarkup() {
  const record = dailyRecord();
  const stats = appState.dailyStatsCache;
  const meta = stats
    ? `全站 ${stats.players} 人挑战 · 通关率 ${stats.clearRate}%${stats.bestRate ? ` · 最好结局 ${stats.bestRate}%` : ""}`
    : "今天还没人通关，你可以是第一个";
  return `<section class="daily-banner" id="daily-banner" aria-label="今日副本">
    <div class="daily-copy">
      <p class="daily-kicker">DAILY · ${esc(dailyDayKey())}</p>
      <h3>${esc(record.title)}</h3>
      <p class="daily-meta">${esc(meta)}</p>
    </div>
    <button class="button-primary daily-button" type="button" data-action="daily-play">挑战今日副本</button>
  </section>`;
}

export async function loadDailyStats() {
  try {
    // 记下这次用的日期：跨零点后要能对比出"已经换天了"
    appState.dailyRenderedDay = dailyDayKey();
    const res = await api(`/api/plays?day=${encodeURIComponent(appState.dailyRenderedDay)}`);
    appState.dailyStatsCache = res.data?.daily || null;
  } catch {
    appState.dailyStatsCache = null;
  }
  scheduleDailyRollover();
  const banner = document.querySelector("#daily-banner");
  if (banner) {
    banner.outerHTML = dailyBannerMarkup();
    const btn = document.querySelector('[data-action="daily-play"]');
    if (btn) btn.addEventListener("click", startDailyPlay);
  }
}

/**
 * 跨零点自动换天。
 *
 * 页面可能一直开着（挂机、放后台），过了北京零点还停在前一天的战况上。
 * 每分钟对一次日期：变了就重拉今日数据并重绘横幅。
 * 用轮询而不是 setTimeout 到零点，是因为休眠/唤醒会让长定时器不可靠。
 */
export function scheduleDailyRollover() {
  if (appState.dailyDayTimer) return;
  appState.dailyDayTimer = window.setInterval(() => {
    if (document.body.dataset.currentView !== "workbench") return;
    if (!appState.dailyRenderedDay) return;
    if (dailyDayKey() === appState.dailyRenderedDay) return;
    appState.dailyRenderedDay = dailyDayKey();
    appState.dailyStatsCache = null;
    if (document.querySelector("#daily-banner")) {
      const banner = document.querySelector("#daily-banner");
      if (banner) banner.outerHTML = dailyBannerMarkup();
      const btn = document.querySelector('[data-action="daily-play"]');
      if (btn) btn.addEventListener("click", startDailyPlay);
    }
    loadDailyStats();
  }, 60000);
}

export async function startDailyPlay() {
  appState.challengeDay = dailyDayKey();
  appState.currentCaseKey = null;
  appState.sharedToken = null;
  appState.currentRecord = dailyRecord();
  updatePreview(appState.currentRecord);
  await startPlay();
}

/** 键位切换时清掉每日上下文 */
export function clearsDailyContext() {
  appState.challengeDay = null;
}

/**
 * 弹层的通用键盘行为：Esc 关闭、Tab 在弹层内循环。
 *
 * 只对 role=dialog 生效。不这么做的话，键盘用户 Tab 会跑到背后的页面上，
 * 视觉上却还停在弹层里，完全迷失。
 */
export function trapDialogKeys(event, container, onClose) {
  if (!container) return;
  if (event.key === "Escape") {
    event.preventDefault();
    onClose();
    return;
  }
  if (event.key !== "Tab") return;

  const focusables = Array.from(
    container.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
  ).filter((el) => el.offsetParent !== null || el === document.activeElement);
  if (!focusables.length) return;

  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;

  if (event.shiftKey && (active === first || !container.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !container.contains(active))) {
    event.preventDefault();
    first.focus();
  }
}

document.addEventListener("keydown", (event) => {
  const welcome = document.querySelector("#welcome-mask");
  if (welcome) {
    trapDialogKeys(event, welcome, closeWelcome);
    return;
  }
  const sheet = document.querySelector("#edit-sheet");
  if (sheet && !document.querySelector("#welcome-mask")) {
    trapDialogKeys(event, sheet, closeEditSheet);
  }
});
