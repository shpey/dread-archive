/**
 * casebook.js —— 我的副本页交互
 */
import { appState } from "./state.js";
import { genreProfiles, settingsFromRecord } from "./samples.js";
import { ensureCaseAuditor } from "./service-config.js";
import { api, syncCloudCases } from "./account.js";
import { loadSeriesChain } from "./play-record.js";
import { startPlay } from "./play.js";
import { loadCaseImages } from "./art.js";
import { esc, showToast } from "./markup.js";
import { libraryRecords } from "./views.js";
import { renderView } from "./render.js";

export function bindCasebook() {
  // 删除云端副本：后端早就有 DELETE 接口，界面一直没接，导致档案只能进不能删
  document.querySelectorAll("[data-delete-case]").forEach((button) =>
    button.addEventListener("click", async (event) => {
      event.stopPropagation();
      const caseKey = button.dataset.deleteCase;
      const card = button.closest(".library-card");
      const title = card?.querySelector("h2")?.textContent || "这份副本";
      if (!window.confirm(`确定删除「${title}」？附带的配图也会一起删除，无法恢复。如果它在系列中间，后面的续作会自动接到上一层。`)) return;

      button.disabled = true;
      button.textContent = "删除中…";
      try {
        const res = await api(`/api/cases/${encodeURIComponent(caseKey)}`, { method: "DELETE" });
        if (res.data?.ok) {
          await syncCloudCases();
          showToast("已删除。");
          renderView("cases");
        } else {
          button.disabled = false;
          button.textContent = "删除";
          showToast("删除失败，请重试。");
        }
      } catch {
        button.disabled = false;
        button.textContent = "删除";
        showToast("网络异常，删除失败。");
      }
    })
  );
  document.querySelectorAll("[data-casebook-tab]").forEach((btn) =>
    btn.addEventListener("click", () => {
      appState.casebookTab = btn.dataset.casebookTab || "cases";
      renderView("cases");
    })
  );
  if (appState.casebookTab === "vault") {
    ensureCaseAuditor()
      .then((mod) => {
        const host = document.querySelector("#world-vault-host");
        if (!host) return;
        const vault = mod.extractWorldVault(libraryRecords());
        const gName = (g) => genreProfiles[g]?.name || "恐怖怪谈";
        const section = (title, items, kind) => `<div class="vault-group"><h3>${title} <span>${items.length}</span></h3><div class="vault-grid">${
          items.length
            ? items
                .slice(0, 12)
                .map(
                  (it) => `<article class="vault-card"><div class="vault-card-top"><strong>${esc(it.name)}</strong><small>${esc(gName(it.genre))}</small></div><p>${esc(it.note || it.form || it.mechanism || it.cost || "")}</p><div class="vault-card-foot"><span>出自《${esc(it.fromTitle)}》</span><button class="small-link use-mechanism" type="button" data-inherit-kind="${kind}" data-inherit-name="${esc(it.name)}" data-inherit-genre="${esc(it.genre)}" data-inherit-from="${esc(it.fromTitle)}">继承到新副本 →</button></div></article>`
                )
                .join("")
            : `<p class="vault-empty">暂无记录，生成副本后会自动沉淀到这里。</p>`
        }</div></div>`;
        host.innerHTML =
          section("地点与场景库", vault.places, "place") +
          section("角色与实体库", vault.entities, "entity") +
          section("核心规则机制库", vault.rules, "rule") +
          section("遗产与道具库", vault.artifacts, "artifact");
      })
      .catch(() => {});
  }
  const search = document.querySelector("#case-search");
  let activeGenre = "all";
  const applyCaseFilters = () => {
    const query = (search?.value || "").trim().toLowerCase();
    let visible = 0;
    document.querySelectorAll(".library-card").forEach((card) => {
      const matchText = !query || card.dataset.search.includes(query);
      const matchGenre = activeGenre === "all" || (card.dataset.genre || "horror") === activeGenre;
      const match = matchText && matchGenre;
      card.hidden = !match;
      if (match) visible += 1;
    });
    document.querySelector("#empty-search")?.classList.toggle("is-visible", visible === 0);
  };
  if (search) search.addEventListener("input", applyCaseFilters);
  document.querySelectorAll("[data-filter-genre]").forEach((btn) =>
    btn.addEventListener("click", () => {
      activeGenre = btn.dataset.filterGenre || "all";
      document.querySelectorAll("[data-filter-genre]").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-pressed", String(on));
      });
      applyCaseFilters();
    })
  );
  document.querySelectorAll("[data-quick-play]").forEach((button) =>
    button.addEventListener("click", () => {
      const target = libraryRecords().find((row) => row.record.id === button.dataset.quickPlay);
      const record = target?.record;
      if (!record) return;
      appState.currentRecord = structuredClone(record);
      appState.currentCaseKey = target.caseKey || null;
      appState.currentSettings = settingsFromRecord(record);
      appState.playRun = null;
      startPlay();
    })
  );
  document.querySelectorAll("[data-open]").forEach((button) => button.addEventListener("click", () => {
    // 必须从 libraryRecords() 里找：档案库现在有云端、收藏、生成历史、预设样例四种来源，
    // 只查 records + 收藏会让「生成历史」里的档案点不开（静默失败）。
    const target = libraryRecords().find((row) => row.record.id === button.dataset.open);
    const record = target?.record;
    if (record) {
      appState.currentRecord = structuredClone(record);
      // 云端副本带 caseKey：记下来，打开时把已经画好的图挂回去
      appState.currentCaseKey = target.caseKey || null;
      appState.currentSettings = settingsFromRecord(record);
      renderView("workbench");
      const labels = { preset: "已打开预设档案。", cloud: "已打开云端档案。", saved: "已打开收藏档案。", history: "已打开历史档案。" };
      showToast(labels[target.kind] || "已打开档案。");
      // 云端副本：把生成过的配图挂回去，不重新生成
      if (target.kind === "cloud" && target.caseKey) {
        loadCaseImages(target.caseKey);
        loadSeriesChain();
      }
    }
  }));
}
