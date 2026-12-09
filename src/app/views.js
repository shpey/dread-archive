/**
 * views.js —— 各页面视图模板
 */
import { appState } from "./state.js";
import { icon } from "./dom.js";
import { caseSizes, difficultyDisplayLabel, difficultyKeys, difficultyLabelsByGenre, difficultyShapeText, dimensionDescriptions, genreCardMarkup, genreProfiles, records } from "./samples.js";
import { SAVED_KEY, lockedParams } from "./service-config.js";
import { isLoggedIn } from "./account.js";
import { dailyBannerMarkup } from "./daily.js";
import { readHistory, readStore } from "./storage.js";
import { buildConsoleMarkup, esc, heading, previewMarkup, quickChoiceCard } from "./markup.js";

export function workbenchView() {
  const genre = genreProfiles[appState.currentSettings.genre] || genreProfiles.horror;
  const dimensions = genre.dimensions;
  return `<div class="workspace-grid">
    <div class="builder-column">
      <form class="builder-panel" id="generator-form">
      <div class="series-banner" id="series-banner" hidden></div>
      <div class="panel-heading"><div><h2>生成新副本</h2><p>先选题材，再设定世界维度、挑战强度与行动目标。</p></div><span class="step-number">CREATE / 01</span></div>
      <div class="prompt-row"><input class="control" id="description-input" maxlength="220" placeholder="补充设定灵感（如：废弃医院、武道学院、上古洞府）" /><button class="random-button" type="button" data-action="random">${icon("dice")}随机</button></div>
      <div class="param-lock-row" role="group" aria-label="锁定参数">
        <span class="param-lock-label">随机时保留：</span>
        <button class="lock-chip ${lockedParams.has("dimension") ? "is-locked" : ""}" type="button" data-lock-param="dimension" aria-pressed="${lockedParams.has("dimension")}">${lockedParams.has("dimension") ? "已锁维度" : "锁维度"}</button>
        <button class="lock-chip ${lockedParams.has("style") ? "is-locked" : ""}" type="button" data-lock-param="style" aria-pressed="${lockedParams.has("style")}">${lockedParams.has("style") ? "已锁风格" : "锁风格"}</button>
        <button class="lock-chip ${lockedParams.has("type") ? "is-locked" : ""}" type="button" data-lock-param="type" aria-pressed="${lockedParams.has("type")}">${lockedParams.has("type") ? "已锁类型" : "锁类型"}</button>
      </div>
      ${genreCardMarkup(appState.currentSettings.genre)}
      <div class="dimension-setting"><div class="dimension-setting-copy"><label class="field-label" for="dimension-select">世界维度</label><small class="dimension-note" id="dimension-description">${esc(dimensionDescriptions[appState.currentSettings.dimension] || "这处世界层级会改变空间规律、线索形式与离开方式。")}</small></div><div class="select-wrap"><select class="select-control" id="dimension-select" data-group="dimension">${dimensions.map((dimension) => `<option ${dimension === appState.currentSettings.dimension ? "selected" : ""}>${esc(dimension)}</option>`).join("")}</select></div></div>
      <details class="advanced-options"><summary>${icon("pulse")}高级选项（可选）</summary>
        <div class="advanced-grid">
          <div class="field-block"><label class="field-label" for="place-select">副本地点</label><div class="select-wrap"><select class="select-control" id="place-select">${genre.places.map((place) => `<option ${place === appState.currentSettings.place ? "selected" : ""}>${esc(place)}</option>`).join("")}</select></div></div>
          <div class="field-block"><label class="field-label" for="source-select">${esc(genre.sourceLabel)}</label><div class="select-wrap"><select class="select-control" id="source-select">${genre.sources.map((fear) => `<option ${fear === appState.currentSettings.fear ? "selected" : ""}>${esc(fear)}</option>`).join("")}</select></div></div>
          <div class="field-block"><label class="field-label" for="goal-select">进入目标</label><div class="select-wrap"><select class="select-control" id="goal-select">${genre.tasks.map((task) => `<option ${task === appState.currentSettings.task ? "selected" : ""}>${esc(task)}</option>`).join("")}</select></div></div>
          <div class="field-block"><label class="field-label" for="title-input">自定义标题</label><input class="control" id="title-input" maxlength="40" placeholder="留空则自动生成" /></div>
          <div class="field-block"><label class="field-label" for="mechanism-input">核心运行机制</label><textarea class="textarea-control" id="mechanism-input" maxlength="180" placeholder="描述世界规律、力量机制或异常如何运转"></textarea></div>
          <div class="field-block"><label class="field-label" for="cost-input">副本代价</label><input class="control" id="cost-input" maxlength="80" placeholder="离开时要付出什么" /></div>
        </div>
      </details>
      <div class="quick-settings">
        ${quickChoiceCard("副本类型", "quick-type", "type", "eye", genre.types, appState.currentSettings.type)}
        ${quickChoiceCard("副本规模", "quick-size", "size", "layers", caseSizes, appState.currentSettings.size)}
        ${quickChoiceCard("挑战强度", "quick-level", "level", "pulse", difficultyKeys, appState.currentSettings.level, difficultyLabelsByGenre[genre.id])}
        ${quickChoiceCard("表现风格", "quick-style", "style", genre.icon, genre.styles, appState.currentSettings.style)}
      </div>
      <p class="difficulty-shape" id="difficulty-shape">${esc(difficultyShapeText(appState.currentSettings.level))}</p>
      <div class="form-actions"><button class="button-primary" id="generate-button" type="submit">${icon("seed")}开始生成</button><p class="form-footnote">${icon("lock")}静态演示 · 使用预设样例</p></div>
    </form>
    ${buildConsoleMarkup()}
    ${dailyBannerMarkup()}
    <section class="recent-section" aria-label="热门推荐">
      <div class="recent-heading"><div><p class="eyebrow"><span class="eyebrow-rule"></span>POPULAR CASES</p><h2>热门推荐</h2></div><button class="small-link" type="button" data-nav="cases">进入我的副本</button></div>
      <div class="recent-grid">${records.slice(1).map((record) => `<button class="recent-card" type="button" data-select-record="${esc(record.id)}"><span class="recent-image"><img src="${record.image}" alt="" loading="lazy" /></span><span class="recent-copy"><small>${esc(record.type)}　${esc(record.difficulty)}</small><strong>${esc(record.title)}</strong><span>${esc(record.place)} · ${esc(record.size)}</span></span></button>`).join("")}</div>
    </section>
    </div>
    ${previewMarkup(appState.currentRecord)}
  </div>`;
}

/**
 * 档案库的数据来源，按优先级去重：
 *   0. 云端副本（登录后）       → 按服务端主键 caseKey 去重
 *   1. 收藏（用户主动存）       → 当前浏览器内保存
 *   2. 历史（每次生成自动记）   → 当前浏览器内保存
 *   3. 预设样例                 → 随页面发布，所有人一样
 *
 * 云端副本之间不能按展示编号（CASE-XXX）去重：编号只有 900 种，由生成参数哈希得来，
 * 同样的设置生成两次、导入一份改过标题的备份，都会撞号——以前撞号的那份直接被藏起来，
 * 看起来像「导入失败 / 生成丢了」。每份云端副本都有唯一的 caseKey，按它去重即可。
 * 本机收藏 / 历史 / 预设仍按编号去重，且编号已出现在云端的不再重复列出（同一份副本保存到云端后，本机历史里那份就不必再显示）。
 */
export function libraryRecords() {
  const saved = readStore(SAVED_KEY);
  const history = readHistory();
  const seenIds = new Set();
  const seenKeys = new Set();
  const rows = [];

  const push = (record, kind, extra = {}) => {
    if (!record?.id || seenIds.has(record.id)) return;
    seenIds.add(record.id);
    rows.push({ record, kind, ...extra });
  };

  // 云端副本排最前：登录后这才是"我的档案"的主体
  appState.cloudCases.forEach((record) => {
    const caseKey = record?.caseKey;
    if (!caseKey || seenKeys.has(caseKey)) return;
    seenKeys.add(caseKey);
    if (record.id) seenIds.add(record.id);
    rows.push({ record, kind: "cloud", caseKey });
  });
  saved.forEach((record) => push(record, "saved"));
  history.forEach((record) => push(record, "history"));
  records.forEach((record) => push(record, "preset"));
  return rows;
}

/** 档案库卡片上的按钮 → 对应的那一行。云端按 caseKey 找，其余按编号找 */
export function findLibraryRow(dataset, id) {
  const rows = libraryRecords();
  if (dataset.caseKey) return rows.find((row) => row.caseKey === dataset.caseKey) || null;
  return rows.find((row) => row.kind !== "cloud" && row.record.id === id) || null;
}

export function casebookView() {
  const rows = libraryRecords();
  const savedCount = rows.filter((row) => row.kind === "saved").length;
  const historyCount = rows.filter((row) => row.kind === "history").length;
  const cloudCount = rows.filter((row) => row.kind === "cloud").length;
  const side = `<div class="library-tools"><label class="search-field"><span class="visually-hidden">搜索档案</span>${icon("search")}<input id="case-search" type="search" placeholder="搜索地点、机制或标题" /></label><button class="plain-button" type="button" data-nav="workbench">${icon("plus")}新建档案</button></div>`;
  const kindLabel = { cloud: "云端", saved: "已收藏", history: "生成历史", preset: "预设样例" };
  const kindNote = {
    cloud: `账号档案${isLoggedIn() ? ` · ${esc(appState.account.user.username)}` : ""}`,
    saved: "保存在此浏览器",
    history: "保存在此浏览器",
    preset: "随页面发布",
  };
  const notice = isLoggedIn()
    ? `云端副本 ${cloudCount} 份（按账号隔离，只有你能看到）· 本机收藏 ${savedCount} 份 · 本机历史 ${historyCount} 份`
    : `收藏 ${savedCount} 份 · 生成历史 ${historyCount} 份 · 均只存在于当前浏览器。登录后可保存到账号、跨设备可见。`;

  return `${heading("COLLECTION · 02", "副本档案库", isLoggedIn() ? "云端副本按账号隔离保存；本机的收藏与历史仍留在浏览器里。" : "每一次调查都留下痕迹。收藏与生成历史保存在当前浏览器内，换设备或清缓存后不会同步。", side)}
    <p class="library-notice">${icon("lock")}${notice}${isLoggedIn() ? "" : `　<a class="inline-link" href="#account" data-nav="account">去登录</a>`}</p>
    <div class="library-filters" role="group" aria-label="视图与题材筛选">
      <button class="choice-chip ${appState.casebookTab === "cases" ? "is-active" : ""}" type="button" data-casebook-tab="cases">副本档案库 (${rows.length})</button>
      <button class="choice-chip ${appState.casebookTab === "vault" ? "is-active" : ""}" type="button" data-casebook-tab="vault">世界观资产库（跨副本继承）</button>
      ${appState.casebookTab === "cases" ? `<span class="mini-divider"></span>
      <button class="choice-chip is-active" type="button" data-filter-genre="all" aria-pressed="true">全部题材</button>
      <button class="choice-chip" type="button" data-filter-genre="horror" aria-pressed="false">恐怖怪谈</button>
      <button class="choice-chip" type="button" data-filter-genre="urban_martial" aria-pressed="false">都市高武</button>
      <button class="choice-chip" type="button" data-filter-genre="cultivation" aria-pressed="false">修仙玄幻</button>` : ""}
    </div>
    ${appState.casebookTab === "vault" ? `<section class="vault-shell" id="world-vault-host"><p class="playbook-loading">正在整理世界观资产…</p></section>` : ""}
    <div class="case-grid" id="case-grid" ${appState.casebookTab === "vault" ? "hidden" : ""}>${rows
      .map(
        ({ record, kind, caseKey }) =>
          `<article class="library-card" data-kind="${kind}" data-genre="${esc(record.genre || "horror")}" data-case-key="${esc(caseKey || "")}" data-search="${esc([record.title, record.place, record.dimension, record.fear, record.mechanism, record.task, genreProfiles[record.genre]?.name || "恐怖怪谈"].join(" ").toLowerCase())}"><div class="library-image"><img src="${esc(record.sceneUrl || record.image)}" alt="${esc(record.place)}场景" loading="lazy" /><span class="tag ${kind === "preset" ? "" : "wine"}">${esc(genreProfiles[record.genre]?.name || "恐怖怪谈")} · ${esc(record.place)} · ${kindLabel[kind]}</span></div><div class="library-content"><small class="case-id">${esc(record.id)} / RECORD</small><h2>${esc(record.title)}</h2><p>${esc(record.intro)}</p><div class="library-card-foot"><small>${kindNote[kind]} · ${esc(difficultyDisplayLabel(record))}</small><span class="library-actions"><button class="small-link play-quick" type="button" data-quick-play="${esc(record.id)}" data-case-key="${esc(caseKey || "")}">试玩</button><button class="small-link" type="button" data-open="${esc(record.id)}" data-case-key="${esc(caseKey || "")}">打开档案</button>${kind === "cloud" ? `<button class="small-link danger" type="button" data-delete-case="${esc(caseKey)}">删除</button>` : ""}</span></div></div></article>`
      )
      .join("")}</div><div class="empty-search" id="empty-search">没有找到匹配的档案。试试其他标题、题材或关键词。</div>`;
}

export const indexEntries = [
  ["时间与因果", "pulse", "事件按固定间隔重置，收益会在未来某个时刻产生回声。", "用生产记录和账本，追踪被挪走的那一段时间。", { genre: "horror", dimension: "时间夹层", style: "中式恐怖", fear: "时间与因果", place: "旧钟楼" }],
  ["记忆与身份", "file", "人物逐渐忘记事实、关系，或开始拥有彼此矛盾的身份。", "把证据留在人物之外：旧物、照片、签名和习惯。", { genre: "horror", dimension: "梦境层", style: "日式怪谈", fear: "记忆与身份", place: "旧校区" }],
  ["空间与方向", "layers", "路线、边界与地图彼此不一致，熟悉的房间也可能增加。", "观察物资流向与地形变化，寻找稳定的参照物。", { genre: "horror", dimension: "镜像层", style: "无限流", fear: "空间与方向", place: "无尽回廊" }],
  ["生态与生物", "seed", "土壤、植物、动物与天气组成一套持续变化的异常循环。", "找出生态依赖关系，判断谁在维持平衡。", { genre: "horror", dimension: "异界层", style: "克苏鲁", fear: "生态与生物", place: "荒废温室" }],
  ["经济与交易", "market", "商品交换会改变记忆、身份或参与者未来的经历。", "核对每一份账目，找到交易价格背后的真实成本。", { genre: "horror", dimension: "规则层", style: "中式恐怖", fear: "经济与交易", place: "午夜鬼市" }],
  ["社会与制度", "book", "所有人都在遵守一套荒诞却自洽的共同制度。", "先弄清利益如何分配，再决定是维持还是打破秩序。", { genre: "horror", dimension: "规则层", style: "无限流", fear: "社会与制度", place: "封闭社区" }],
  ["信仰与仪式", "moon", "仪式既是当地人的日常，也可能是异常得以延续的条件。", "分辨仪式的象征含义与它实际改变的东西。", { genre: "horror", dimension: "现实层", style: "中式恐怖", fear: "信仰与仪式", place: "红灯老宅" }],
  ["认知与现实", "eye", "同一处现场被不同的人描述成互不相容的版本。", "寻找多个叙述之间仍然稳定的共同细节。", { genre: "horror", dimension: "镜像层", style: "克苏鲁", fear: "认知与现实", place: "雾中医院" }],
  ["武道试炼与气血压制", "pulse", "高压实战考核叠加气血阈值规则，越界强冲会引发经脉反噬。", "观察对手起手势与场域刻度，卡在临界点前完成破局。", { genre: "urban_martial", dimension: "武道秘境", style: "热血竞技", fear: "气血与极限压迫", place: "第七号训练场" }],
  ["都市暗战与异能契约", "layers", "表面是现代都市日常，暗处由武馆、财团与黑市契约维持秩序。", "从交易凭证与监控死角入手，利用势力制衡换取出路。", { genre: "urban_martial", dimension: "现代都市", style: "城市暗战", fear: "组织势力博弈", place: "霓虹地下交易场" }],
  ["宗门试炼与心魔因果", "moon", "功法运转与门规戒律紧扣因果，一步贪功便会引动心魔反噬。", "先辨明师门规矩与灵气脉络，再决定顺势破境还是藏锋守拙。", { genre: "cultivation", dimension: "宗门洞天", style: "古典仙侠", fear: "心魔与大道因果", place: "云海试剑台" }],
  ["上古遗境与阵法残篇", "seed", "残破古阵仍在按上古节律运转，灵脉潮汐决定生门与死门。", "对照碑文残缺与器物共鸣，避开杀阵锋芒夺取传承。", { genre: "cultivation", dimension: "上古遗境", style: "东方玄幻", fear: "灵脉异变与古阵", place: "断碑古遗迹" }],
];

export function rulesView() {
  const genreBadge = { horror: "恐怖怪谈", urban_martial: "都市高武", cultivation: "修仙玄幻" };
  return `${heading("INDEX · 03", "副本图鉴与灵感库", "挑一条感兴趣的机制，一键带入工作台预填题材、维度与风格，直接生成新副本。", `<div class="record-count"><small>机制分类</small><strong>${String(indexEntries.length).padStart(2, "0")} / INDEX</strong></div>`)}
    <div class="index-grid">${indexEntries.map(([name, glyph, desc, example, preset], index) => `<article class="index-card"><div class="index-card-top"><span class="index-glyph">${icon(glyph)}</span><code>${String(index + 1).padStart(2, "0")} · ${genreBadge[preset.genre] || "通用"}</code></div><h2>${name}</h2><p>${desc}</p><span class="index-example">${example}</span><div class="index-card-foot"><button class="small-link use-mechanism" type="button" data-use-index="${index}">用此机制生成 →</button></div></article>`).join("")}</div>
    <section class="matrix-band"><div><h2>差异化组合</h2><p>搭配场景、任务与题材核心，避开重复路径。</p></div><div class="matrix-chips"><span>恐怖怪谈：现实 / 镜像 / 梦境 / 规则</span><span>都市高武：现代都市 / 武道秘境</span><span>修仙玄幻：凡俗界 / 宗门洞天 / 上古遗境</span><span>叙事：账本 / 契约 / 碑文 / 试炼</span></div></section>`;
}

export function guideView() {
  const steps = [
    ["01", "异常世界观", "这个地方发生了什么不符合常理的现象？让异常有范围、规律和可观察的迹象。"],
    ["02", "普通生活目标", "主角为什么来到这里？找种子、修设施、雇工匠，都能让人自然进入异常。"],
    ["03", "地方运行规则", "居民如何生活，资源如何流通，他们相信什么？当地人的日常越可信，异样越清晰。"],
    ["04", "规则与运行机制", "什么能做，什么不能做？行动会造成什么变化？线索应允许推理，而非只靠猜测。"],
    ["05", "隐藏真相与选择", "真相解释现象，也留下新的疑问。让完成目标需要付出某种可感知的代价。"],
    ["06", "副本遗产", "资源、技术、人物、知识或异常都可能被带回基地，并持续影响之后的故事。"],
  ];
  return `${heading("FIELD GUIDE · 04", "副本设计手册", "好副本不是角色、地点和规则的拼盘，而是一套能运行的世界机制。让行动目标牵出冲突，再让每次收获留下余波。", `<div class="record-count"><small>设计框架</small><strong>06 / PARTS</strong></div>`)}
    <div class="guide-layout"><section class="guide-main"><p class="eyebrow"><span class="eyebrow-rule"></span>THE CASE STRUCTURE</p><h2>一份副本，六个相互咬合的部分</h2><p class="guide-intro">副本生成前先核对每一项：异常如何发生、人物如何生活、主角如何行动，以及代价将怎样回到主世界。</p><div class="design-steps">${steps.map(([number, title, text]) => `<article class="design-step"><span class="design-step-num">${number}</span><div><h3>${title}</h3><p>${text}</p></div></article>`).join("")}</div></section>
    <aside class="guide-aside"><p class="guide-aside-label">DESIGN PRINCIPLES</p><div class="principle"><strong>恐怖要有运行逻辑</strong><p>异常的行为规律、影响范围与后果应彼此一致。不要为了吓人随意改写规则。</p></div><div class="principle"><strong>发展必须带来代价</strong><p>基地得到资源、技术和人口的同时，也可能接纳污染、契约或未完成的因果。</p></div><div class="principle"><strong>留下一部分未知</strong><p>解释现象不等于解释世界。让线索闭合，让源头仍有可以追问的地方。</p></div><blockquote class="guide-quote">在连土地、粮食、时间和记忆都不可信的世界里，人能不能重新建立家园？</blockquote></aside></div>`;
}

export function modelView() {
  const live = appState.serviceState.ready === true;
  const statusText = appState.serviceState.ready === null ? "检测中" : live ? "已接入" : "演示模式";
  const tagClass = live ? "tag wine" : "tag";
  const stateTitle = live ? "生成服务已接入" : "当前是演示模式，生成服务未配置";
  const stateBody = live
    ? `工作台会真实调用服务端 /api/generate，由服务端使用环境变量里的密钥请求模型 <strong>${esc(appState.serviceState.model || "已配置")}</strong>。浏览器从头到尾拿不到密钥。`
    : "工作台中的「开始生成」会回退到预设样例，不会调用任何模型。要接入真实生成，在服务器上配置 LLM_KEY / LLM_BASE_URL / LLM_MODEL 后重启服务。";

  return `${heading("CONNECTION · 05", "模型配置", "模型请求由服务端代理，密钥只存在服务器环境变量里，不进入浏览器、不进入仓库。", `<div class="record-count"><small>当前状态</small><strong>${statusText}</strong></div>`)}
    <div class="settings-grid"><section class="settings-card"><div class="settings-card-head"><h2>生成服务</h2><span class="${tagClass}">${live ? "已接入模型" : "前端演示"}</span></div><div class="settings-card-body"><div class="connection-state"><span class="state-glyph">${icon("pulse")}</span><div><strong>${stateTitle}</strong><p>${stateBody}</p></div></div><form class="settings-form" id="settings-form"><div class="field-block"><label class="field-label" for="provider-select">接口类型</label><div class="select-wrap"><select class="select-control" id="provider-select"><option>OpenAI 兼容接口</option><option>自定义服务端 API</option></select></div></div><div class="field-block"><label class="field-label" for="model-name">模型标识（只读，来自服务端）</label><input class="control" id="model-name" value="${esc(appState.serviceState.model || "")}" placeholder="由服务端 LLM_MODEL 决定" readonly autocomplete="off" /></div><div class="field-block"><label class="field-label" for="endpoint-url">生成接口</label><input class="control" id="endpoint-url" value="/api/generate" readonly autocomplete="url" /></div><button class="plain-button save-static" type="submit">${icon("refresh")}重新检测服务</button></form><div class="notice-box"><strong>安全边界：</strong>不要把 API Key 写进 HTML、JavaScript、浏览器存储或公开仓库。它只应由服务端环境变量读取，前端只调用受控接口。</div></div></section>
    <aside class="settings-card settings-aside"><div class="settings-card-head"><h2>一次生成的完整链路</h2></div><div class="settings-card-body"><ul class="check-list"><li><span class="check-mark">01</span><span>提交维度、难度、地点、恐怖来源与目标</span><span class="setting-value">INPUT</span></li><li><span class="check-mark">02</span><span>服务端按维度与难度组装提示词并调用模型</span><span class="setting-value">SERVER</span></li><li><span class="check-mark">03</span><span>结构化返回规则、真相、选择、收益、代价与结局</span><span class="setting-value">JSON</span></li><li><span class="check-mark">04</span><span>逐字段校验，不合格自动重试一次</span><span class="setting-value">VERIFY</span></li><li><span class="check-mark">05</span><span>在工作台预览、收藏或复制档案</span><span class="setting-value">REVIEW</span></li></ul><div class="notice-box">校验会拦下三类问题：字段缺失或过短、规则条数不对、以及「把一条规则取反当第二条」这种无解写法。</div></div></aside></div>`;
}

/**
 * 账号页：未登录给登录/注册，登录后给账号信息和退出。
 *
 * 为什么不用弹窗：注册要填三项、还要给校验错误留位置，
 * 弹窗在手机上容易被键盘顶掉。单独一个视图最稳。
 */
export function accountView() {
  const user = appState.account.user;

  if (user) {
    const localCount = readStore(SAVED_KEY).length;
    const historyCount = readHistory().length;
    return `${heading("ACCOUNT · 06", "我的账号", "副本按账号隔离保存在服务端，换设备登录后仍能看到。", `<div class="record-count"><small>状态</small><strong>已登录</strong></div>`)}
      <div class="settings-grid">
        <section class="settings-card">
          <div class="settings-card-head"><h2>${esc(user.displayName || user.username)}</h2><span class="tag wine">云端档案</span></div>
          <div class="settings-card-body">
            <ul class="account-facts">
              <li><span>用户名</span><strong>${esc(user.username)}</strong></li>
              ${user.email ? `<li><span>邮箱</span><strong>${esc(user.email)}</strong></li>` : ""}
              <li><span>云端副本</span><strong>${appState.cloudCases.length} 份</strong></li>
              <li><span>本机收藏 / 历史</span><strong>${localCount} / ${historyCount} 份</strong></li>
            </ul>
            <div class="notice-box">云端副本只有你能看到。同一台设备上的收藏与历史仍存在浏览器里，不会因为登录而上传。</div>
            <div class="account-actions">
              <button class="plain-button" type="button" data-action="refresh-cloud">${icon("refresh")}刷新云端副本</button>
              <button class="plain-button" type="button" data-action="logout">${icon("lock")}退出登录</button>
            </div>
          </div>
        </section>
        <section class="settings-card">
          <div class="settings-card-head"><h2>创作与游玩</h2><span class="tag">总览</span></div>
          <div class="settings-card-body">
            <div class="overview-grid" id="account-overview"><p class="overview-loading">正在统计…</p></div>
            <div class="notice-box">数字来自你在服务端保存的副本与对局，换设备登录也能看到。</div>
          </div>
        </section>
        <section class="settings-card">
          <div class="settings-card-head"><h2>数据与账号</h2><span class="tag">可带走 · 可删除</span></div>
          <div class="settings-card-body">
            <div class="account-actions">
              <button class="plain-button" type="button" data-action="export-all">${icon("file")}导出全部数据</button>
              <button class="plain-button" type="button" data-action="import-data">${icon("seed")}导入数据</button>
              <input type="file" id="import-file" accept="application/json,.json" hidden />
              <button class="plain-button danger" type="button" data-action="ask-delete">${icon("lock")}注销账号</button>
            </div>
            <div class="notice-box">导出的是一份 JSON，包含你的副本、对局、配图与分享记录。注销会删除全部内容，无法恢复。</div>
            <form class="settings-form" id="delete-form" hidden autocomplete="off">
              <p class="delete-warn">注销会永久删除这个账号下的所有副本、对局与配图，不能撤回。</p>
              <div class="delete-impact" id="delete-impact" hidden></div>
              <button class="plain-button" type="button" data-action="export-before-delete" hidden id="export-before-delete">${icon("file")}先导出再注销</button>
              <div class="field-block"><label class="field-label delete-confirm-label" for="delete-confirm">输入用户名 <strong>${esc(user.username)}</strong> 以确认</label><input class="control" id="delete-confirm" maxlength="40" placeholder="${esc(user.username)}" /></div>
              <div class="field-block"><label class="field-label" for="delete-password">当前密码</label><input class="control" id="delete-password" type="password" autocomplete="current-password" /></div>
              <p class="auth-error" id="delete-error" role="alert" hidden></p>
              <div class="account-actions">
                <button class="button-primary danger-solid" type="submit" id="delete-submit">确认注销</button>
                <button class="plain-button" type="button" data-action="cancel-delete">取消</button>
              </div>
            </form>
          </div>
        </section>
        <section class="settings-card">
          <div class="settings-card-head"><h2>修改密码</h2><span class="tag">${user.hasPassword ? "本地密码" : "linux.do 登录"}</span></div>
          <div class="settings-card-body">
            ${
              user.hasPassword
                ? `<form class="settings-form" id="password-form" autocomplete="off">
              <div class="field-block"><label class="field-label" for="pw-current">当前密码</label><input class="control" id="pw-current" type="password" autocomplete="current-password" required /></div>
              <div class="field-block"><label class="field-label" for="pw-next">新密码<span class="auth-hint">至少 8 位</span></label><input class="control" id="pw-next" type="password" autocomplete="new-password" required minlength="8" /></div>
              <div class="field-block"><label class="field-label" for="pw-confirm">再输一次</label><input class="control" id="pw-confirm" type="password" autocomplete="new-password" required minlength="8" /></div>
              <p class="auth-error" id="pw-error" role="alert" hidden></p>
              <button class="button-primary auth-submit" type="submit" id="pw-submit">保存新密码</button>
              <div class="notice-box">改完密码后，其它设备上的登录会失效，这台设备保持登录。忘记密码用下面的恢复码，不用再找管理员。</div>
            </form>`
                : `<div class="notice-box">这个账号是用 linux.do 登录的，没有本地密码，不需要（也不能）在这里改。<br />要设本地密码，请先用同一个邮箱注册一个本地账号再绑定。</div>`
            }
          </div>
        </section>
        ${
          user.hasPassword
            ? `<section class="settings-card">
          <div class="settings-card-head"><h2>恢复码</h2><span class="tag">忘了密码的自救</span></div>
          <div class="settings-card-body">
            <div class="notice-box">这里没有邮箱找回。生成一枚恢复码抄下来收好：忘记密码时在登录页用它重设。<b>只显示这一次</b>，用过就作废，重新生成会顶掉旧的。</div>
            <div class="account-actions">
              <button class="plain-button" type="button" data-action="issue-recovery">${icon("lock")}生成恢复码</button>
            </div>
            <div class="recovery-result" id="recovery-result" hidden>
              <p class="recovery-hint">抄下来，关掉这个页面就看不到了：</p>
              <code class="recovery-code" id="recovery-code"></code>
            </div>
            <p class="auth-error" id="recovery-error" role="alert" hidden></p>
          </div>
        </section>`
            : ""
        }
        <aside class="settings-card settings-aside">
          <div class="settings-card-head"><h2>数据归属</h2></div>
          <div class="settings-card-body">
            <ul class="check-list">
              <li><span class="check-mark">01</span><span>你在工作台生成的副本会存到你的账号下</span><span class="setting-value">CLOUD</span></li>
              <li><span class="check-mark">02</span><span>配图由服务端生成，只有本人能取</span><span class="setting-value">PRIVATE</span></li>
              <li><span class="check-mark">03</span><span>其他账号既看不到也删不掉你的副本</span><span class="setting-value">ISOLATED</span></li>
            </ul>
          </div>
        </aside>
      </div>`;
  }

  const linuxdo = appState.account.linuxdo
    ? `<a class="button-secondary oauth-button" href="/auth/linuxdo">${icon("moon")}用 linux.do 登录</a>`
    : `<div class="notice-box">linux.do 登录未配置。要启用需要在服务器上设置 LINUXDO_CLIENT_ID / LINUXDO_CLIENT_SECRET / LINUXDO_REDIRECT_URL。</div>`;

  return `${heading("ACCOUNT · 06", "登录 / 注册", "登录后副本按账号保存在服务端；不登录也能生成，只是收藏与历史留在本浏览器。", `<div class="record-count"><small>状态</small><strong>未登录</strong></div>`)}
    <div class="settings-grid">
      <section class="settings-card">
        <div class="settings-card-head"><h2>账号</h2><span class="tag">邮箱 + 密码</span></div>
        <div class="settings-card-body">
          <div class="auth-tabs" role="tablist">
            <button class="auth-tab is-active" type="button" role="tab" data-auth-tab="login" aria-selected="true">登录</button>
            <button class="auth-tab" type="button" role="tab" data-auth-tab="register" aria-selected="false">注册</button>
          </div>
          <form class="settings-form" id="auth-form" autocomplete="on">
            <div class="field-block">
              <label class="field-label" for="auth-username">用户名<span class="auth-hint" id="auth-username-hint"></span></label>
              <input class="control" id="auth-username" name="username" autocomplete="username" required minlength="3" maxlength="24" placeholder="3-24 个字符，可中文" />
            </div>
            <div class="field-block" id="auth-email-block" hidden>
              <label class="field-label" for="auth-email">邮箱<span class="auth-hint">（可选，仅作标识）</span></label>
              <input class="control" id="auth-email" name="email" type="email" autocomplete="email" placeholder="you@example.com" />
            </div>
            <div class="field-block">
              <label class="field-label" for="auth-password">密码</label>
              <input class="control" id="auth-password" name="password" type="password" autocomplete="current-password" required minlength="8" placeholder="至少 8 位" />
            </div>
            <p class="auth-error" id="auth-error" role="alert" hidden></p>
            <button class="button-primary auth-submit" type="submit" id="auth-submit">登录</button>
          </form>
          <button class="auth-link" type="button" data-action="toggle-recover">忘记密码？用恢复码重设</button>
          <form class="settings-form" id="recover-form" hidden autocomplete="off">
            <div class="field-block">
              <label class="field-label" for="recover-username">用户名</label>
              <input class="control" id="recover-username" name="username" autocomplete="username" required />
            </div>
            <div class="field-block">
              <label class="field-label" for="recover-code">恢复码<span class="auth-hint">在账号页生成，形如 XXXX-XXXX-XXXX-XXXX</span></label>
              <input class="control" id="recover-code" name="code" autocomplete="off" required placeholder="XXXX-XXXX-XXXX-XXXX" />
            </div>
            <div class="field-block">
              <label class="field-label" for="recover-password">新密码<span class="auth-hint">至少 8 位</span></label>
              <input class="control" id="recover-password" name="newPassword" type="password" autocomplete="new-password" required minlength="8" />
            </div>
            <p class="auth-error" id="recover-error" role="alert" hidden></p>
            <button class="button-primary auth-submit" type="submit" id="recover-submit">重设密码</button>
            <div class="notice-box">恢复码用过一次就作废，其它设备上的登录会被踢下线。没生成过恢复码的账号，只能由管理员在服务器上重置。</div>
          </form>
          <div class="auth-divider"><span>或</span></div>
          ${linuxdo}
        </div>
      </section>
      <aside class="settings-card settings-aside">
        <div class="settings-card-head"><h2>登录后有什么不同</h2></div>
        <div class="settings-card-body">
          <ul class="check-list">
            <li><span class="check-mark">01</span><span>生成的副本存到服务端，按账号隔离</span><span class="setting-value">CLOUD</span></li>
            <li><span class="check-mark">02</span><span>可以为副本生成场景图与角色图</span><span class="setting-value">ART</span></li>
            <li><span class="check-mark">03</span><span>换设备登录仍能看到自己的档案</span><span class="setting-value">SYNC</span></li>
          </ul>
          <div class="notice-box">密码用 scrypt 加盐哈希后存库，会话是 HttpOnly cookie。浏览器里不保存任何明文凭据。</div>
        </div>
      </aside>
    </div>`;
}
