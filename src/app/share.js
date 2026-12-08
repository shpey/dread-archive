/**
 * share.js —— 分享链接：创建、复制、撤销
 */
import { appState } from "./state.js";
import { api, isLoggedIn } from "./account.js";
import { persistCase } from "./art.js";
import { showToast } from "./markup.js";
import { renderView } from "./render.js";

/* ─────────────────────────────────────────── 分享 ───────────────────── */

export function isGuestAccount() {
  return Boolean(appState.account.user) && String(appState.account.user.username || "").startsWith("guest_");
}

export function showShareBar(url) {
  const bar = document.querySelector("#share-bar");
  const input = document.querySelector("#share-link");
  if (!bar || !input) return;
  input.value = url;
  bar.hidden = false;
  input.focus();
  input.select();
}

/**
 * 生成分享链接。
 *
 * 不做"静默复制"：无痕/未授权环境下 clipboard 会失败，
 * 所以把链接显示在只读输入框里，用户自己复制也成。
 */
export async function shareCurrentCase() {
  if (!isLoggedIn()) {
    showToast("分享需要登录账号。");
    renderView("account");
    return;
  }
  if (isGuestAccount()) {
    showToast("当前是游客身份，登录后才能真正分享。");
    renderView("account");
    return;
  }
  if (!appState.currentCaseKey) {
    const key = await persistCase(appState.currentRecord);
    if (!key) {
      showToast("保存副本失败，无法分享。");
      return;
    }
  }
  try {
    const days = Number(document.querySelector("#share-days")?.value ?? 30);
    const res = await api(`/api/cases/${encodeURIComponent(appState.currentCaseKey)}/share`, { method: "POST", body: { days } });
    if (!res.data?.ok) {
      showToast(res.data?.message || "分享失败。");
      return;
    }
    const url = `${location.origin}${res.data.path}`;
    // 已有链接会被沿用，未必是这次选的天数——如实告诉用户
    const exp = res.data.expiresAt ? new Date(res.data.expiresAt) : null;
    const expText = exp
      ? `${exp.getFullYear()}-${String(exp.getMonth() + 1).padStart(2, "0")}-${String(exp.getDate()).padStart(2, "0")} 到期`
      : "永久有效";
    if (res.data.reused) showToast(`这个副本已有分享链接，沿用原链接（${expText}）。`);
    showShareBar(url);
    try {
      await navigator.clipboard.writeText(url);
      showToast("分享链接已复制。");
    } catch {
      showToast("分享链接已生成，请手动复制。");
    }
  } catch {
    showToast("网络异常，分享失败。");
  }
}

export async function copyShareLink() {
  const input = document.querySelector("#share-link");
  if (!input || !input.value) return;
  input.select();
  try {
    await navigator.clipboard.writeText(input.value);
    showToast("已复制。");
  } catch {
    showToast("请手动复制（已选中）。");
  }
}

export async function revokeShare() {
  if (!appState.currentCaseKey) return;
  if (!window.confirm("取消分享后，这个链接会立刻失效。确定吗？")) return;
  try {
    const res = await api(`/api/cases/${encodeURIComponent(appState.currentCaseKey)}/share`, { method: "DELETE" });
    const bar = document.querySelector("#share-bar");
    if (bar) bar.hidden = true;
    showToast(res.data?.ok ? "已取消分享。" : "取消失败，请重试。");
  } catch {
    showToast("网络异常，取消失败。");
  }
}
