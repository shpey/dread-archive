/**
 * workbench.js —— 工作台交互与预览更新
 */
import { appState } from "./state.js";
import { icon, root } from "./dom.js";
import { difficultyDisplayLabel, difficultyShapeText, dimensionDescriptions, genrePreviewRecord, genreProfiles, records, settingsFromRecord } from "./samples.js";
import { lockedParams } from "./service-config.js";
import { cancelIllustration } from "./account.js";
import { copyShareLink, revokeShare, shareCurrentCase } from "./share.js";
import { closeEditSheet, openEditSheet, saveEdit } from "./edit-sheet.js";
import { startDailyPlay } from "./daily.js";
import { startSeries } from "./network.js";
import { startPlay } from "./play.js";
import { resetCover } from "./art.js";
import { collectGenerationInput, reflectServiceState } from "./service.js";
import { consoleFeed, restoreGenerationUi } from "./console.js";
import { requestGenerationStream, revealConsole } from "./generation.js";
import { runDemoGeneration } from "./demo.js";
import { isSaved, toggleFavourite } from "./storage.js";
import { artMarkup, choicesMarkup, endingsMarkup, entitiesMarkup, esc, showToast } from "./markup.js";
import { copyCurrentRecord, downloadCurrentRecord } from "./export.js";
import { renderView } from "./render.js";

export const viewNames = { workbench: "生成副本", cases: "我的副本", rules: "副本图鉴", guide: "规则设定", playbook: "战绩册", account: "我的账号", model: "系统设置" };

export function bindWorkbench() {
  const form = document.querySelector("#generator-form");
  form.querySelectorAll("button[data-group]").forEach((button) => {
    button.addEventListener("click", () => {
      const group = button.dataset.group;
      const value = button.dataset.value;
      if (group === "genre") {
        const profile = genreProfiles[value] || genreProfiles.horror;
        appState.currentCaseKey = null;
        appState.pendingSeries = null;
        appState.currentSettings = {
          ...appState.currentSettings,
          genre: profile.id,
          dimension: profile.defaults.dimension,
          place: profile.defaults.place,
          fear: profile.defaults.fear,
          task: profile.defaults.task,
          type: [profile.defaults.type],
          style: profile.defaults.style,
        };
        // 保留玩家选定的强度 ID；不同题材只切换其显示名与世界内容。
        appState.currentRecord = genrePreviewRecord(profile);
        // 切换题材后整块重建，确保维度、来源、地点和任务选项同步切换。
        renderView("workbench");
        return;
      }
      if (group === "type") {
        const selected = new Set(appState.currentSettings.type);
        if (selected.has(value)) selected.delete(value);
        else selected.add(value);
        appState.currentSettings.type = [...selected];
        form.querySelectorAll(`[data-group="${group}"]`).forEach((item) => item.setAttribute("aria-pressed", String(selected.has(item.dataset.value))));
        return;
      }
      appState.currentSettings[group] = value;
      form.querySelectorAll(`[data-group="${group}"]`).forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
    });
  });
  form.querySelectorAll("select[data-group]").forEach((select) => {
    select.addEventListener("change", () => {
      const { group } = select.dataset;
      appState.currentSettings[group] = group === "type" ? [select.value] : select.value;
      if (group === "dimension") appState.currentSettings.dimension = select.value;
      if (group === "dimension") document.querySelector("#dimension-description").textContent = dimensionDescriptions[select.value];
      // 换难度时把"这份档案会多大"同步告诉用户
      if (group === "level") {
        const hint = document.querySelector("#difficulty-shape");
        if (hint) hint.textContent = difficultyShapeText(select.value);
      }
    });
  });
  form.querySelectorAll('[data-action="random"]').forEach((button) => button.addEventListener("click", () => {
    const profile = genreProfiles[appState.currentSettings.genre] || genreProfiles.horror;
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
    const prompts = appState.currentSettings.genre === "urban_martial"
      ? ["雨夜武馆", "异兽封锁区", "城市武道联赛", "失控训练阵列", "地下灵能交易"]
      : appState.currentSettings.genre === "cultivation"
        ? ["灵脉枯竭的宗门", "无人认领的本命法器", "上古洞府阵眼", "师门因果委托", "云海试剑台"]
        : ["废弃医院", "无尽列车", "献祭仪式", "无人值守的校园", "月圆之夜的旧村"];
    document.querySelector("#description-input").value = pick(prompts);
    if (!lockedParams.has("dimension") && profile.dimensions?.length) {
      appState.currentSettings.dimension = pick(profile.dimensions);
      const sel = document.querySelector("#dimension-select");
      if (sel) sel.value = appState.currentSettings.dimension;
    }
    if (!lockedParams.has("style") && profile.styles?.length) {
      appState.currentSettings.style = pick(profile.styles);
      const sel = document.querySelector("#quick-style");
      if (sel) sel.value = appState.currentSettings.style;
    }
    if (!lockedParams.has("type") && profile.types?.length) {
      appState.currentSettings.type = [pick(profile.types)];
      const sel = document.querySelector("#quick-type");
      if (sel) sel.value = appState.currentSettings.type[0];
    }
    showToast(lockedParams.size ? "已随机未锁定参数，保留已锁设定。" : "已随机一套灵感与参数。");
  }));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    // 已经有一次在跑就不重复提交，避免重复计费
    if (appState.inflight) {
      showToast("正在生成中，请稍候。");
      return;
    }
    if (appState.serviceState.ready === false) {
      // 已知没服务：直接走演示，不白等一次网络往返
      runDemoGeneration(collectGenerationInput(), "演示模式：服务端未接入模型，已用预设样例拼出副本。");
      return;
    }
    requestGenerationStream();
  });
  root.querySelectorAll('[data-action="save"]').forEach((button) => button.addEventListener("click", saveCurrentRecord));
  root.querySelectorAll('[data-action="copy"]').forEach((button) => button.addEventListener("click", copyCurrentRecord));
  root.querySelectorAll('[data-action="download"]').forEach((button) => button.addEventListener("click", () => downloadCurrentRecord("md")));
  root.querySelectorAll('[data-action="series"]').forEach((button) => button.addEventListener("click", startSeries));
  // 配图（重新生成配图 / 单张重画）统一走 root 事件委托，避免 refreshArtBlock/updatePreview 重绘后失灵
  // 分享
  root.querySelectorAll('[data-action="share"]').forEach((button) => button.addEventListener("click", shareCurrentCase));
  root.querySelectorAll('[data-action="copy-share"]').forEach((button) => button.addEventListener("click", copyShareLink));
  root.querySelectorAll('[data-action="revoke-share"]').forEach((button) => button.addEventListener("click", revokeShare));
  // 编辑副本
  root.querySelectorAll('[data-action="edit"]').forEach((button) => button.addEventListener("click", openEditSheet));
  root.querySelectorAll('[data-action="cancel-edit"]').forEach((button) => button.addEventListener("click", closeEditSheet));
  root.querySelectorAll('[data-action="save-edit"]').forEach((button) => button.addEventListener("click", saveEdit));
  // 试玩
  root.querySelectorAll('[data-action="play"]').forEach((button) => button.addEventListener("click", startPlay));
  root.querySelectorAll('[data-action="daily-play"]').forEach((button) => button.addEventListener("click", startDailyPlay));

  // 生成状态条上的两个动作：重试 / 取消
  root.querySelectorAll('[data-action="retry-generate"]').forEach((button) =>
    button.addEventListener("click", () => {
      if (appState.inflight) {
        showToast("上一次生成还没结束，等它完成或点「取消」。");
        revealConsole();
        return;
      }
      requestGenerationStream();
    })
  );
  root.querySelectorAll('[data-action="cancel-generate"]').forEach((button) =>
    button.addEventListener("click", () => {
      if (appState.inflight) appState.inflight.abort("cancel");
    })
  );

  // 控制台收起/展开：只影响显示，不影响已经收到的内容
  root.querySelectorAll('[data-action="toggle-console"]').forEach((button) =>
    button.addEventListener("click", () => {
      const box = document.querySelector("#build-console");
      if (!box) return;
      const collapsed = box.dataset.collapsed === "true";
      box.dataset.collapsed = collapsed ? "false" : "true";
      consoleFeed.open = collapsed;
      button.textContent = collapsed ? "收起" : "展开";
      button.setAttribute("aria-expanded", collapsed ? "true" : "false");
    })
  );
  root.querySelectorAll('[data-action="toggle-details"]').forEach((button) => button.addEventListener("click", () => {
    const details = document.querySelector(".archive-detail");
    details.open = !details.open;
  }));
  root.querySelectorAll('[data-action="new"]').forEach((button) => button.addEventListener("click", () => {
    appState.currentCaseKey = null;
    appState.pendingSeries = null;
    appState.currentRecord = structuredClone(records[0]);
    appState.currentSettings = { genre: "horror", type: ["恐怖探索"], level: "mild", size: "中型副本", style: "中式恐怖", dimension: "现实层", place: "钟楼废墟", fear: "记忆与身份", task: "寻找遗失的钥匙" };
    renderView("workbench");
    showToast("已开启新的副本设定。");
  }));
  root.querySelectorAll('[data-action="next-case"]').forEach((button) => button.addEventListener("click", () => {
    appState.currentCaseKey = null;
    const currentIndex = records.findIndex((record) => record.id === appState.currentRecord.id);
    appState.currentRecord = structuredClone(records[(currentIndex + 1) % records.length]);
    appState.currentSettings = settingsFromRecord(appState.currentRecord);
    renderView("workbench");
  }));
  root.querySelectorAll("[data-select-record]").forEach((button) => button.addEventListener("click", () => {
    const record = records.find((item) => item.id === button.dataset.selectRecord);
    if (record) {
      appState.currentCaseKey = null;
      appState.currentRecord = structuredClone(record);
      appState.currentSettings = settingsFromRecord(record);
      renderView("workbench");
      document.querySelector("#case-preview").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }));

  // 每次重绘后把服务状态刷回界面（徽标、脚注、演示横幅）
  reflectServiceState();

  // 视图是重建的，但生成请求是全局的：切回来要把进度和结果接上
  restoreGenerationUi();
}

export function updatePreview(record) {
  cancelIllustration();
  if (!document.querySelector("#draft-label") || !document.querySelector("#case-title")) return;
  const isModel = record.source === "model";
  document.querySelector("#draft-label").textContent = isModel
    ? `模型生成 · ${record.id}`
    : record.source === "demo"
      ? `演示样例 · ${record.id}`
      : `预设样例 · ${record.id}`;
  resetCover(record);
  document.querySelector("#case-place").textContent = `${record.place} / ${record.label}`;
  document.querySelector("#case-title").textContent = record.title;
  document.querySelector("#case-type").textContent = record.type || "恐怖探索";
  document.querySelector("#case-genre").textContent = genreProfiles[record.genre]?.name || "恐怖怪谈";
  document.querySelector("#case-stamp").innerHTML = `${genreProfiles[record.genre]?.name === "都市高武" ? "武道" : genreProfiles[record.genre]?.name === "修仙玄幻" ? "修行" : "异闻"}<br />存档`;
  document.querySelector("#case-size").textContent = record.size || "中型副本";
  document.querySelector("#case-level").textContent = difficultyDisplayLabel(record);
  document.querySelector("#case-style").textContent = record.style || "中式恐怖";
  document.querySelector("#case-dimension").textContent = record.dimension || "现实层";
  document.querySelector("#case-source").textContent = `${record.genre && record.genre !== "horror" ? "题材核心" : "异常机制"} · ${record.fear}`;
  document.querySelector("#case-truth-label").textContent = record.genre && record.genre !== "horror" ? "事件真相" : "隐藏真相";
  document.querySelector("#case-task").textContent = record.task;
  document.querySelector("#case-id").textContent = `${record.id} / REV.01`;
  document.querySelector("#case-intro").textContent = record.intro;
  document.querySelector("#case-mechanism").textContent = record.mechanism;
  document.querySelector("#case-truth").textContent = record.truth;
  document.querySelector("#case-reward").textContent = record.reward;
  document.querySelector("#case-cost").textContent = record.cost;
  const ruleHtml = record.rules
    .map((rule, index) => `<li><span class="rule-index">0${index + 1}</span><span class="rule-text">${esc(rule)}</span><span class="rule-marker">●</span></li>`)
    .join("");
  document.querySelector("#rule-list").innerHTML = ruleHtml;
  const playerRules = document.querySelector("#player-rule-list");
  if (playerRules) playerRules.innerHTML = ruleHtml;
  const auditOut = document.querySelector("#case-audit-output");
  if (auditOut) { auditOut.hidden = true; auditOut.innerHTML = ""; }
  const v2Out = document.querySelector("#case-v2-output");
  if (v2Out) { v2Out.hidden = true; v2Out.innerHTML = ""; }
  const regenOut = document.querySelector("#case-regen-output");
  if (regenOut) { regenOut.hidden = true; regenOut.innerHTML = ""; }

  // 关键选择与结局是本次新增的两个区块，生成结果一定有；预设样例也补齐了
  const choices = document.querySelector("#case-choices");
  if (choices) choices.innerHTML = choicesMarkup(record.keyChoices);

  // 实体与配图槽位要整块重绘：实体数量随副本变化，图也要重新挂
  const entities = document.querySelector("#case-entities");
  if (entities) entities.innerHTML = entitiesMarkup(record.entities, record.genre);
  const art = document.querySelector("#case-art");
  if (art) art.innerHTML = artMarkup(record);
  const endings = document.querySelector("#case-endings");
  if (endings) endings.innerHTML = endingsMarkup(record.endings);

  // 收藏按钮状态要跟当前档案同步，否则会出现「已收藏还能再收藏」
  const saveButton = document.querySelector('[data-action="save"]');
  if (saveButton) {
    const saved = isSaved(record.id);
    saveButton.setAttribute("aria-pressed", String(saved));
    saveButton.innerHTML = `${icon("bookmark")}${saved ? "已收藏" : "收藏副本"}`;
  }
}

/** 收藏当前档案，并同步按钮状态 */
export function saveCurrentRecord() {
  const saved = toggleFavourite(appState.currentRecord);
  const saveButton = document.querySelector('[data-action="save"]');
  if (saveButton) {
    saveButton.setAttribute("aria-pressed", String(saved));
    saveButton.innerHTML = `${icon("bookmark")}${saved ? "已收藏" : "收藏副本"}`;
  }
}
