/**
 * replay.js —— 试玩：回放
 */
import { appState } from "./state.js";
import { crumb, icon, root } from "./dom.js";
import { playKindLabel, playResourceLabels } from "./play-record.js";
import { playStatMarkup, renderPlay, revealMarkup } from "./play.js";
import { esc, showToast } from "./markup.js";
import { escP } from "./profile.js";

/* ── 回放 ── */

export function startReplay(playId) {
  const item = appState.playHistory.find((entry) => entry.id === playId);
  if (!item || !appState.playEngine) {
    showToast("这条记录加载不到了。");
    return;
  }
  appState.replayState = { item, choices: item.choices || [], step: 0 };
  renderReplay();
}

export function replayControl(action) {
  if (!appState.replayState) return;
  const total = appState.replayState.choices.length;
  if (action === "prev") appState.replayState.step = Math.max(0, appState.replayState.step - 1);
  else if (action === "next") appState.replayState.step = Math.min(total, appState.replayState.step + 1);
  else if (action === "end") appState.replayState.step = total;
  else if (action === "exit") {
    appState.replayState = null;
    renderPlay();
    return;
  }
  renderReplay();
}

export function replayView() {
  const { item, choices, step } = appState.replayState;
  // 用同一个引擎重演到第 step 步：确定性保证回放与当时完全一致
  const run = appState.playEngine.replayToStep(appState.currentRecord, choices, step, item.adversary || null);
  // v4：回放能看到「它」每一回合的真实行动（当时玩家看不到的那一面）
  const itAct = run.adversary ? run.adversary.log[run.adversary.log.length - 1] : null;
  const enc = appState.playEngine.currentEncounter(run);
  const ended = step >= choices.length || run.status === "ended";
  const recentLog = run.log.slice(-6);
  const total = choices.length;

  return `<div class="play-shell">
    <header class="play-head">
      <div>
        <p class="eyebrow"><span class="eyebrow-rule"></span>REPLAY · ${esc(playKindLabel(item.endingKind, run.record))}</p>
        <h1>${esc(item.title || appState.currentRecord.title || "副本")} · 回放</h1>
        <p class="play-sub">第 ${step} / ${total} 步 · 回放由原选择序列重演，结果与当时一致</p>
      </div>
      <button class="plain-button" type="button" data-replay="exit">${icon("arrow")}退出回放</button>
    </header>

    <section class="play-stats" aria-label="资源">
      ${playStatMarkup(playResourceLabels(run.record).sanity, run.sanity, run.sanityMax, "sanity")}
      ${playStatMarkup("时间", run.time, 0, "time")}
      ${playStatMarkup(playResourceLabels(run.record).clue, run.clue, run.clueMax, "clue")}
    </section>

    ${
      enc && !ended
        ? `<section class="play-scene">
      <p class="play-scene-kind">${enc.kind === "choice" ? "抉择" : enc.kind === "entity" ? "遭遇" : "场景"}</p>
      <h2>${esc(enc.title)}</h2>
      <p class="play-scene-text">${escP(enc.text)}</p>
      ${enc.hint ? `<p class="play-scene-hint">${escP(enc.hint)}</p>` : ""}
      ${enc.voice ? `<p class="play-voice-line replay-voice">「${esc(enc.voice.speaker)}」：${escP(enc.voice.line)}</p>` : ""}
    </section>`
        : ""
    }

    ${
      itAct && step > 0
        ? `<p class="replay-it" data-source="${esc(itAct.source)}"><b>你第 ${itAct.turn} 步之后，它</b>${escP(itAct.detail)}${itAct.why ? `<small>——${escP(itAct.why)}</small>` : ""}</p>`
        : ""
    }

    ${
      ended
        ? `<section class="play-ending" data-kind="${esc(item.endingKind)}">
      <p class="play-ending-kind">${esc(playKindLabel(item.endingKind, run.record))}</p>
      <h2>${esc(item.endingTitle || "副本结束")}</h2>
      <p class="play-ending-cond">这一局共 ${total} 步 · ${playResourceLabels(run.record).clue} ${item.clue} · 剩余时间 ${item.timeLeft}</p>
      ${revealMarkup(run)}
    </section>`
        : ""
    }

    <div class="replay-controls">
      <button class="plain-button" type="button" data-replay="prev" ${step === 0 ? "disabled" : ""}>上一步</button>
      <button class="button-primary" type="button" data-replay="next" ${ended ? "disabled" : ""}>下一步</button>
      <button class="plain-button" type="button" data-replay="end" ${ended ? "disabled" : ""}>跳到结算</button>
      <span class="replay-progress">${step} / ${total}</span>
    </div>

    <section class="play-log" aria-label="过程">
      ${recentLog
        .map((line) => `<p class="play-log-line" data-kind="${esc(line.kind)}"><span>$</span>${escP(line.text)}</p>`)
        .join("")}
    </section>
  </div>`;
}

export function renderReplay() {
  root.innerHTML = replayView();
  root.dataset.currentView = "replay";
  document.body.dataset.currentView = "replay";
  crumb.textContent = `回放 · ${appState.replayState.item.title || ""}`;
  document.querySelectorAll("[data-nav]").forEach((button) => button.classList.remove("is-active"));
  bindReplay();
}

export function bindReplay() {
  root.onclick = (event) => {
    const control = event.target.closest("[data-replay]");
    if (control) {
      replayControl(control.dataset.replay);
      return;
    }
    const replayButton = event.target.closest("[data-replay-id]");
    if (replayButton) startReplay(replayButton.dataset.replayId);
  };
}
