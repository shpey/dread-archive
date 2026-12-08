/**
 * creator-studio.js —— 创作输出工作室
 */
import { appState } from "./state.js";
import { icon } from "./dom.js";
import { api } from "./account.js";
import { esc, showToast } from "./markup.js";
import { downloadText } from "./export.js";

appState.creatorExportMod = null;

/** 打开「创作输出」预览弹窗：支持网文章节细纲 / TRPG 主持人手卡 / 云章创作包 JSON 实时预览、复制与下载 */
export async function openCreatorStudio() {
  const record = appState.currentRecord;
  if (!record) return;
  if (document.querySelector("#creator-mask")) return;

  try {
    if (!appState.creatorExportMod) appState.creatorExportMod = await import("/creator-export.mjs");
  } catch {
    showToast("创作输出模块加载失败，请刷新重试。");
    return;
  }

  const artMap = {};
  if (appState.currentCaseKey) {
    try {
      const res = await api(`/api/cases/${encodeURIComponent(appState.currentCaseKey)}/images`);
      for (const item of res.data?.images || []) {
        if (item.status === "ready") artMap[item.target] = `${window.location.origin}/media/${appState.currentCaseKey}/${item.target}`;
      }
    } catch {
      /* ignore */
    }
  }

  let seriesRecords = [];
  if (appState.currentCaseKey) {
    try {
      const sRes = await api(`/api/cases/${encodeURIComponent(appState.currentCaseKey)}/series?full=1`);
      const items = (sRes.data?.series || []).map((x) => x.record).filter(Boolean);
      if (items.length > 1) seriesRecords = items;
    } catch {
      /* ignore */
    }
  }

  let activeKind = "novel-outline";
  let scope = "single";
  const currentOut = () =>
    scope === "series" && seriesRecords.length > 1
      ? appState.creatorExportMod.buildSeriesCreatorExport(activeKind, seriesRecords, artMap)
      : appState.creatorExportMod.buildCreatorExport(activeKind, record, artMap);

  const mask = document.createElement("div");
  mask.id = "creator-mask";
  mask.className = "welcome-mask";
  mask.setAttribute("role", "dialog");
  mask.setAttribute("aria-modal", "true");
  mask.setAttribute("aria-label", "创作输出工坊");

  const renderModal = () => {
    const out = currentOut();
    mask.innerHTML = `<section class="creator-modal">
      <header class="creator-head">
        <div>
          <p class="eyebrow"><span class="eyebrow-rule"></span>CREATOR STUDIO</p>
          <h2>创作输出 · ${esc(record.title || "当前副本")}</h2>
        </div>
        <button class="icon-button quiet" type="button" data-creator-close aria-label="关闭">✕</button>
      </header>
      <div class="creator-tabs" role="tablist">
        <button class="choice-chip ${activeKind === "novel-outline" ? "is-active" : ""}" type="button" role="tab" aria-selected="${activeKind === "novel-outline"}" data-creator-tab="novel-outline">网文章节细纲 (.md)</button>
        <button class="choice-chip ${activeKind === "trpg-handout" ? "is-active" : ""}" type="button" role="tab" aria-selected="${activeKind === "trpg-handout"}" data-creator-tab="trpg-handout">TRPG 主持人手卡 (.md)</button>
        <button class="choice-chip ${activeKind === "yuncai-pack" ? "is-active" : ""}" type="button" role="tab" aria-selected="${activeKind === "yuncai-pack"}" data-creator-tab="yuncai-pack">云章创作包 (.json)</button>
        ${seriesRecords.length > 1 ? `<button class="choice-chip ${scope === "series" ? "is-active" : ""}" type="button" data-creator-scope>${scope === "series" ? `整条系列（共 ${seriesRecords.length} 部）` : `切换为整条系列（${seriesRecords.length} 部）`}</button>` : ""}
      </div>
      <pre class="creator-preview" tabindex="0">${esc(out.content)}</pre>
      <footer class="creator-foot">
        <small>文件名：${esc(out.filename)} · 零等待本地转化</small>
        <div class="creator-actions">
          <button class="plain-button" type="button" data-creator-copy>${icon("file")}一键复制</button>
          <button class="button-secondary" type="button" data-creator-download>${icon("download")}下载文件</button>
          <button class="plain-button" type="button" data-creator-close>关闭</button>
        </div>
      </footer>
    </section>`;
  };

  const close = () => {
    document.removeEventListener("keydown", onKey);
    mask.remove();
  };
  const onKey = (e) => {
    if (e.key === "Escape") close();
  };

  mask.addEventListener("click", async (event) => {
    if (event.target === mask || event.target.closest("[data-creator-close]")) {
      close();
      return;
    }
    const tab = event.target.closest("[data-creator-tab]");
    if (tab) {
      activeKind = tab.dataset.creatorTab || "novel-outline";
      renderModal();
      return;
    }
    if (event.target.closest("[data-creator-scope]")) {
      scope = scope === "series" ? "single" : "series";
      renderModal();
      return;
    }
    if (event.target.closest("[data-creator-copy]")) {
      const out = currentOut();
      try {
        await navigator.clipboard.writeText(out.content);
        showToast(`已复制${out.label}。`);
      } catch {
        showToast("复制失败，请手动选中预览区内容复制。");
      }
      return;
    }
    if (event.target.closest("[data-creator-download]")) {
      const out = currentOut();
      downloadText(out.content, out.filename, out.mime);
      showToast(`已导出 ${out.filename}`);
    }
  });

  renderModal();
  document.body.appendChild(mask);
  document.addEventListener("keydown", onKey);
}
