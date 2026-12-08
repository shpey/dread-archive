/**
 * markup.js —— 通用渲染片段（转义、卡片、预览）
 */
import { appState } from "./state.js";
import { icon, toast } from "./dom.js";
import { difficultyDisplayLabel, genreProfiles } from "./samples.js";
import { isSaved } from "./storage.js";

export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

export function showToast(message) {
  toast.textContent = message;
  toast.classList.add("is-visible");
  window.clearTimeout(appState.toastTimer);
  appState.toastTimer = window.setTimeout(() => toast.classList.remove("is-visible"), 2600);
}

export function heading(kicker, title, description, side = "") {
  return `<header class="page-heading"><div><p class="eyebrow"><span class="eyebrow-rule"></span>${kicker}</p><h1>${title}</h1><p class="page-description">${description}</p></div>${side ? `<div class="heading-side">${side}</div>` : ""}</header>`;
}

export function optionCard(group, value, glyph, selected) {
  const pressed = Array.isArray(selected) ? selected.includes(value) : selected === value;
  return `<button class="scenario-card" type="button" data-group="${group}" data-value="${esc(value)}" aria-pressed="${pressed}"><span class="choice-icon">${icon(glyph)}</span><strong>${esc(value)}</strong></button>`;
}

export function optionChip(group, value, selected) {
  return `<button class="choice-chip" type="button" data-group="${group}" data-value="${esc(value)}" aria-pressed="${selected === value}">${esc(value)}</button>`;
}

export function quickChoiceCard(label, id, group, glyph, options, selected, optionLabels = {}) {
  const chosen = Array.isArray(selected) ? selected[0] : selected;
  return `<label class="quick-choice-card"><span class="quick-card-icon">${icon(glyph)}</span><span class="quick-card-label">${esc(label)}</span><span class="select-wrap"><select class="select-control" id="${id}" data-group="${group}">${options.map((option) => `<option value="${esc(option)}" ${option === chosen ? "selected" : ""}>${esc(optionLabels[option] || option)}</option>`).join("")}</select></span></label>`;
}

/** 关键选择列表：选择 vs 后果，两列对照，便于判断取舍 */
export function choicesMarkup(choices = []) {
  if (!choices.length) return "";
  return `<section class="preview-features choices-section"><div class="features-heading"><h3>关键选择</h3><small>CROSSROADS / 0${choices.length}</small></div>
    ${choices
      .map(
        (item, index) => `<div class="choice-row"><span class="choice-mark">0${index + 1}</span><div><strong>${esc(item.choice)}</strong><p>${esc(item.consequence)}</p></div></div>`
      )
      .join("")}
  </section>`;
}

/** 结局列表：名字 + 条件 + 描写 */
export function endingsMarkup(endings = []) {
  if (!endings.length) return "";
  return `<section class="ending-block"><div class="subhead-row"><h3>结局分支</h3><small>ENDINGS / 0${endings.length}</small></div>
    <div class="ending-list">
      ${endings
        .map(
          (item, index) => `<article class="ending-card"><header><span class="ending-index">END ${String(index + 1).padStart(2, "0")}</span><h4>${esc(item.title)}</h4></header><p class="ending-condition"><span>达成条件</span>${esc(item.condition)}</p><p class="ending-text">${esc(item.text || "")}</p></article>`
        )
        .join("")}
    </div>
  </section>`;
}

/**
 * 配图槽位。
 *
 * 图片是逐张异步生成的（上游一张 30 秒量级，串行要几分钟），
 * 所以先摆好占位，谁先回来谁先填。占位本身也有信息：
 * 玩家知道"这里会有一张场景图"，而不是内容突然多出来一块。
 */
/**
 * 单张图的"重画"按钮。
 *
 * 之前只能"重新生成配图"把 4 张全重画 —— 一张不满意要付 4 张的额度和时间。
 */
export function redoButton(target) {
  if (!appState.account.images) return "";
  return `<button class="art-redo" type="button" data-redo="${esc(target)}" title="只重画这一张">${icon("refresh")}重画</button>`;
}

export function artMarkup(record) {
  const entities = Array.isArray(record.entities) ? record.entities : [];
  // 不再要求登录：未登录会拿到一个游客身份（服务端按浏览器隔离），
  // 把配图卡在登录后面等于让"完整副本"先用不了。
  const enabled = appState.account.images;
  const reason = enabled ? "" : "服务端未配置生图通道";

  const sceneSlot = `<figure class="art-slot art-scene" data-art-target="scene">
      <div class="art-frame"><span class="art-placeholder">${icon("eye")}<em>场景图</em></span><img alt="${esc(record.place || "副本")}场景图" hidden /></div>
      ${redoButton("scene")}
    </figure>`;

  const entitySlots = entities
    .map(
      (entity, index) => `<figure class="art-slot art-entity" data-art-target="entity-${index}">
        <div class="art-frame"><span class="art-placeholder">${icon("seed")}<em>${esc(entity.name || "实体")}</em></span><img alt="${esc(entity.name || "实体")}" hidden /></div>
        ${redoButton(`entity-${index}`)}
      </figure>`
    )
    .join("");

  return `<section class="art-block" id="art-block" data-arts="${enabled ? "on" : "off"}">
    <div class="features-heading"><h3>副本配图</h3><small>ILLUSTRATION${enabled ? "" : " · 未启用"}</small></div>
    ${reason ? `<p class="art-reason">${esc(reason)}</p>` : ""}
    <div class="art-grid">${sceneSlot}${entitySlots}</div>
    <div class="art-actions">${
      enabled
        ? `<button class="plain-button" type="button" data-action="illustrate">${icon("refresh")}重新生成配图</button>`
        : ""
    }<button class="plain-button" type="button" data-action="download-html">${icon("file")}导出图文档案</button><button class="plain-button" type="button" data-action="creator-studio">${icon("book")}创作输出</button><span class="art-progress" id="art-progress"></span></div>
  </section>`;
}

export function entitiesMarkup(entities = [], genre = "horror") {
  if (!entities.length) return "";
  const heading = genre === "urban_martial" ? "关键人物与强敌" : genre === "cultivation" ? "关键人物与灵物" : "诡异实体";
  return `<section class="preview-features entity-section"><div class="features-heading"><h3>${heading}</h3><small>ENTITIES / 0${entities.length}</small></div>
    ${entities
      .map(
        (entity, index) => `<div class="entity-row"><span class="feature-mark">0${index + 1}</span><div><strong>${esc(entity.name)}</strong>
          ${entity.form ? `<p><span class="entity-key">形态</span>${esc(entity.form)}</p>` : ""}
          ${entity.behavior ? `<p><span class="entity-key">行为</span>${esc(entity.behavior)}</p>` : ""}
          ${entity.tell ? `<p><span class="entity-key">破绽</span>${esc(entity.tell)}</p>` : ""}</div></div>`
      )
      .join("")}
  </section>`;
}

/**
 * 分享页的配图区：只读，没有"重画"按钮。
 * 图片 URL 走 /api/shared/<token>/art/<target>，token 就是凭证。
 */
export function shareArtMarkup(art = [], record) {
  if (!art.length) return "";
  const scene = art.find((a) => a.target === "scene");
  const entities = art.filter((a) => a.target !== "scene");
  return `<section class="art-block" id="art-block" data-arts="on">
    <div class="features-heading"><h3>副本配图</h3><small>ILLUSTRATION</small></div>
    <div class="art-grid">
      ${scene ? `<figure class="art-slot art-scene"><div class="art-frame"><img src="${esc(scene.url)}" alt="${esc(record.place || "副本")}场景图" /></div></figure>` : ""}
      ${entities
        .map(
          (item) => `<figure class="art-slot art-entity"><div class="art-frame"><img src="${esc(item.url)}" alt="${esc(item.kind || "实体")}" /></div></figure>`
        )
        .join("")}
    </div>
  </section>`;
}

/**
 * 预览封面用哪张图。
 *
 * 内置样例副本带 record.image；模型生成的副本没有这个字段，
 * 直接取 record.image 会拼出 src="undefined"（浏览器会当成 /undefined 去请求，变成破图）。
 * 分享页更明显：它是别人点进来的第一屏。
 */
export const DEFAULT_COVER = "/assets/covers/clocktower.webp";
export function coverImageOf(record, art = [], share = false) {
  if (share) {
    const scene = art.find((a) => a && a.target === "scene" && a.url);
    return scene?.url || DEFAULT_COVER;
  }
  if (record?.image) return record.image;
  const scene = art.find((a) => a && a.target === "scene" && a.url);
  return scene?.url || DEFAULT_COVER;
}

export function previewMarkup(record = appState.currentRecord, options = {}) {
  // share 模式：只读展示，去掉生成状态、配图操作、收藏/分享按钮
  const share = Boolean(options.share);
  const saved = !share && isSaved(record.id);
  const art = share ? shareArtMarkup(options.art || [], record) : artMarkup(record);
  const perspective = share ? "player" : appState.previewPerspective;
  return `<article class="preview-panel${share ? " is-shared" : ""}" id="case-preview" data-perspective="${perspective}">
    <div class="preview-toolbar">
      <div class="preview-toolbar-label"><strong>${share ? "共享副本" : "副本预览"}</strong><span class="mini-divider"></span><span id="draft-label">${share ? `由 ${esc(options.ownerName || "匿名")} 分享` : `当前样例 · ${esc(record.id)}`}</span></div>
      <div class="perspective-switch" role="group" aria-label="切换视角">
        <button class="perspective-btn ${perspective === "player" ? "is-active" : ""}" type="button" data-set-perspective="player" title="隐藏真相与弱点，仅看玩家可观察信息">玩家探索</button>
        <button class="perspective-btn ${perspective === "creator" ? "is-active" : ""}" type="button" data-set-perspective="creator" title="查看完整机制、真相、实体破绽与质量审查">创作者档案</button>
      </div>
      ${share ? `<a class="preview-refresh" href="/">${icon("seed")}我也要做一个</a>` : `<button class="preview-refresh" type="button" data-action="next-case">${icon("refresh")}换一批</button>`}
    </div>
    ${share ? "" : `<div class="content-warnings" id="content-warnings" hidden></div>`}
    ${
      share
        ? ""
        : `<div class="generate-status" id="generate-status" data-state="idle" role="status" aria-live="polite" hidden>
      <span class="status-dot" aria-hidden="true"></span>
      <p class="status-text"></p>
      <button class="status-action" type="button" data-action="retry-generate" hidden>重试</button>
      <button class="status-action quiet" type="button" data-action="cancel-generate" hidden>取消</button>
    </div>`
    }
    <p class="demo-banner" id="demo-banner" ${share || appState.serviceState.ready !== false ? "hidden" : ""}>${share || appState.serviceState.ready !== false ? "" : `${icon("lock")}演示模式：当前使用预设样例，不会调用模型。`}</p>
    <div class="case-cover" id="case-cover"><img id="case-image" src="${esc(coverImageOf(record, options.art || [], share))}" alt="${esc(record.place)}场景" /><div class="cover-vignette"></div><div class="cover-caption"><div><p id="case-place">${esc(record.place)} / ${esc(record.label)}</p><h2 id="case-title">${esc(record.title)}</h2></div><span class="archive-stamp" id="case-stamp">${genreProfiles[record.genre]?.name === "都市高武" ? "武道" : genreProfiles[record.genre]?.name === "修仙玄幻" ? "修行" : "异闻"}<br />存档</span></div></div>
    <div class="preview-body">
      <div class="case-meta-row"><div class="case-tags"><span class="tag wine" id="case-genre">${esc(genreProfiles[record.genre]?.name || "恐怖怪谈")}</span><span class="tag wine" id="case-type">${esc(record.type)}</span><span class="tag" id="case-size">${esc(record.size)}</span><span class="tag" id="case-level">${esc(difficultyDisplayLabel(record))}</span><span class="tag" id="case-style">${esc(record.style)}</span><span class="tag dimension" id="case-dimension">${esc(record.dimension || "现实层")}</span></div><span class="case-id" id="case-id">${esc(record.id)} / REV.01</span></div>
      <p class="preview-task"><span>进入目标</span><strong id="case-task">${esc(record.task)}</strong></p>
      <p class="preview-story" id="case-intro">${esc(record.intro)}</p>
      <div id="case-art">${art}</div>
      <section class="player-brief-panel" id="player-brief-panel" aria-label="玩家探索入场须知">
        <div class="features-heading"><h3>玩家探索视图 · 公开入场须知</h3><small>SPOILER-FREE</small></div>
        <p class="player-brief-note">已自动隐藏事件真相、底层机制、实体破绽与结局剧透。点击下方「试玩」即可开始推理探索。</p>
        <ol class="rule-list" id="player-rule-list">${(record.rules || []).map((rule, index) => `<li><span class="rule-index">0${index + 1}</span><span class="rule-text">${esc(rule)}</span><span class="rule-marker">●</span></li>`).join("")}</ol>
      </section>
      ${share ? "" : `<section class="v2-tools-block" id="case-v2-block">
        <div class="v2-tools-bar">
          <button class="plain-button" type="button" data-action="run-audit">${icon("pulse")}质量审查 & 4 角色模拟通关</button>
          <button class="plain-button" type="button" data-action="toggle-v2">${icon("layers")}V2 节点图编辑器（地图 / 时间线 / 线索链）</button>
          <button class="plain-button" type="button" data-action="toggle-regen">${icon("refresh")}AI 局部重生成</button>
        </div>
        <div id="case-audit-output" hidden></div>
        <div id="case-v2-output" hidden></div>
        <div id="case-regen-output" hidden></div>
      </section>
      <div class="preview-collection" id="case-collection" hidden></div>
      <div class="series-chain" id="series-chain" hidden></div>`}
      <section class="preview-features"><div class="features-heading"><h3>副本特色</h3><small>CASE SIGNALS</small></div><div class="feature-row"><span class="feature-mark">01</span><div><strong id="case-source">${record.genre && record.genre !== "horror" ? "题材核心" : "异常机制"} · ${esc(record.fear)}</strong><p id="case-mechanism">${esc(record.mechanism)}</p></div></div><div class="feature-row"><span class="feature-mark">02</span><div><strong id="case-truth-label">${record.genre && record.genre !== "horror" ? "事件真相" : "隐藏真相"}</strong><p id="case-truth">${esc(record.truth)}</p></div></div></section>
      <div id="case-entities">${entitiesMarkup(record.entities, record.genre)}</div>
      <div id="case-choices">${choicesMarkup(record.keyChoices)}</div>
      <div class="share-bar" id="share-bar" hidden>
        <input class="control" id="share-link" readonly aria-label="分享链接" />
        <label class="share-days">有效期
          <select id="share-days">
            <option value="7">7 天</option>
            <option value="30" selected>30 天</option>
            <option value="90">90 天</option>
            <option value="0">永久</option>
          </select>
        </label>
        <button class="plain-button" type="button" data-action="copy-share">${icon("copy")}复制</button>
        <button class="plain-button" type="button" data-action="revoke-share">取消分享</button>
      </div>
      <div class="preview-actions">${
        share
          ? `<button class="button-primary" type="button" data-action="play">${icon("pulse")}试玩这份副本</button><a class="plain-button" href="/">${icon("seed")}我也要做一个</a><span class="shared-note">只读分享 · 由 ${esc(options.ownerName || "匿名")} 创建${options.popularity?.plays ? ` · 已被玩 ${options.popularity.plays} 次` : ""}</span>`
          : `<button class="plain-button" type="button" data-action="play">${icon("pulse")}试玩</button><button class="plain-button" type="button" data-action="toggle-details">${icon("file")}查看详情</button><button class="plain-button" type="button" data-action="edit">${icon("book")}编辑</button><button class="button-secondary" type="button" data-action="save" aria-pressed="${saved}">${icon("bookmark")}${saved ? "已收藏" : "收藏副本"}</button><button class="plain-button" type="button" data-action="share">${icon("link")}分享链接</button><button class="plain-button" type="button" data-action="copy">${icon("file")}复制档案</button><button class="plain-button" type="button" data-action="download">${icon("file")}导出文件</button><button class="plain-button" type="button" data-action="series">${icon("seed")}续写系列</button>`
      }</div>
      <details class="archive-detail"><summary>规则档案 · 结局与副本遗产</summary><section class="rule-block" aria-labelledby="rules-title"><div class="subhead-row"><h3 id="rules-title">入场须知</h3><small>RULES / 0${record.rules.length}</small></div><ol class="rule-list" id="rule-list">${record.rules.map((rule, index) => `<li><span class="rule-index">0${index + 1}</span><span class="rule-text">${esc(rule)}</span><span class="rule-marker">●</span></li>`).join("")}</ol></section><div id="case-endings">${endingsMarkup(record.endings)}</div><div class="preview-bottom"><div class="file-block"><h3>副本遗产</h3><p id="case-reward">${esc(record.reward)}</p></div><div class="file-block"><h3>副本代价</h3><p id="case-cost">${esc(record.cost)}</p></div></div></details>
    </div>
  </article>`;
}

/** 构造过程控制台的骨架。放在左侧表单下面，正好填掉那块空白。 */
export function buildConsoleMarkup() {
  return `<section class="build-console" id="build-console" hidden aria-label="构造过程">
    <header class="console-head">
      <span class="console-title"><i class="console-caret" aria-hidden="true">▍</i>构造过程</span>
      <span class="console-stages" id="console-stages"></span>
      <span class="console-meta"><span class="console-note" title="思考语言由模型自身决定，不是可以强制切换的">思考语言随模型</span><span id="console-timer">0.0s</span><button class="console-toggle" type="button" data-action="toggle-console" aria-expanded="true">收起</button></span>
    </header>
    <pre class="console-body" id="console-body" tabindex="0" aria-live="polite"></pre>
  </section>`;
}
