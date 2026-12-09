/**
 * play.js —— 试玩：中途存档、世界记忆、试玩视图与交互
 */
import { appState } from "./state.js";
import { crumb, icon, root } from "./dom.js";
import { difficultyDisplayLabel } from "./samples.js";
import { api, cancelIllustration } from "./account.js";
import { startDailyPlay } from "./daily.js";
import { bestLineText, endingCollectionMarkup, loadPlayArt, loadPlayRecord, playHistoryMarkup, playKindLabel, playRecordText, playResourceLabels, playTargetText, savePlayRun } from "./play-record.js";
import { startReplay } from "./replay.js";
import { coverImageOf, esc, showToast } from "./markup.js";
import { renderView } from "./render.js";
import { currentProfile, escP, loadPersonal, profileSlots, pullAccountProfile, quizSettled, showQuiz } from "./profile.js";

/* ── 中途存档：刷新/关页面后能接着玩 ── */

export const PLAY_SAVE_PREFIX = "qilu-play-";
export const PLAY_SAVE_TTL_MS = 7 * 24 * 3600 * 1000;

export function playSaveKey(record) {
  return PLAY_SAVE_PREFIX + (appState.currentCaseKey || record?.id || "local");
}

export function savePlaySnapshot(run) {
  try {
    if (!run || run.status !== "playing") {
      localStorage.removeItem(playSaveKey(run?.record));
      return;
    }
    localStorage.setItem(
      playSaveKey(run.record),
      JSON.stringify({ choices: run.choicesMade, adversary: appState.playEngine?.adversaryRecordOf?.(run) || null, savedAt: Date.now() })
    );
  } catch {
    /* 隐私模式下 localStorage 会抛错，玩不受影响 */
  }
}

export function loadPlaySnapshot(record) {
  try {
    const raw = localStorage.getItem(playSaveKey(record));
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!Array.isArray(data.choices) || data.choices.length === 0) return null;
    if (Date.now() - (Number(data.savedAt) || 0) > PLAY_SAVE_TTL_MS) {
      localStorage.removeItem(playSaveKey(record));
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

/** V3.0 跨周目世界记忆缓存与当前交涉中的 NPC */
appState.playWorldMemory = null;
appState.activeNpcChat = null;

export function worldScopeKey(record) {
  return appState.currentCaseKey || record?.id || record?.title || "default";
}

export async function fetchWorldMemory(record) {
  try {
    const res = await api(`/api/world-state?scope=${encodeURIComponent(worldScopeKey(record))}`);
    return res?.ok && res.data?.ok ? res.data.state || null : null;
  } catch {
    return null;
  }
}

export async function persistWorldMemory(run) {
  if (!run || !appState.playEngine?.extractWorldMemorySnapshot || run.__worldSaved) return;
  run.__worldSaved = true;
  const nextMem = appState.playEngine.extractWorldMemorySnapshot(run, appState.playWorldMemory);
  appState.playWorldMemory = nextMem;
  try {
    await api("/api/world-state", {
      method: "PUT",
      body: { scope: worldScopeKey(run.record), state: nextMem },
    });
  } catch {
    /* 离线或未登录时保留内存态 */
  }
}

/** 懒加载引擎：不进首屏包，点「试玩」才拉 */
export async function startPlay() {
  if (!appState.playRun || (appState.playRun.sourceRecord || appState.playRun.record) !== appState.currentRecord) {
    try {
      if (!appState.playEngine) appState.playEngine = await import("/play-engine.mjs");
      await loadPersonal();
    } catch {
      showToast("试玩模块加载失败，请刷新重试。");
      return;
    }
    // v4「它知道你」：第一次进副本前问一次（可跳过）。登录用户先试着从账号取回
    if (!quizSettled()) await pullAccountProfile();
    if (!quizSettled()) await showQuiz({ reason: "first" });
    appState.activeNpcChat = null;
    appState.playWorldMemory = await fetchWorldMemory(appState.currentRecord);
    // 有中途存档就接着上次的进度（同一份副本、同一个浏览器）
    const snapshot = loadPlaySnapshot(appState.currentRecord);
    if (snapshot) {
      appState.playRun = appState.playEngine.replayToStep(appState.currentRecord, snapshot.choices, snapshot.choices.length, snapshot.adversary || null);
      if (appState.playRun.status === "ended") appState.playRun = newRun(appState.currentRecord);
      else showToast(`接着上次的进度：第 ${appState.playRun.turn + 1} 回合。`);
    } else {
      appState.playRun = newRun(appState.currentRecord);
    }
    appState.playStats = null;
    appState.playHistory = [];
    loadPlayRecord();
  }
  loadPlayArt(appState.currentCaseKey);
  cancelIllustration();
  renderPlay();
}

/** 开一局 v4：带「它」，带你填过的槽位（只有名字） */
export function newRun(record) {
  return appState.playEngine.createRun(record, {
    worldMemory: appState.playWorldMemory,
    adversary: { slots: profileSlots() },
  });
}

export function playStatMarkup(label, value, max, tone) {
  const pct = max > 0 ? Math.max(0, Math.min(100, Math.round((value / max) * 100))) : 0;
  return `<div class="play-stat" data-tone="${tone}">
    <span class="play-stat-label">${label}</span>
    <span class="play-stat-bar"><i style="width:${pct}%"></i></span>
    <strong>${value}${max ? `<small>/${max}</small>` : ""}</strong>
  </div>`;
}

/**
 * 试玩时的键盘快捷键：1/2/3 对应三个选项。
 *
 * 挂一个全局监听、按当前视图判断，比每次重渲染都绑/解绑省事；
 * 输入框里打字时不受影响（下面会排除）。
 */
/**
 * 手机上给"按 1 – 5 可以直接选"是假提示：用户没有物理键盘，照着找也找不到。
 * 用触摸点 + 指针类型判断，触屏设备改成"点下面的选项继续"。
 */
export function playHintText(count) {
  const touch =
    typeof navigator !== "undefined" &&
    (navigator.maxTouchPoints > 0 || (window.matchMedia?.("(pointer: coarse)")?.matches ?? false));
  return touch ? "点下面的选项继续" : `按 1 – ${count} 可以直接选`;
}

export function handlePlayHotkey(event) {
  if (document.body.dataset.currentView !== "play") return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const tag = (event.target?.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || event.target?.isContentEditable) return;

  // 有道具时会多出第 4 个选项
  const index = ["1", "2", "3", "4", "5", "6"].indexOf(event.key);
  if (index < 0) return;
  const buttons = document.querySelectorAll("[data-play-choice]");
  if (!buttons[index]) return;
  event.preventDefault();
  buttons[index].click();
}

document.addEventListener("keydown", handlePlayHotkey);

/** 把这一局的战绩整理成一句可以贴到群里的文案 */
export function playShareText() {
  const run = appState.playRun;
  if (!run) return "";
  const resources = playResourceLabels(run.record);
  const title = run.record?.title || "副本档案";
  const kind = { best: "最好结局", normal: "勉强离开", bad: "空手而归", lost: `${resources.sanity}耗尽` }[run.endingKind] || "结算";
  const ending = run.ending?.title || kind;
  const link = appState.sharedToken ? `${location.origin}/s/${appState.sharedToken}` : `${location.origin}/`;
  return `我在《${title}》里拿到了「${ending}」（${kind}）—— ${run.turn} 步、${resources.clue} ${run.clue}/${run.clueMax}、${resources.sanity} ${run.sanity}。\n来试试：${link}`;
}

export async function sharePlayResult() {
  const text = playShareText();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showToast("战绩已复制，去贴给朋友吧。");
  } catch {
    showToast("复制失败，可以手动选中文字。");
  }
}

export function playView() {
  const run = appState.playRun;
  const enc = appState.playEngine.currentEncounter(run);
  const options = appState.playEngine.choicesFor(run);
  const recent = run.log.slice(-6);

  const endingBlock =
    run.status === "ended"
      ? `<section class="play-ending" data-kind="${esc(run.endingKind || "normal")}">
      <p class="play-ending-kind">${run.endingKind === "lost" ? `失败 · ${esc(playKindLabel(run.endingKind, run.record))}` : run.endingKind === "best" ? `成功 · ${esc(playKindLabel(run.endingKind, run.record))}` : esc(playKindLabel(run.endingKind, run.record))}</p>
      <h2>${esc(run.ending?.title || "副本结束")}</h2>
      ${run.ending?.condition ? `<p class="play-ending-cond">达成条件：${esc(run.ending.condition)}</p>` : ""}
      ${run.ending?.text ? `<p class="play-ending-text">${escP(run.ending.text)}</p>` : ""}
      ${revealMarkup(run)}
      ${run.sideEffect ? `<p class="play-side-effect" data-level="${esc(run.sideEffect.level)}"><span>${icon("seed")}代价</span>${esc(run.sideEffect.text)}</p>` : ""}
      ${run.record.truth ? `<div class="play-truth"><strong>${run.record.genre && run.record.genre !== "horror" ? "事件真相" : "隐藏真相"}</strong><p>${esc(run.record.truth)}</p></div>` : ""}
      <p class="play-record" id="play-record">${esc(playRecordText())}</p>
      ${bestLineText() ? `<p class="play-best">${esc(bestLineText())}</p>` : ""}
      <div id="play-collection">${endingCollectionMarkup()}</div>
      <div id="play-history">${playHistoryMarkup()}</div>
      <div class="play-ending-actions">
        <button class="button-primary" type="button" data-play="restart">再来一次</button>
        <button class="plain-button" type="button" data-play="share-result">${icon("link")}分享战绩</button>
        <button class="plain-button" type="button" data-play="back">回到副本</button>
        ${run.adversary ? profileLinkMarkup() : ""}
      </div>
      <div class="play-next">
        <span class="play-next-label">接下来</span>
        <button class="small-link" type="button" data-play="next-daily">${icon("pulse")}试试今日副本</button>
        <button class="small-link" type="button" data-play="next-playbook">${icon("book")}看战绩册</button>
        <button class="small-link" type="button" data-play="next-generate">${icon("seed")}生成一份新的</button>
      </div>
    </section>`
      : "";

  return `<div class="play-shell">
    <header class="play-head">
      <div>
        <p class="eyebrow"><span class="eyebrow-rule"></span>PLAYTEST · ${esc(difficultyDisplayLabel(run.record))}${appState.challengeDay ? ` · DAILY ${esc(appState.challengeDay)}` : ""}</p>
        <h1>${esc(run.record.title || "副本")}</h1>
        <p class="play-sub">第 ${run.turn + 1} 回合 · 三条资源互相拉扯，选错真的会输</p>
      </div>
      <button class="plain-button" type="button" data-play="back">${icon("arrow")}回到副本</button>
    </header>

    ${(() => {
      const heroUrl = appState.playArtMap.scene || run.record.sceneUrl || coverImageOf(run.record);
      const castItems = (run.record.entities || [])
        .map((entity, idx) => ({ name: entity.name, url: appState.playArtMap["entity-" + idx] }))
        .filter((item) => item.url);
      return `<section class="play-visual" aria-label="副本画面">
        <div class="play-hero"><img src="${esc(heroUrl)}" alt="${esc(run.record.place || "副本")}场景" /><span class="play-hero-place">${esc(run.record.place || "")} · ${esc(run.record.dimension || "")}</span></div>
        ${castItems.length ? `<div class="play-cast">${castItems.map((c) => `<figure class="play-cast-card"><img src="${esc(c.url)}" alt="${esc(c.name)}" /><figcaption>${esc(c.name)}</figcaption></figure>`).join("")}</div>` : ""}
      </section>`;
    })()}

    <section class="play-stats" aria-label="资源">
      ${playStatMarkup(playResourceLabels(run.record).sanity, run.sanity, run.sanityMax, "sanity")}
      ${playStatMarkup("时间", run.time, 0, "time")}
      ${playStatMarkup(playResourceLabels(run.record).clue, run.clue, run.clueMax, "clue")}
    </section>

    ${playWorldHudMarkup(run)}

    ${adversaryHudMarkup(run)}

    ${
      run.status === "playing"
        ? `<p class="play-target">${playTargetText() ? esc(playTargetText()) : "第一次玩这份副本 —— 打完会记进战绩册。"}</p>`
        : ""
    }

    ${
      (run.record?.endings || []).length > 1
        ? `<section class="play-endings" aria-label="结局条件">
      <p class="play-endings-label">结局走向 · 对照着做</p>
      <ul>
        ${(run.record.endings || [])
          .map(
            (item, i) => `<li><span class="play-ending-no">${i + 1}</span><strong>${esc(item.title)}</strong><small>${esc(item.condition || "没有特定条件")}</small></li>`
          )
          .join("")}
      </ul>
    </section>`
        : ""
    }

    ${
      (run.record?.rules || []).length
        ? `<p class="play-rule-line">下一条${playResourceLabels(run.record).rule}${
            appState.playEngine.nextRuleFor(run).knowable
              ? ""
              : `（${playResourceLabels(run.record).clue}还不够，照做会被反噬）`
          }：<strong>${escP(appState.playEngine.nextRuleFor(run).rule || "")}</strong>
            <span class="play-rule-count">${appState.playEngine.nextRuleFor(run).done}/${appState.playEngine.nextRuleFor(run).total}</span>
          </p>`
        : ""
    }

    ${
      run.items?.length
        ? `<section class="play-inventory" aria-label="随身物品">
      <p class="play-inventory-label">${icon("seed")}随身物品 <span>${run.items.length} 件</span></p>
      <div class="play-inventory-row">${run.items
        .map((item) => `<span class="play-item" title="第 ${item.turn} 回合捡到">${esc(item.name)}</span>`)
        .join("")}</div>
    </section>`
        : ""
    }

    ${
      enc
        ? `<section class="play-scene">
      <p class="play-scene-kind">${enc.kind === "choice" ? "抉择" : enc.kind === "entity" ? "遭遇" : "场景"}</p>
      <h2>${esc(enc.title)}</h2>
      <p class="play-scene-text">${escP(enc.text)}</p>
      ${enc.hint ? `<p class="play-scene-hint">${escP(enc.hint)}</p>` : ""}
      ${enc.echo ? `<p class="play-echo">${escP(enc.echo)}</p>` : ""}
    </section>
    ${voiceMarkup(run, enc)}
    <section class="play-choices" aria-label="行动" ${appState.playBusy ? 'data-busy="true" aria-busy="true"' : ""}>
      ${appState.playBusy ? `<p class="play-thinking" role="status">它在想……</p>` : ""}
      <p class="play-hint">${playHintText(options.length)}</p>
      ${options
        .map(
          (option) => `<button class="play-choice" type="button" data-play-choice="${esc(option.id)}" ${option.id === "expose" ? 'data-tone="expose"' : ""} ${appState.playBusy ? "disabled" : ""}>
          <span class="play-choice-label">${esc(option.label)}</span>
          <span class="play-choice-desc">${esc(option.desc)}</span>
          ${option.note ? `<span class="play-choice-note">${esc(option.note)}</span>` : ""}
        </button>`
        )
        .join("")}
    </section>`
        : ""
    }
    ${endingBlock}

    <section class="play-log" aria-label="过程">
      ${recent
        .map((line) => `<p class="play-log-line" data-kind="${esc(line.kind)}"><span>$</span>${escP(line.text)}</p>`)
        .join("")}
    </section>
  </div>`;
}

export function renderPlay() {
  root.innerHTML = playView();
  root.dataset.currentView = "play";
  document.body.dataset.currentView = "play";
  crumb.textContent = `试玩 · ${appState.playRun.record.title || ""}`;
  document.querySelectorAll("[data-nav]").forEach((button) => button.classList.remove("is-active"));
  bindPlay();
  // 结算了就记一局，并持久化 V3.0 跨周目世界记忆
  if (appState.playRun.status === "ended") {
    savePlayRun(appState.playRun);
    persistWorldMemory(appState.playRun);
  }
}

export function playWorldHudMarkup(run) {
  const w = run?.world;
  if (!w) return "";
  const standingPct = Math.max(0, Math.min(100, Math.round(((w.faction?.standing ?? 0) + 100) / 2)));
  return `<section class="world-hud" id="world-hud" aria-label="V3 动态世界推演">
    <div class="world-hud-top">
      <div class="world-clock">
        <span class="world-badge">第 ${w.runCount || 1} 周目</span>
        <strong>${esc(w.clock?.phaseLabel || "初始阶段")} · ${esc(w.clock?.phaseTitle || "踏入现场")}</strong>
        <small>世界张力 ${w.clock?.tension ?? 15}%</small>
      </div>
      <div class="world-faction">
        <span>${esc(w.faction?.name || "场域秩序")}：<b>${esc(w.faction?.label || "中立")}</b>（${w.faction?.standing >= 0 ? `+${w.faction.standing}` : w.faction?.standing || 0}）</span>
        <span class="world-faction-bar"><i style="width:${standingPct}%"></i></span>
        ${(w.runCount || 1) > 1 || w.npcs?.some((n) => n.memories?.length) ? `<button class="small-link" type="button" data-world-action="reset">重置周目记忆</button>` : ""}
      </div>
    </div>
    <div class="world-npc-grid">${(w.npcs || [])
      .map(
        (npc) => `<article class="world-npc-card" data-attitude="${esc(npc.attitude)}">
          <div class="world-npc-head">
            <strong>${esc(npc.name)}</strong>
            <span class="world-att-pill">${esc(npc.attitude)} · ${npc.affinity >= 0 ? `+${npc.affinity}` : npc.affinity}</span>
          </div>
          <p class="world-npc-memo">${npc.memories?.length ? `记忆：${esc(npc.memories[npc.memories.length - 1])}` : "尚未与你建立过往记忆"}</p>
          ${run.status === "playing" ? `<button class="plain-button world-talk-btn" type="button" data-npc-talk="${esc(npc.name)}">${appState.activeNpcChat === npc.name ? "收起交涉" : "与 TA 交涉"}</button>` : ""}
        </article>`
      )
      .join("")}</div>
    ${
      appState.activeNpcChat && run.status === "playing"
        ? `<div class="world-npc-chat" id="world-npc-chat">
          <div class="world-chat-head"><strong>正在与「${esc(appState.activeNpcChat)}」交涉</strong><small>对方会依据当前态度、好感与跨周目记忆回应</small></div>
          <div class="world-chat-quick">
            <button class="choice-chip" type="button" data-npc-quick="表明善意，询问这里需要遵守的规矩">表明善意</button>
            <button class="choice-chip" type="button" data-npc-quick="试探对方破绽，追问异常的真正源头">试探破绽</button>
            <button class="choice-chip" type="button" data-npc-quick="提出合作与交易，交换关键线索">提出交易</button>
          </div>
          <div class="world-chat-row">
            <input class="control" id="npc-chat-input" maxlength="180" placeholder="输入你想对 TA 说的话或试探行动…" />
            <button class="primary-button" type="button" data-world-action="send-npc">发送交涉</button>
          </div>
          <p class="v2-loading" id="npc-chat-status" hidden></p>
        </div>`
        : ""
    }
  </section>`;
}

export function bindPlay() {
  // 用委托实现，重渲染后依然有效
  root.onclick = (event) => {
    const npcTalk = event.target.closest("[data-npc-talk]");
    if (npcTalk) {
      const target = npcTalk.dataset.npcTalk;
      appState.activeNpcChat = appState.activeNpcChat === target ? null : target;
      renderPlay();
      return;
    }
    const npcQuick = event.target.closest("[data-npc-quick]");
    if (npcQuick) {
      const input = document.querySelector("#npc-chat-input");
      if (input) input.value = npcQuick.dataset.npcQuick || "";
      return;
    }
    const worldAct = event.target.closest("[data-world-action]");
    if (worldAct) {
      const act = worldAct.dataset.worldAction;
      if (act === "reset") {
        api(`/api/world-state?scope=${encodeURIComponent(worldScopeKey(appState.playRun.record))}`, { method: "DELETE" }).catch(() => {});
        appState.playWorldMemory = null;
        appState.activeNpcChat = null;
        appState.playRun = newRun(appState.playRun.sourceRecord || appState.playRun.record);
        savePlaySnapshot(appState.playRun);
        renderPlay();
        showToast("已重置该副本的跨周目世界记忆，回到第 1 周目。");
        return;
      }
      if (act === "send-npc" && appState.activeNpcChat && appState.playRun?.status === "playing") {
        const input = document.querySelector("#npc-chat-input");
        const status = document.querySelector("#npc-chat-status");
        const msg = input?.value?.trim() || "";
        if (!msg) {
          showToast("先输入你想说的话，或点上方快捷交涉。");
          return;
        }
        const npcState = appState.playRun.world?.npcs?.find((n) => n.name === appState.activeNpcChat);
        worldAct.disabled = true;
        if (status) {
          status.hidden = false;
          status.textContent = `正在等待「${appState.activeNpcChat}」回应…`;
        }
        api("/api/play/npc-interact", {
          method: "POST",
          body: {
            record: appState.playRun.record,
            npcState,
            worldClock: appState.playRun.world?.clock,
            faction: appState.playRun.world?.faction,
            message: msg,
          },
        })
          .then((res) => {
            const d = res?.data;
            if (!res?.ok || !d?.ok) {
              if (status) status.textContent = d?.message || "交涉未能完成，请重试。";
              return;
            }
            appState.playRun = appState.playEngine.applyNpcInteraction(appState.playRun, appState.activeNpcChat, d);
            renderPlay();
            showToast(d.clueHint ? `交涉成功 · 获得暗示：${d.clueHint}` : `「${appState.activeNpcChat}」已回应并记住了这次交涉。`);
          })
          .catch(() => {
            if (status) status.textContent = "网络异常，交涉未完成。";
          })
          .finally(() => {
            worldAct.disabled = false;
          });
        return;
      }
    }
    const actionButton = event.target.closest("[data-play-choice]");
    if (actionButton) {
      takeTurn(actionButton.dataset.playChoice);
      return;
    }
    if (event.target.closest("[data-play-overlay]")) {
      closeOverlay();
      return;
    }
    // 结局屏上的「回放」：记录里存了完整选择序列，直接重演
    const replayButton = event.target.closest("[data-replay-id]");
    if (replayButton) {
      startReplay(replayButton.dataset.replayId);
      return;
    }
    const control = event.target.closest("[data-play]");
    if (!control) return;
    if (control.dataset.play === "restart") {
      appState.activeNpcChat = null;
      appState.playRun = newRun(appState.playRun.sourceRecord || appState.playRun.record);
      savePlaySnapshot(appState.playRun); // 重开等于把旧存档覆盖成新局
      renderPlay();
    } else if (control.dataset.play === "profile") {
      // 改答案 / 清除只在开局或结算时给：槽位在开局时就定了，中途换会和这一局对不上
      showQuiz({ reason: "edit" }).then(() => {
        appState.playRun = newRun(appState.playRun.sourceRecord || appState.playRun.record);
        savePlaySnapshot(appState.playRun);
        renderPlay();
      });
    } else if (control.dataset.play === "share-result") {
      sharePlayResult();
    } else if (control.dataset.play === "next-daily") {
      // 直接从结算屏跳去今日副本：换掉 currentRecord，startPlay 会重开一局
      startDailyPlay();
    } else if (control.dataset.play === "next-playbook") {
      root.onclick = null;
      appState.playRun = null;
      appState.challengeDay = null;
      renderView("playbook");
    } else if (control.dataset.play === "next-generate") {
      root.onclick = null;
      appState.playRun = null;
      appState.challengeDay = null;
      renderView("workbench");
    } else if (control.dataset.play === "back") {
      root.onclick = null;
      appState.playRun = null;
      // 离开试玩就退出"每日副本"上下文，别把下一局算到今天的挑战里
      appState.challengeDay = null;
      renderView("workbench");
    }
  };
}

/* ── v4「它」：回合推进、声音、背叛演出、结局揭示 ─────────────────────── */

/** 「它」这一回合的意图：配了模型就问服务端，否则（或失败/超时）交给引擎里的启发式 */
async function fetchAdversaryIntent(run, actionId) {
  if (!run.adversary || !appState.serviceState?.ready) return { intent: null, mode: "rule" };
  const view = appState.playEngine.adversaryViewFor(run, actionId);
  if (!view) return { intent: null, mode: "rule" };
  try {
    const res = await Promise.race([
      api("/api/play/adversary", { method: "POST", body: { view } }),
      new Promise((resolve) => setTimeout(() => resolve(null), 10000)),
    ]);
    const d = res?.data;
    if (res?.ok && d?.ok && d.mode === "ai" && d.intent) return { intent: d.intent, mode: "ai" };
    return { intent: null, mode: "rule", reason: d?.reason || "timeout" };
  } catch {
    return { intent: null, mode: "rule", reason: "network" };
  }
}

export async function takeTurn(actionId) {
  const run = appState.playRun;
  if (!run || run.status !== "playing" || appState.playBusy) return;
  const willUseModel = Boolean(run.adversary && appState.serviceState?.ready);
  if (willUseModel) {
    appState.playBusy = true;
    renderPlay();
  }
  const { intent, mode, reason } = await fetchAdversaryIntent(run, actionId);
  appState.playBusy = false;
  // 等待期间玩家离开了试玩（或换了一局）：丢弃这次结果
  if (appState.playRun !== run) return;
  appState.adversaryMode = mode;
  appState.adversaryReason = reason || "";
  const before = run.log.length;
  appState.playRun = appState.playEngine.applyChoice(run, actionId, { intent });
  savePlaySnapshot(appState.playRun);
  renderPlay();
  const fresh = appState.playRun.log.slice(before);
  const betray = fresh.find((l) => l.kind === "betray");
  const expose = fresh.find((l) => l.kind === "expose");
  if (betray) showOverlay("betray", betray);
  else if (expose) showOverlay("expose", expose);
}

const DISTANCE_TEXT = ["就在你身后", "很近", "附近", "远处"];

function profileLinkMarkup() {
  return `<button class="small-link adv-profile-link" type="button" data-play="profile">${currentProfile() ? "它知道你 · 改答案或清除" : "它知道你 · 回答开局问卷"}</button>`;
}

export function adversaryHudMarkup(run) {
  const adv = run?.adversary;
  if (!adv || run.status !== "playing") return "";
  const need = appState.playEngine.TRUTHS_FOR_BEST || 2;
  const mode = appState.adversaryMode === "ai" ? "模型推演" : appState.serviceState?.ready ? "本地规则（模型暂不可用）" : "本地规则";
  return `<section class="adv-hud" data-distance="${adv.distance}" aria-label="它">
    <div class="adv-hud-mark" aria-hidden="true">它</div>
    <div class="adv-hud-body">
      <p class="adv-hud-line">${adv.exposed ? `伪装已撕掉——它不再是「${esc(adv.exposedAs || "")}」。` : "它在这里，装成了某个人。你不知道是谁。"}</p>
      <p class="adv-hud-dist">距离：<b>${DISTANCE_TEXT[adv.distance] || "远处"}</b> · <span class="adv-hud-truths" title="最好结局要从它嘴里拿到 ${need} 条真相">真相 <b>${Math.min(adv.truths || 0, need)}/${need}</b></span> · <span class="adv-hud-mode">${esc(mode)}</span></p>
      ${adv.distance === 0 ? `<p class="adv-hud-warn">它就在你身后。回头看一眼（${esc(appState.playEngine.actionLabel(run.record, "observe"))}）。</p>` : ""}
    </div>
    ${run.turn === 0 ? profileLinkMarkup() : ""}
  </section>`;
}

function voiceMarkup(run, enc) {
  const v = enc?.voice;
  if (!v || run.status !== "playing") return "";
  const label = appState.playEngine.actionLabel(run.record, v.advice);
  return `<section class="play-voice" aria-label="有人对你说话">
    <p class="play-voice-who">「${esc(v.speaker)}」对你说</p>
    <blockquote class="play-voice-line">${escP(v.line)}</blockquote>
    <p class="play-voice-hint">它的建议：<b>${esc(label)}</b>。照做、不理，或者识破它。<span>这里的人不认识你，也不会背错${esc(playResourceLabels(run.record).rule)}。它的真话总是让你冒险——拿到 ${appState.playEngine.TRUTHS_FOR_BEST || 2} 条才能走到最好的结局。</span></p>
  </section>`;
}

const RESPONSE_TEXT = { followed: "你照做了", ignored: "你没理", exposed: "你识破了", wronged: "你冤枉了 TA", unanswered: "还没回答" };

export function revealMarkup(run) {
  const r = run.reveal;
  if (!r) return "";
  const rows = r.voices
    .map((v, i) => {
      const truth = v.from === "npc" ? `真的是${esc(v.speaker)}` : v.betray ? "是它 · 背叛" : v.truthful ? "是它 · 真话" : "是它 · 假话";
      return `<li class="reveal-row" data-from="${esc(v.from)}" data-truthful="${v.truthful ? "1" : "0"}" style="--i:${i}">
        <span class="reveal-turn">第 ${v.turn + 1} 回合</span>
        <span class="reveal-who">「${esc(v.speaker)}」说：</span>
        <q>${escP(v.line)}</q>
        <span class="reveal-truth">${truth}</span>
        <span class="reveal-you">${esc(RESPONSE_TEXT[v.response] || v.response)}${v.outcome ? ` · ${esc(v.outcome)}` : ""}</span>
      </li>`;
    })
    .join("");
  const acts = r.actions
    .map((a) => `<li><span class="reveal-turn">你第 ${a.turn} 步之后</span>${escP(a.detail)}${a.why ? `<small>——${escP(a.why)}</small>` : ""}<em data-source="${esc(a.source)}">${a.source === "ai" ? "模型" : "规则"}</em></li>`)
    .join("");
  const headline = r.betrayed
    ? `它一直是「${esc(r.disguise)}」。你信了它 ${r.trust} 次。`
    : r.exposed
      ? `你认出了它：它不是「${esc(r.disguise)}」。`
      : `你没认出来。它一直是「${esc(r.disguise)}」。`;
  return `<section class="play-reveal" aria-label="它骗了你什么" data-betrayed="${r.betrayed ? "1" : "0"}">
    <p class="play-reveal-kicker">揭示 · 它骗了你什么</p>
    <h3>${headline}</h3>
    <p class="play-reveal-goal">它想要的：${esc(r.goal)} · 说了 ${r.lies} 句假话，你上当 ${r.fooled} 次 · 从它嘴里拿到真相 ${Math.min(r.truths || 0, appState.playEngine.TRUTHS_FOR_BEST || 2)}/${appState.playEngine.TRUTHS_FOR_BEST || 2}${r.aiTurns ? ` · ${r.aiTurns} 个回合由模型推演` : ""}</p>
    ${rows ? `<ol class="reveal-list">${rows}</ol>` : `<p class="reveal-empty">它这一局没有开口。它只是看着你。</p>`}
    <details class="reveal-acts"><summary>它每一回合真正做了什么</summary><ol>${acts}</ol></details>
  </section>`;
}

function prefersReducedMotion() {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
}

let overlayTimer = 0;
export function showOverlay(kind, entry) {
  closeOverlay();
  const run = appState.playRun;
  const speaker = entry.speaker || run?.reveal?.disguise || run?.adversary?.exposedAs || "";
  const el = document.createElement("div");
  el.className = "adv-overlay";
  el.dataset.kind = kind;
  el.dataset.playOverlay = "1";
  el.setAttribute("role", "alertdialog");
  el.setAttribute("aria-label", kind === "betray" ? "背叛" : "识破");
  el.innerHTML =
    kind === "betray"
      ? `<div class="adv-overlay-inner">
          <p class="adv-overlay-name"><s>${esc(speaker)}</s><span>它</span></p>
          <p class="adv-overlay-line">${entry.line ? escP(entry.line) : ""}</p>
          <p class="adv-overlay-verdict">你信错了人。</p>
          <button class="plain-button" type="button" data-play-overlay="close">继续</button>
        </div>`
      : `<div class="adv-overlay-inner">
          <p class="adv-overlay-name"><s>${esc(speaker)}</s><span>它</span></p>
          <p class="adv-overlay-verdict">你认出了它。</p>
          <button class="plain-button" type="button" data-play-overlay="close">继续</button>
        </div>`;
  document.body.appendChild(el);
  el.addEventListener("click", closeOverlay);
  el.querySelector("button")?.focus({ preventScroll: true });
  overlayTimer = window.setTimeout(closeOverlay, prefersReducedMotion() ? 2500 : 4200);
}

export function closeOverlay() {
  window.clearTimeout(overlayTimer);
  document.querySelectorAll(".adv-overlay").forEach((el) => el.remove());
}
