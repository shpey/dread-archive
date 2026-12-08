/**
 * service.js —— 服务探测、额度展示、生成参数收集与错误文案
 */
import { appState } from "./state.js";
import { icon } from "./dom.js";
import { difficultyNameFor } from "./samples.js";

export async function probeService() {
  try {
    const response = await fetch("/api/health", { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    appState.serviceState = {
      ready: Boolean(data.configured),
      model: data.model || "",
      dailyUsed: Number(data.dailyUsed) || 0,
      dailyCap: Number(data.dailyCap) || 0,
      imageQueueLength: Number(data.imageQueueLength) || 0,
    };
  } catch {
    appState.serviceState = { ready: false, model: "", dailyUsed: 0, dailyCap: 0 };
  }
  reflectServiceState();
  return appState.serviceState.ready;
}

/** 侧栏额度：接服务端真实计数，别再显示写死的 03 / 03 */
export function reflectQuota() {
  const left = document.querySelector("#quota-left");
  const total = document.querySelector("#quota-total");
  const note = document.querySelector("#quota-note");
  if (!left || !total || !note) return;

  const cap = appState.serviceState.dailyCap;
  const used = appState.serviceState.dailyUsed;
  if (!cap) {
    left.textContent = "—";
    total.textContent = "/ —";
    note.textContent = "服务端未上报额度";
    return;
  }
  left.textContent = String(Math.max(0, cap - used)).padStart(2, "0");
  total.textContent = `/ ${cap}`;
  note.textContent = used > 0 ? `今日已用 ${used} 次 · 服务端按天重置` : "今日还没用 · 服务端按天重置";
}

/** 把服务状态写进侧栏与表单脚注，避免"看起来能生成其实不能" */
export function resolveServicePhase() {
  if (appState.inflight) return "generating";
  if (appState.serviceState.ready === null) return "checking";
  if (appState.serviceState.ready === false) return "demo";
  if (appState.serviceState.imageQueueLength > 0) return "busy";
  return "connected";
}

export function reflectServiceState() {
  const phase = resolveServicePhase();
  const badgeText = {
    checking: "检测服务中",
    generating: "正在构建世界",
    busy: "AI 服务排队中",
    connected: "AI 服务已连接",
    demo: "演示模式",
  }[phase];
  const badge = document.querySelector(".model-live");
  if (badge) {
    badge.innerHTML = `<i></i> ${badgeText}`;
    badge.classList.toggle("is-live", phase === "connected" || phase === "generating" || phase === "busy");
  }
  reflectQuota();

  const footnote = document.querySelector(".form-footnote");
  if (footnote) {
    footnote.innerHTML =
      phase === "demo"
        ? `${icon("lock")}演示模式 · 当前使用预设样例`
        : phase === "checking"
          ? `${icon("pulse")}正在连接 AI 服务…`
          : phase === "generating"
            ? `${icon("pulse")}正在构建副本世界（6 阶段流水线）`
            : `${icon("pulse")}AI 服务已连接 · 生成约 1-3 分钟`;
  }

  // 严格互斥：仅在明确处于 demo 模式时写入并展示演示提示，避免与「已连接」文案矛盾
  const banner = document.querySelector("#demo-banner");
  if (banner) {
    if (phase === "demo") {
      banner.hidden = false;
      banner.innerHTML = `${icon("lock")}演示模式：当前使用预设样例，不会调用模型。`;
    } else {
      banner.hidden = true;
      banner.innerHTML = "";
    }
  }

  const footerMode = document.querySelector("#footer-mode");
  if (footerMode) {
    footerMode.textContent =
      phase === "checking"
        ? "正在检测生成服务"
        : phase === "demo"
          ? "演示模式 · 预设样例"
          : `AI 服务已连接 · ${appState.serviceState.model || "服务端代理"}`;
  }
}

/** 提交给服务端的参数：只发白名单字段 */
export function collectGenerationInput() {
  const value = (selector) => document.querySelector(selector)?.value?.trim() || "";
  return {
    genre: appState.currentSettings.genre,
    dimension: value("#dimension-select"),
    difficulty: appState.currentSettings.level,
    difficultyLabel: difficultyNameFor(appState.currentSettings.genre, appState.currentSettings.level),
    place: value("#place-select"),
    fear: value("#source-select"),
    task: value("#goal-select"),
    type: appState.currentSettings.type.join(" · ") || "恐怖探索",
    size: appState.currentSettings.size,
    style: appState.currentSettings.style,
    prompt: value("#description-input"),
    title: value("#title-input"),
    mechanism: value("#mechanism-input"),
    cost: value("#cost-input"),
    // 续作上下文：服务端只取少量特征写进提示词
    ...(appState.pendingSeries ? { series: appState.pendingSeries } : {}),
  };
}

export const ERROR_TEXT = {
  unconfigured: "服务端还没配置模型通道，当前是演示模式。",
  quota: "今天的生成额度用完了，明天再来。",
  ratelimit: "请求太频繁，休息一会儿再试。",
  auth: "模型通道鉴权失败，需要管理员检查服务端配置。",
  timeout: "生成超时了。这个模型比较慢，重试一次通常能成。",
  truncated: "模型把输出预算用完还没写完，需要服务端放宽 token 上限。",
  network: "连不上生成服务，检查网络后重试。",
  empty: "模型返回了空内容，重试一次。",
  upstream: "模型服务返回了错误，重试一次；持续失败请检查服务端配置。",
  server: "服务端内部错误，重试一次。",
  badinput: "提交的参数有问题。",
};

/** 把后端失败翻译成人话，尽量带上具体字段 */
export function explainFailure(data) {
  if (data.kind === "mirrored-rules") {
    return "生成的规则里有一对互相取反的条目（那样无解），自动重试仍未避开。换个维度再试。";
  }
  if (data.kind === "malformed") {
    return `模型这次没按结构写：${data.message || data.field || "结构"}。重试一次通常就好。`;
  }
  return ERROR_TEXT[data.kind] || `生成失败（${data.kind}）`;
}
