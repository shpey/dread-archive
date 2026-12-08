/**
 * boot.js —— 启动流程
 */
import { appState } from "./state.js";
import { isLoggedIn, loadAccount, reflectAccount, syncCloudCases } from "./account.js";
import { maybeRenderShareView } from "./share-view.js";
import { bindNetworkStatus } from "./network.js";
import { bindKeyboardState } from "./viewport.js";
import { openWelcome } from "./welcome.js";
import { probeService, reflectServiceState } from "./service.js";
import { showToast } from "./markup.js";
import { renderView } from "./render.js";

renderView("workbench");

/**
 * 启动顺序：先看是不是分享链接。
 * 是的话整页切成只读视图，不再进工作台、也不再探测生成服务。
 */
maybeRenderShareView()
  .then((isShare) => {
    if (isShare) return null;

    /**
     * 不是分享页才走正常启动。
     *
     * 顺序是刻意的：先把界面出来（静态样例可看），再把真实服务状态覆盖上去。
     * 反过来的话，服务端没启动时页面要多等一次失败请求才出内容。
     */
    probeService().catch(() => {
      appState.serviceState = { ready: false, model: "", dailyUsed: 0, dailyCap: 0 };
      reflectServiceState();
    });

    // 非分享页：首次访问的人先知道这站还能干什么，看过的不会再弹
    openWelcome();
    bindNetworkStatus();
    bindKeyboardState();

    /**
     * 再拉一次账号态。账号接口失败不该让页面按"未登录"锁死功能，
     * 失败只是回落成游客态，界面照常可用。
     */
    return loadAccount()
      .then(() => (isLoggedIn() ? syncCloudCases() : null))
      .catch(() => {
        appState.account = { user: null, linuxdo: false, images: false };
        reflectAccount();
      });
  })
  .catch(() => {});

/* 从 linux.do 回调回来时带 ?login=ok|failed|denied，给一句结果提示 */
(() => {
  const params = new URLSearchParams(window.location.search);
  const result = params.get("login");
  if (!result) return;
  const reason = params.get("reason") || "";
  const reasonText = {
    redirect_uri_mismatch: "回调地址和 linux.do 应用里登记的不一致，请核对是否为 https://horror.yuncai.site/auth/linuxdo/callback",
    access_denied: "你在 linux.do 那边拒绝了授权。",
    invalid_scope: "linux.do 应用没有开启 openid/profile/email 权限。",
    invalid_client: "Client ID 或 Secret 不对，请重新确认。",
  };
  const messages = {
    ok: "linux.do 登录成功。",
    failed: "linux.do 登录失败，请重试。",
    denied: reasonText[reason] || "已取消 linux.do 授权。",
    "state-invalid": "登录会话已过期，请重新发起。",
    "oauth-disabled": "linux.do 登录尚未配置。",
  };
  showToast(messages[result] || "登录流程已结束。");
  // 把参数从地址栏去掉，避免刷新时重复提示
  window.history.replaceState({}, "", window.location.pathname);
})();
