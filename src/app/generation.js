/**
 * generation.js —— 生成请求（流式 / 非流式）
 */
import { appState } from "./state.js";
import { icon } from "./dom.js";
import { GENERATE_TIMEOUT_MS } from "./service-config.js";
import { cancelIllustration } from "./account.js";
import { showOfflineBanner } from "./network.js";
import { showContentWarnings } from "./play-record.js";
import { illustrateCurrent, persistCase, setArtProgress } from "./art.js";
import { ERROR_TEXT, collectGenerationInput, explainFailure, probeService, reflectServiceState } from "./service.js";
import { consoleDelta, consoleFeed, consoleLog, consoleStage, consoleTimerEl, openConsole, stopConsoleTimer } from "./console.js";
import { runDemoGeneration } from "./demo.js";
import { pushHistory } from "./storage.js";
import { showToast } from "./markup.js";
import { updatePreview } from "./workbench.js";

/**
 * 流式生成。用 fetch 读 SSE，而不是 EventSource：
 * EventSource 只能 GET，而生成要带表单参数。
 *
 * 失败或服务端不支持流式时，退回原来的非流式接口，功能不降级。
 */
export async function requestGenerationStream() {
  if (appState.inflight) {
    // 静默 return 会表现成"按钮点了没反应"。这里必须说一句，并把控制台露出来
    showToast("上一次生成还没结束，等它完成或点「取消」。");
    revealConsole();
    return;
  }
  const input = collectGenerationInput();
  // 开始新一轮生成时取消上一份副本还没画完的配图，避免旧锁挡住新副本配图
  cancelIllustration();
  const controller = new AbortController();
  appState.inflight = controller;
  const timer = window.setTimeout(() => controller.abort("timeout"), GENERATE_TIMEOUT_MS);

  openConsole();
  setGenerating(true);
  revealConsole();

  let donePayload = null;
  let errorPayload = null;

  try {
    const response = await fetch("/api/generate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(input),
      signal: controller.signal,
    });

    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("text/event-stream")) {
      // 服务端没给流（旧版本/被中间层改写）：退回普通接口
      const data = contentType.includes("application/json") ? await response.json().catch(() => null) : null;
      stopConsoleTimer();
      if (data && !data.ok) {
        setGenerateStatus(data.kind === "timeout" ? "timeout" : "error", explainFailure(data));
        return;
      }
      await requestGeneration();
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const handleEvent = (event, payload) => {
      if (!payload) return;
      if (event === "stage") consoleStage(payload.label || payload.name, payload.detail);
      else if (event === "log") consoleLog(payload.text, payload.level);
      else if (event === "reasoning") consoleDelta("reasoning", payload.delta);
      else if (event === "content") consoleDelta("content", payload.delta);
      else if (event === "usage") {
        const parts = [];
        if (payload.prompt_tokens) parts.push(`输入 ${payload.prompt_tokens}`);
        if (payload.completion_tokens) parts.push(`输出 ${payload.completion_tokens}`);
        if (payload.reasoning_tokens) parts.push(`其中思考 ${payload.reasoning_tokens}`);
        if (parts.length) consoleLog(`token 用量：${parts.join(" / ")}`);
      } else if (event === "done") donePayload = payload;
      else if (event === "error") errorPayload = payload;
    };

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf("\n\n")) >= 0) {
        const raw = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        let event = "message";
        const dataLines = [];
        for (const line of raw.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        }
        if (!dataLines.length) continue;
        let payload = null;
        try {
          payload = JSON.parse(dataLines.join("\n"));
        } catch {
          payload = null;
        }
        handleEvent(event, payload);
      }
    }

    if (donePayload?.record) {
      const record = donePayload.record;
      // 用户可能已经切到别的页面：等它回来再告诉他结果在哪
      appState.lastFinishedTitle = record.title || "新副本";
      appState.lastFinishedShown = false;
      appState.currentRecord = record;
      appState.currentCaseKey = null;
      updatePreview(record);
      pushHistory(record);
      setGenerateStatus(
        "success",
        donePayload.attempts > 1 ? `生成完成（第 ${donePayload.attempts} 次尝试通过），已存入历史。` : donePayload.salvaged?.length ? `生成完成（自动修正 ${donePayload.salvaged.length} 处结构问题），已存入历史。` : "生成完成，已存入历史。"
      );
      // 生成完成后自动收起原始 JSON 控制台，保持左栏清爽（随时可点「展开」回看）
      const consoleBox = document.querySelector("#build-console");
      if (consoleBox) {
        consoleBox.dataset.collapsed = "true";
        consoleFeed.open = false;
        const toggleBtn = consoleBox.querySelector('[data-action="toggle-console"]');
        if (toggleBtn) {
          toggleBtn.textContent = "展开";
          toggleBtn.setAttribute("aria-expanded", "false");
        }
      }
      revealPreview();
      showContentWarnings(donePayload.warnings);
      showToast("副本生成完成。");

      // 游客也保存并配图：服务端会给这个浏览器一个隐藏身份，隔离照旧
      persistCase(record)
        .then((key) => {
          if (key) return illustrateCurrent();
          setArtProgress("副本保存未完成，配图未自动开始（可点「重新生成配图」）");
          return null;
        })
        .catch(() => {
          setArtProgress("副本保存未完成，配图未自动开始（可点「重新生成配图」）");
        });
      // 人还在这页：已经看见了，别再在切回来时重复提示一次
      appState.lastFinishedShown = Boolean(document.querySelector("#generate-button"));
      return;
    }

    const failure = errorPayload || { kind: "server", message: "生成失败" };
    const kind = failure.kind === "malformed" || failure.kind === "mirrored-rules" ? "malformed" : failure.kind;
    setGenerateStatus(kind === "timeout" ? "timeout" : "error", explainFailure(failure));
    revealPreview();
  } catch (error) {
    if (error?.name === "AbortError" && error?.message === "timeout") {
      setGenerateStatus("timeout", ERROR_TEXT.timeout);
      consoleLog("超时中止", "error");
    } else if (error?.name === "AbortError") {
      setGenerateStatus("idle", "已取消本次生成。");
      consoleLog("已取消", "warn");
    } else {
      // 断网和"服务端出错"看起来都是网络错误，但用户该做的不一样
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setGenerateStatus("error", "网络已断开，检查一下连接再重试。");
        showOfflineBanner("生成中断：网络已断开");
      } else {
        setGenerateStatus("error", ERROR_TEXT.network);
      }
      consoleLog(`网络异常：${String(error?.message || error)}`, "error");
    }
    revealPreview();
  } finally {
    window.clearTimeout(timer);
    stopConsoleTimer();
    const elapsed = consoleTimerEl();
    if (elapsed && consoleFeed.startedAt) {
      elapsed.textContent = `${((performance.now() - consoleFeed.startedAt) / 1000).toFixed(1)}s`;
    }
    appState.inflight = null;
    setGenerating(false);
  }
}

export function setGenerateStatus(state, message = "") {
  const bar = document.querySelector("#generate-status");
  if (!bar) return;
  bar.dataset.state = state;
  bar.hidden = state === "idle";
  const text = bar.querySelector(".status-text");
  if (text) text.textContent = message;
  const retry = bar.querySelector('[data-action="retry-generate"]');
  if (retry) retry.hidden = !["error", "timeout", "empty", "malformed"].includes(state);
}

export function setGenerating(on, message = "") {
  const button = document.querySelector("#generate-button");
  const cover = document.querySelector("#case-cover");
  if (button) {
    button.disabled = on;
    button.innerHTML = on ? `${icon("refresh")}正在生成…` : `${icon("seed")}开始生成`;
  }
  if (cover) cover.classList.toggle("loading-cover", on);
  if (on) setGenerateStatus("loading", message || "正在生成，通常 1-3 分钟；可以点「取消」中止。");
  else if (document.querySelector("#generate-status")?.dataset.state === "loading") setGenerateStatus("idle");
  const cancel = document.querySelector('[data-action="cancel-generate"]');
  if (cancel) cancel.hidden = !on;
}

/** 真正调用生成服务 */
export async function requestGeneration() {
  if (appState.inflight) {
    // 静默 return 会表现成"按钮点了没反应"。这里必须说一句，并把控制台露出来
    showToast("上一次生成还没结束，等它完成或点「取消」。");
    revealConsole();
    return;
  }
  const input = collectGenerationInput();
  // 开始新一轮生成时取消上一份副本还没画完的配图，避免旧锁挡住新副本配图
  cancelIllustration();
  const controller = new AbortController();
  appState.inflight = controller;
  const timer = window.setTimeout(() => controller.abort("timeout"), GENERATE_TIMEOUT_MS);
  setGenerating(true);
  // 窄屏上预览面板在表单下面约两屏：不滚过去，用户等一分钟什么都看不到
  revealPreview();

  try {
    const response = await fetch("/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal: controller.signal,
    });

    // nginx 返回 502/504 时是 HTML，不是 JSON。先看 content-type，
    // 别把「服务正在重启」误报成「服务端返回了无法解析的内容」。
    const contentType = response.headers.get("content-type") || "";
    const data = contentType.includes("application/json") ? await response.json().catch(() => null) : null;

    if (!data) {
      const gateway = [502, 503, 504].includes(response.status);
      setGenerateStatus(
        "error",
        gateway
          ? `生成服务正在重启或上游中断（HTTP ${response.status}），本次没有扣额度，请稍后重试。`
          : `服务端返回了无法解析的内容（HTTP ${response.status}）。`
      );
      revealPreview();
      return;
    }

    if (!data.ok) {
      if (data.kind === "unconfigured") {
        appState.serviceState = { ready: false, model: "" };
        reflectServiceState();
        runDemoGeneration(input, "服务端还没接入模型，已用预设样例拼了一份演示副本（未调用模型）。");
        return;
      }
      const state = data.kind === "timeout" ? "timeout" : data.kind === "malformed" || data.kind === "mirrored-rules" ? "malformed" : "error";
      setGenerateStatus(state, explainFailure(data));
      revealPreview();
      return;
    }

    appState.currentRecord = data.record;
    // 换副本就作废旧 caseKey，避免把新内容画到旧副本的图位上
    appState.currentCaseKey = null;
    updatePreview(data.record);
    pushHistory(data.record);
    setGenerateStatus(
      "success",
      data.attempts > 1 ? `生成完成（第 ${data.attempts} 次尝试通过），已存入历史。` : data.salvaged?.length ? `生成完成（自动修正 ${data.salvaged.length} 处结构问题），已存入历史。` : "生成完成，已存入历史。"
    );
    revealPreview();
    showContentWarnings(data.warnings);
    showToast("副本生成完成。");
    // 刷新一次服务端状态：额度会减一，侧栏数字要跟着动
    probeService().catch(() => {});

    // 先存再补配图。不 await，让文字先可读。
    // 游客同样走这条：服务端用游客身份落库，配额单独算。
    persistCase(data.record)
      .then((key) => {
        if (key) return illustrateCurrent();
        setArtProgress("副本保存未完成，配图未自动开始（可点「重新生成配图」）");
        return null;
      })
      .catch(() => {
        setArtProgress("副本保存未完成，配图未自动开始（可点「重新生成配图」）");
      });
  } catch (error) {
    if (error?.name === "AbortError" && error?.message === "timeout") setGenerateStatus("timeout", ERROR_TEXT.timeout);
    else if (error?.name === "AbortError") setGenerateStatus("idle", "已取消本次生成。");
    else if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setGenerateStatus("error", "网络已断开，检查一下连接再重试。");
      showOfflineBanner("生成中断：网络已断开");
    } else setGenerateStatus("error", ERROR_TEXT.network);
    revealPreview();
  } finally {
    window.clearTimeout(timer);
    appState.inflight = null;
    setGenerating(false);
  }
}

/**
 * 把构造控制台滚进视口（仅窄屏）。
 *
 * 控制台现在挂在表单下面：手机上点完「开始生成」，它就在按钮下方，
 * 滚过去比滚到预览面板更符合"看过程"的意图。
 */
export function revealConsole() {
  if (window.innerWidth >= 900) return;
  const box = document.querySelector("#build-console");
  if (!box || box.hidden) return;
  box.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

/**
 * 把预览面板滚进视口。
 *
 * 只在窄屏做：桌面端预览就在表单右边，跟着滚反而会打断正在看表单的人。
 * 一定要做是因为状态条（正在生成 / 失败原因）长在预览面板里 ——
 * 手机上它在表单下方约两屏，不滚过去用户等一分钟看不见任何反馈。
 */
export function revealPreview() {
  if (window.innerWidth >= 900) return;
  const panel = document.querySelector("#case-preview");
  if (!panel) return;
  panel.scrollIntoView({ behavior: "smooth", block: "start" });
}
