/**
 * play-record.js —— 试玩：引擎加载、战绩、结局收集、对局记录
 */
import { appState } from "./state.js";
import { root } from "./dom.js";
import { api, isLoggedIn } from "./account.js";
import { renderPlay } from "./play.js";
import { esc } from "./markup.js";

/* ─────────────────────────────────────────── 试玩（有状态解谜）──────── */

appState.playEngine = null;
appState.playRun = null;
/** 当前副本的战绩（同一份副本、同一个人） */
appState.playStats = null;
/** 当前副本的最近对局，用于回放 */
appState.playHistory = [];
/** 当前试玩副本已落盘的配图映射（target -> url） */
appState.playArtMap = {};

export async function loadPlayArt(caseKey) {
  appState.playArtMap = {};
  if (!caseKey) return;
  try {
    const res = await api(`/api/cases/${encodeURIComponent(caseKey)}/images`);
    if (appState.currentCaseKey !== caseKey) return;
    const map = {};
    for (const item of res.data?.images || []) {
      if (item.status === "ready") map[item.target] = `/media/${caseKey}/${item.target}`;
    }
    appState.playArtMap = map;
    if (root.dataset.currentView === "play") renderPlay();
  } catch {
    /* 拿不到配图不影响纯文字试玩 */
  }
}
/** 回放状态：{ playsItem, choices, step } */
appState.replayState = null;
/** 分享页打开时的 token：让陌生人玩的那局也能记到这份副本上 */
appState.sharedToken = null;
/** 分享页拿到的全局热度 */
appState.sharePopularity = null;
/** 本人在本副本解锁过的结局标题 */
appState.unlockedTitles = [];
/** 每日副本上下文：非空表示当前这局算在"这一天"的挑战里 */
appState.challengeDay = null;
/** 当前口径下的个人最佳一局 */
appState.playBest = null;

export const PLAY_KIND_LABEL = { best: "最好结局", normal: "勉强离开", bad: "空手而归", lost: "理智归零" };

export function playResourceLabels(record) {
  if (record?.genre === "urban_martial") return { sanity: "战意", clue: "情报", rule: "战术" };
  if (record?.genre === "cultivation") return { sanity: "心神", clue: "悟机", rule: "法则" };
  return { sanity: "理智", clue: "线索", rule: "规矩" };
}

export function playKindLabel(kind, record) {
  if (kind === "lost") return `${playResourceLabels(record).sanity}耗尽`;
  return PLAY_KIND_LABEL[kind] || kind || "结算";
}

/**
 * 结局收集。
 *
 * 只显示"见到过没有"，没见到的用问号遮住标题但保留达成条件——
 * 给个"下次怎么能拿到"的线索，比全遮住更想再来一局。
 */
export function endingCollectionMarkup() {
  const endings = Array.isArray(appState.currentRecord?.endings) ? appState.currentRecord.endings : [];
  if (!endings.length) return "";
  const seen = new Set(appState.unlockedTitles);
  const got = endings.filter((item) => seen.has(item.title)).length;
  const rows = endings
    .map((item) => {
      const unlocked = seen.has(item.title);
      return `<li class="ending-cell" data-unlocked="${unlocked ? "yes" : "no"}">
        <span class="ending-cell-title">${unlocked ? esc(item.title || "未命名结局") : "待试玩解锁"}</span>
        <span class="ending-cell-cond">${esc(item.condition || "达成条件未记录")}</span>
      </li>`;
    })
    .join("");
  return `<div class="play-collection">
    <p class="play-collection-title">结局收集 <strong>${got}</strong> / ${endings.length}</p>
    <ul class="ending-grid">${rows}</ul>
  </div>`;
}

/**
 * 内容自检警告：只提示，不阻断。
 *
 * 文本相似度天然有误差，误杀一份好副本比放过一份散的更伤。
 * 显示在预览面板顶部，让人自己判断要不要重生成。
 */
export function showContentWarnings(warnings) {
  const box = document.querySelector("#content-warnings");
  if (!box) return;
  const list = Array.isArray(warnings) ? warnings.filter((w) => w?.message) : [];
  if (!list.length) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  box.hidden = false;
  box.innerHTML =
    `<span class="warn-label">自检提示</span>` +
    list.map((w) => `<p>${esc(w.message)}</p>`).join("");
}

/**
 * 系列时间线：显示这条副本所在的整条链。
 *
 * 只在有 parentKey 或确实查到多条时才显示——孤副本不该出现一个空的系列块。
 */
export async function loadSeriesChain() {
  const box = document.querySelector("#series-chain");
  if (!box) return;
  if (!appState.currentCaseKey || !isLoggedIn()) {
    box.hidden = true;
    return;
  }
  try {
    const res = await api(`/api/cases/${encodeURIComponent(appState.currentCaseKey)}/series`);
    const chain = res.data?.series || [];
    if (chain.length < 2) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    const index = chain.findIndex((item) => item.caseKey === appState.currentCaseKey);
    box.hidden = false;
    box.innerHTML =
      `<div class="series-chain-head"><span>系列 · 共 ${chain.length} 部</span><small>当前第 ${index + 1} 部</small></div>` +
      `<ol class="series-chain-list">` +
      chain
        .map((item, i) => {
          const current = item.caseKey === appState.currentCaseKey;
          return `<li class="${current ? "is-current" : ""}"><span class="series-order">${String(i + 1).padStart(2, "0")}</span><span class="series-title">${esc(item.title)}</span><small>${esc(item.place || "")}</small></li>`;
        })
        .join("") +
      `</ol>`;
  } catch {
    box.hidden = true;
  }
}
/** 个人最佳那一行 */
export function bestLineText() {
  if (!appState.playBest) return "";
  const resources = playResourceLabels(appState.currentRecord);
  const kind = playKindLabel(appState.playBest.endingKind, appState.currentRecord);
  const title = appState.playBest.endingTitle || kind;
  return `个人最佳：${title}（${kind}）· ${resources.clue} ${appState.playBest.clue} · ${appState.playBest.turns} 步`;
}

/**
 * 试玩时的目标文案。
 *
 * 不能直接套"个人最佳"——`bestPlayForCase` 只是按战绩排序选出的一条记录，
 * 当账号只有一次失败时，那条就是"最佳"，可写着"个人最佳"只会让人以为这是个好成绩。
 * 失败的那局如实说，把"越过它"当成目标。
 */
export function playTargetText() {
  if (!appState.playBest) return "";
  const resources = playResourceLabels(appState.currentRecord);
  if (appState.playBest.endingKind === "lost") {
    const title = appState.playBest.endingTitle || `${resources.sanity}耗尽`;
    return `你上一次只走到「${title}」（${resources.clue} ${appState.playBest.clue} · ${appState.playBest.turns} 步），这次试着越过它。`;
  }
  return bestLineText();
}

/**
 * 副本预览里的常驻结局图鉴。
 *
 * 结算屏的收集面板只能看一次；想让人"回去补齐"，得能在副本上随时看到进度。
 */
export async function loadCaseCollection() {
  const box = document.querySelector("#case-collection");
  if (!box) return;
  if (!appState.currentCaseKey) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  try {
    const res = await api(`/api/plays?caseKey=${encodeURIComponent(appState.currentCaseKey)}`);
    appState.unlockedTitles = res.data?.unlocked || [];
    appState.playBest = res.data?.best || null;
    const endings = Array.isArray(appState.currentRecord?.endings) ? appState.currentRecord.endings : [];
    if (!endings.length) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.innerHTML =
      `<div class="preview-collection-head"><span>结局图鉴</span><small>${appState.unlockedTitles.length} / ${endings.length}${appState.unlockedTitles.length ? "" : " · 点试玩解锁"}</small></div>` +
      endingCollectionMarkup() +
      (bestLineText() ? `<p class="preview-best">${esc(bestLineText())}</p>` : "");
  } catch {
    box.hidden = true;
  }
}

export function playRecordText() {
  const resources = playResourceLabels(appState.currentRecord);
  if (!appState.playStats || !appState.playStats.total) {
    // 每日副本没有"本副本战绩"，直接给全站口径
    if (appState.challengeDay && appState.dailyStatsCache) {
      return `今日全站 ${appState.dailyStatsCache.players} 人挑战 · 通关率 ${appState.dailyStatsCache.clearRate}% · 平均${resources.clue} ${appState.dailyStatsCache.avgClue}`;
    }
    return "这会是这份副本的第一局记录。";
  }
  const { total, clearRate, avgClue, byKind } = appState.playStats;
  const totalEndings = Array.isArray(appState.currentRecord?.endings) ? appState.currentRecord.endings.length : 0;
  const collected = totalEndings ? ` · 结局 ${Math.min(appState.unlockedTitles.length, totalEndings)}/${totalEndings}` : "";
  // 每日副本用"全站 N 人"口径，普通副本用"全站 N 次"
  const hot = appState.challengeDay
    ? appState.dailyStatsCache
      ? ` · 今日全站 ${appState.dailyStatsCache.players} 人 / 通关率 ${appState.dailyStatsCache.clearRate}%`
      : ""
    : appState.sharePopularity?.plays
      ? ` · 全站 ${appState.sharePopularity.plays} 次 / 通关率 ${appState.sharePopularity.clearRate}%`
      : "";
  if (!appState.playStats) return `本副本已记录 ${appState.playHistory.length} 局${hot}`;
  return `本副本已记录 ${total} 局 · 通关率 ${clearRate}% · 平均${resources.clue} ${avgClue}（最好 ${byKind.best} 次 / 失败 ${byKind.lost} 次）${collected}${hot}`;
}

export function playHistoryMarkup() {
  if (!appState.playHistory.length) return "";
  const resources = playResourceLabels(appState.currentRecord);
  const rows = appState.playHistory.slice(0, 5).map((item) => {
    const when = String(item.createdAt || "").replace("T", " ").slice(5, 16);
    return `<li class="play-history-item">
      <span class="play-history-kind" data-kind="${esc(item.endingKind)}">${esc(playKindLabel(item.endingKind, appState.currentRecord))}</span>
      <span class="play-history-meta">${esc(when)} · ${item.turns} 步 · ${resources.clue} ${item.clue}</span>
      <button class="small-link" type="button" data-replay-id="${esc(item.id)}">回放</button>
    </li>`;
  });
  return `<div class="play-history"><p class="play-history-title">最近对局</p><ul>${rows.join("")}</ul></div>`;
}

export function paintPlayRecord() {
  const el = document.querySelector("#play-record");
  if (el) el.textContent = playRecordText();
}

/** 战绩和最近对局一起刷新（同一个接口） */
export async function loadPlayRecord() {
  // 每日副本：按天拿"我的记录 + 全站战况"
  if (appState.challengeDay) {
    try {
      const res = await api(`/api/plays?day=${encodeURIComponent(appState.challengeDay)}`);
      appState.playStats = null;
      appState.playHistory = res.data?.plays || [];
      appState.unlockedTitles = [];
      appState.dailyStatsCache = res.data?.daily || null;
    } catch {
      appState.playHistory = [];
      appState.dailyStatsCache = null;
    }
    paintPlayRecord();
    const box = document.querySelector("#play-history");
    if (box) box.innerHTML = playHistoryMarkup();
    const collection = document.querySelector("#play-collection");
    if (collection) collection.innerHTML = endingCollectionMarkup();
    return;
  }

  // 分享页没有 caseKey，用 token 让服务端反解出副本
  if (!appState.currentCaseKey && !appState.sharedToken) {
    appState.playStats = null;
    appState.playHistory = [];
    appState.unlockedTitles = [];
    paintPlayRecord();
    return;
  }
  try {
    const query = appState.currentCaseKey
      ? `caseKey=${encodeURIComponent(appState.currentCaseKey)}`
      : `shareToken=${encodeURIComponent(appState.sharedToken)}`;
    const res = await api(`/api/plays?${query}`);
    appState.playStats = res.data?.stats || null;
    appState.playHistory = res.data?.plays || [];
    appState.unlockedTitles = res.data?.unlocked || [];
    appState.playBest = res.data?.best || null;
    if (res.data?.popularity) appState.sharePopularity = res.data.popularity;
  } catch {
    appState.playStats = null;
    appState.playHistory = [];
    appState.unlockedTitles = [];
  }
  paintPlayRecord();
  const box = document.querySelector("#play-history");
  if (box) box.innerHTML = playHistoryMarkup();
  const collection = document.querySelector("#play-collection");
  if (collection) collection.innerHTML = endingCollectionMarkup();

}

/** 一局结束就记下来。失败也算记录 —— 那正是"会失败"的证据。 */
export async function savePlayRun(run) {
  if (!run || run.saved || run.status !== "ended") return;
  run.saved = true;
  try {
    await api("/api/plays", {
      method: "POST",
      body: {
        caseKey: appState.currentCaseKey,
        // 分享页上玩的人没有 caseKey，用 token 让服务端把记录挂到这份副本
        shareToken: appState.currentCaseKey ? null : appState.sharedToken,
        // 每日副本：不挂 caseKey，按天聚合
        challengeDay: appState.challengeDay || null,
        recordId: run.record.id,
        title: run.record.title,
        difficulty: run.record.difficulty,
        choices: run.choicesMade,
        // v4：「它」的回放数据（槽位名 + 开局记忆 + 模型意图）。没有任何个人答案
        adversary: appState.playEngine?.adversaryRecordOf?.(run) || null,
        turns: run.turn,
        clue: run.clue,
        sanity: run.sanity,
        timeLeft: run.time,
        endingKind: run.endingKind,
        endingTitle: run.ending?.title || null,
      },
    });
    await loadPlayRecord();
    // 战绩/最佳是异步拉回来的，重绘一次让结算屏把它们显示出来
    if (document.body.dataset.currentView === "play" && appState.playRun?.status === "ended") renderPlay();
  } catch {
    /* 记不上也不影响继续玩 */
  }
}
