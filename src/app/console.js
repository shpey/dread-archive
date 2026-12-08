/**
 * console.js —— 构造过程控制台
 */
import { appState } from "./state.js";
import { loadCaseImages } from "./art.js";
import { setGenerating } from "./generation.js";
import { showToast } from "./markup.js";

/** 生成状态条：加载 / 成功 / 演示 / 空内容 / 超时 / 错误 */
/* ─────────────────────────────────────────────────────────────────────
   构造过程控制台
   ─────────────────────────────────────────────────────────────────────
   等 1-3 分钟只看到"正在生成"会让人以为卡死。所以把服务端能给的都摊开：
   阶段、耗时、模型思考增量、正文增量、token 用量、校验结果。

   性能上必须批处理：模型每秒吐几十个 delta，逐个改 DOM 会把主线程打满，
   所以先进队列，用 requestAnimationFrame 合并成一次写入。
   ───────────────────────────────────────────────────────────────────── */

export const consoleFeed = {
  startedAt: 0,
  timer: 0,
  queued: [],
  raf: 0,
  maxBlocks: 400,
  open: true,
  // 切到别的页面时 DOM 会被重建，但请求还在跑。
  // 把已经写过的操作留一份，回来时原样重放，用户看到的是"接上"而不是"重新开始"。
  history: [],
};

export function consoleBody() {
  return document.querySelector("#console-body");
}

export function consoleTimerEl() {
  return document.querySelector("#console-timer");
}

export function startConsoleTimer() {
  stopConsoleTimer();
  consoleFeed.startedAt = performance.now();
  consoleFeed.timer = window.setInterval(() => {
    const el = consoleTimerEl();
    if (el) el.textContent = `${((performance.now() - consoleFeed.startedAt) / 1000).toFixed(1)}s`;
  }, 100);
}

export function stopConsoleTimer() {
  if (consoleFeed.timer) {
    window.clearInterval(consoleFeed.timer);
    consoleFeed.timer = 0;
  }
}

export function openConsole() {
  const box = document.querySelector("#build-console");
  if (!box) return;
  box.hidden = false;
  box.dataset.collapsed = "false";
  const body = consoleBody();
  if (body) body.textContent = "";
  const stages = document.querySelector("#console-stages");
  if (stages) stages.innerHTML = "";
  consoleFeed.queued = [];
  consoleFeed.history = [];
  if (consoleFeed.raf) {
    cancelAnimationFrame(consoleFeed.raf);
    consoleFeed.raf = 0;
  }
  startConsoleTimer();
  const toggle = box.querySelector('[data-action="toggle-console"]');
  if (toggle) {
    toggle.textContent = "收起";
    toggle.setAttribute("aria-expanded", "true");
  }
}

/** 把一条操作排进队列，由 rAF 统一写 DOM */
export function consoleEnqueue(op) {
  if (!consoleFeed.open) return;
  consoleFeed.queued.push(op);
  consoleFeed.history.push(op);
  // 只留最近若干条：历史是给"切回来重放"用的，不是日志归档
  if (consoleFeed.history.length > 600) {
    consoleFeed.history.splice(0, consoleFeed.history.length - 600);
  }
  if (!consoleFeed.raf) consoleFeed.raf = requestAnimationFrame(flushConsole);
}

export function flushConsole() {
  consoleFeed.raf = 0;
  const queued = consoleFeed.queued;
  consoleFeed.queued = [];
  renderConsoleOps(queued);
}

/** 把一批操作写进控制台 DOM；重放历史时也走这里，保证两边长得一样 */
export function renderConsoleOps(queued) {
  const body = consoleBody();
  if (!body || !queued.length) return;

  const elapsed = () => `${((performance.now() - consoleFeed.startedAt) / 1000).toFixed(1)}s`;
  const frag = document.createDocumentFragment();

  /**
   * 跟踪"当前流块"。
   *
   * 不能用 body.lastElementChild 判断：同一批里新块还没挂到 body 上，
   * 读到的永远是旧节点，结果每个增量都新建一个块，
   * 屏幕上就会出现一排重复的「产出」标签（实测踩到）。
   */
  let currentStream = body.lastElementChild;
  if (currentStream && currentStream.dataset) {
    if (currentStream.dataset.stream !== "reasoning" && currentStream.dataset.stream !== "content") {
      currentStream = null;
    }
  } else {
    currentStream = null;
  }

  for (const op of queued) {
    if (op.kind === "log") {
      const line = document.createElement("div");
      line.className = `console-line is-${op.level || "info"}`;
      const stamp = document.createElement("span");
      stamp.className = "console-t";
      stamp.textContent = `[${elapsed()}]`;
      const text = document.createElement("span");
      text.className = "console-m";
      text.textContent = op.text;
      line.append(stamp, text);
      frag.appendChild(line);
      // 日志行打断流：下一条增量要另起一块
      currentStream = null;
      continue;
    }

    // reasoning / content：接到同类型的流块上，形成连续滚动的段落
    if (!currentStream || currentStream.dataset.stream !== op.kind) {
      const block = document.createElement("div");
      block.className = `console-stream is-${op.kind}`;
      block.dataset.stream = op.kind;
      const tag = document.createElement("span");
      tag.className = "console-stream-tag";
      tag.textContent = op.kind === "reasoning" ? "思考" : "产出";
      block.appendChild(tag);
      frag.appendChild(block);
      currentStream = block;
    }
    const span = document.createElement("span");
    span.textContent = op.delta;
    currentStream.appendChild(span);
  }

  body.appendChild(frag);
  // 长输出会把节点堆到几万，留最近若干块就够看
  while (body.childElementCount > consoleFeed.maxBlocks) body.removeChild(body.firstElementChild);
  body.scrollTop = body.scrollHeight;
}

/** 把历史重画一遍：切走再回来时，控制台要接上而不是空着 */
export function replayConsole() {
  const body = consoleBody();
  if (!body) return;
  body.textContent = "";
  if (!consoleFeed.history.length) return;
  renderConsoleOps(consoleFeed.history.slice());
}

/**
 * 回到工作台时把生成状态接回来。
 *
 * 背景：生成请求是全局的（一个 inflight），但控制台和按钮是页面局部的。
 * 用户切到别的页面时 DOM 被重建，请求还在跑——不恢复的话，
 * 他看到的是一份空白的控制台，点按钮又被 inflight 静默挡住，
 * 表现就是"点了没反应"。
 */
export function restoreGenerationUi() {
  const button = document.querySelector("#generate-button");
  if (!button) return;

  if (appState.inflight) {
    const box = document.querySelector("#build-console");
    if (box) {
      box.hidden = false;
      box.dataset.collapsed = "false";
    }
    replayConsole();
    const startedAt = consoleFeed.startedAt;
    const elapsed = startedAt ? Math.round((performance.now() - startedAt) / 1000) : 0;
    setGenerating(
      true,
      elapsed
        ? `上一次生成还在进行（已 ${elapsed} 秒），等它结束或点「取消」。`
        : "上一次生成还在进行，等它结束或点「取消」。"
    );
    // 计时器在切页面时可能已被 stop，接回来
    if (startedAt && !consoleFeed.timer) {
      consoleFeed.timer = window.setInterval(() => {
        const el = consoleTimerEl();
        if (el) el.textContent = `${((performance.now() - consoleFeed.startedAt) / 1000).toFixed(1)}s`;
      }, 100);
    }
    return;
  }

  // 不在生成中：如果离开期间已经生成完，回来时告诉用户结果在哪
  if (appState.lastFinishedTitle && !appState.lastFinishedShown) {
    appState.lastFinishedShown = true;
    showToast(`上次生成已完成：${appState.lastFinishedTitle}，已存进「我的副本」。`);
  }
  // 切回工作台时自动挂回当前副本的已落盘/在途配图
  if (appState.currentCaseKey) loadCaseImages(appState.currentCaseKey);
}

export function consoleLog(text, level = "info") {
  consoleEnqueue({ kind: "log", text, level });
}

export function consoleDelta(kind, delta) {
  consoleEnqueue({ kind, delta });
}

export function consoleStage(label, detail) {
  const stages = document.querySelector("#console-stages");
  if (!stages) return;
  stages.querySelectorAll(".stage-chip").forEach((chip) => {
    chip.dataset.state = "done";
  });
  const chip = document.createElement("span");
  chip.className = "stage-chip";
  chip.dataset.state = "active";
  chip.textContent = detail ? `${label} · ${detail}` : label;
  stages.appendChild(chip);
}
