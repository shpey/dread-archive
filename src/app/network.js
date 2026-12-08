/**
 * network.js —— 断网提示与续作系列
 */
import { appState } from "./state.js";
import { esc, showToast } from "./markup.js";
import { renderView } from "./render.js";

/* ─────────────────────────────────────────── 离线检测 ───────────────── */

/**
 * 断网时不要让人白等。
 *
 * 生成一次 1-3 分钟，如果中途网络断了，现在的行为是等超时才报错。
 * 这里监听 online/offline：断网时立刻提示，恢复后自动重连（重试一次）。
 */
appState.offlineBanner = null;
appState.wasOffline = false;

export function showOfflineBanner(reason = "网络已断开，正在等待恢复…") {
  if (appState.offlineBanner) {
    appState.offlineBanner.textContent = reason;
    return;
  }
  appState.offlineBanner = document.createElement("div");
  appState.offlineBanner.className = "offline-banner";
  appState.offlineBanner.setAttribute("role", "status");
  appState.offlineBanner.setAttribute("aria-live", "polite");
  appState.offlineBanner.textContent = reason;
  document.body.appendChild(appState.offlineBanner);
}

export function hideOfflineBanner() {
  appState.offlineBanner?.remove();
  appState.offlineBanner = null;
}

export function bindNetworkStatus() {
  window.addEventListener("offline", () => {
    appState.wasOffline = true;
    showOfflineBanner();
  });

  window.addEventListener("online", () => {
    hideOfflineBanner();
    // 只有真的断过才提示"恢复"，避免页面加载时的误报
    if (appState.wasOffline) {
      appState.wasOffline = false;
      showToast("网络已恢复。");
    }
  });

  // 某些浏览器不触发 online 事件（比如从休眠唤醒），定时兜底检查
  window.setInterval(() => {
    if (!navigator.onLine) {
      if (!appState.offlineBanner) showOfflineBanner();
    } else if (appState.offlineBanner) {
      hideOfflineBanner();
    }
  }, 15000);
}


/**
 * 续写系列：把当前副本的少量特征记下来，写入生成表单。
 *
 * 不是"再生成一份一模一样的"——而是把地名、实体、悬念带过去，让模型
 * 在同一个世界里写新的一份。所以这里只取特征，不复制整份记录。
 */
export function startSeries() {
  const record = appState.currentRecord;
  if (!record) return;
  const entities = (record.entities || []).map((e) => e.name).filter(Boolean).slice(0, 3);

  appState.pendingSeries = {
    // 父副本 key：服务端据此把续作挂到系列树上（会校验归属）
    parentKey: appState.currentCaseKey || null,
    title: record.title || "",
    place: record.place || "",
    entities,
    // 悬念取「隐藏真相」的开头：它通常是"为什么会这样"，续作接这个最自然
    hook: String(record.truth || "").slice(0, 60),
  };

  renderView("workbench");
  const banner = document.querySelector("#series-banner");
  if (banner) {
    banner.hidden = false;
    banner.innerHTML =
      `<span class="series-label">接续</span>` +
      `<strong>${esc(record.title)}</strong>` +
      `<span class="series-meta">${esc(record.place || "")}${entities.length ? ` · ${entities.map((n) => esc(n)).join(" / ")}` : ""}</span>` +
      `<button class="series-clear" type="button" data-action="series-clear">取消</button>`;
    // 横幅内容是刚注入的，直接绑在容器上，别指望 renderView 之后再挂
    banner.onclick = (event) => {
      if (event.target.closest('[data-action="series-clear"]')) clearSeries();
    };
  }
  showToast("已接上前一份档案，生成时会延续它的世界观。");
}

/** 清掉续作上下文，回到普通生成 */
export function clearSeries() {
  appState.pendingSeries = null;
  const banner = document.querySelector("#series-banner");
  if (banner) {
    banner.hidden = true;
    banner.innerHTML = "";
  }
}
