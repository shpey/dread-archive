/**
 * playbook.js —— 战绩册与账号总览
 */
import { appState } from "./state.js";
import { api } from "./account.js";
import { esc, showToast } from "./markup.js";
import { downloadText, recordToText } from "./export.js";
import { renderView } from "./render.js";

/* ─────────────────────────────────────────── 战绩册 ─────────────────── */

appState.playbookData = null;

export function playbookView() {
  const data = appState.playbookData;
  if (!data) {
    return `<div class="playbook-shell"><p class="playbook-loading">正在整理你的战绩…</p></div>`;
  }
  const cases = data.cases || [];
  const daily = data.daily || { plays: 0, days: 0 };
  const series = data.series || [];

  /**
   * 我的系列。
   *
   * 战绩册原本是"一份副本一行"，但续作多了以后会变成一长串看不出关系。
   * 有系列就单独列一块：系列名用第一部标题，下面是顺序。
   */
  const seriesMarkup = series.length
    ? `<section class="playbook-series">
        <p class="eyebrow"><span class="eyebrow-rule"></span>SERIES</p>
        <h2>我的系列</h2>
        <div class="series-grid">
          ${series
            .map(
              (item) => `<article class="series-card${item.coverUrl ? " has-cover" : ""}" data-series-root="${esc(item.rootKey)}">
                ${item.coverUrl ? `<div class="series-card-cover"><img src="${esc(item.coverUrl)}" alt="" loading="lazy" /></div>` : ""}
                <div class="series-card-head">
                  <strong class="series-card-name">${esc(item.name || item.title)}</strong>
                  <span class="series-count">${item.count} 部</span>
                  <button class="series-rename" type="button" data-series-export="${esc(item.rootKey)}" title="把整个系列导成一个文件">导出</button>
                  <button class="series-rename" type="button" data-series-rename="${esc(item.rootKey)}" data-series-name="${esc(item.name || "")}" title="给系列起个名字">改名</button>
                </div>
                <ol class="series-card-list">
                  ${item.titles.map((t, i) => `<li><span>${String(i + 1).padStart(2, "0")}</span>${esc(t)}</li>`).join("")}
                </ol>
                <small class="series-card-foot">${esc(item.place || "")}</small>
              </article>`
            )
            .join("")}
        </div>
      </section>`
    : "";
  const rows = cases
    .map((item) => {
      const pct = item.endingsTotal ? Math.min(100, Math.round((item.endingsSeen / item.endingsTotal) * 100)) : 0;
      return `<article class="playbook-row" data-case="${esc(item.caseKey)}">
        <div class="playbook-main">
          <strong>${esc(item.title)}</strong>
          <small>${esc(item.place || "")}${item.place ? " · " : ""}${esc(item.difficulty)} · 最近 ${esc(String(item.lastAt || "").slice(5, 16).replace("T", " "))}</small>
        </div>
        <div class="playbook-stats">
          <span><b>${item.plays}</b> 局</span>
          <span>通关率 <b>${item.clearRate}%</b></span>
          <span>结局 <b>${item.endingsSeen}/${item.endingsTotal}</b></span>
        </div>
        <div class="playbook-bar" aria-hidden="true"><i style="width:${pct}%"></i></div>
      </article>`;
    })
    .join("");

  return `<div class="playbook-shell">
    <header class="playbook-head">
      <div>
        <p class="eyebrow"><span class="eyebrow-rule"></span>MY RECORDS</p>
        <h1>战绩册</h1>
        <p class="page-description">你玩过的副本、各自的通关率和结局收集进度。</p>
      </div>
      <div class="playbook-daily">
        <span class="playbook-daily-label">每日挑战</span>
        <strong>${daily.days || 0}</strong> 天 · <strong>${daily.plays || 0}</strong> 局
      </div>
    </header>
    ${seriesMarkup}
    ${
      cases.length
        ? `<div class="playbook-list">${rows}</div>`
        : `<div class="playbook-empty">
        <p>还没有试玩记录。</p>
        <p class="playbook-empty-hint">打开一份副本点「试玩」，或者去挑战今日副本——这里会自动记下每一局。</p>
        <button class="button-primary" type="button" data-nav="workbench">去挑一份副本</button>
      </div>`
    }
  </div>`;
}

export async function loadPlaybook() {
  try {
    const res = await api("/api/plays/summary");
    appState.playbookData = res.data?.ok ? res.data : { cases: [], daily: { plays: 0, days: 0 } };
  } catch {
    appState.playbookData = { cases: [], daily: { plays: 0, days: 0 } };
  }
  if (document.body.dataset.currentView === "playbook") renderView("playbook", { refetch: false });
}

/**
 * 账号总览：把"我在这站留下了什么"摊开。
 *
 * 六个数字，全是聚合值。不追求精确到每一次点击——
 * 要的是让人一眼看到自己积累了什么，所以只挑最能代表投入的几项。
 */
export async function loadAccountOverview() {
  const box = document.querySelector("#account-overview");
  if (!box) return;
  try {
    const res = await api("/api/account/summary");
    const o = res.data?.overview;
    if (!o) throw new Error("empty");
    const item = (label, value, unit) =>
      `<div class="overview-item"><strong>${value}</strong><span>${unit}</span><small>${label}</small></div>`;
    appState.accountOverviewData = o;
    box.innerHTML =
      item("云端副本", o.cases || 0, "份") +
      item("系列", o.series || 0, "个") +
      item("试玩", o.plays || 0, "局") +
      item("通关", o.clears || 0, "次") +
      item("收集结局", o.endings || 0, "个") +
      item("配图", o.images || 0, "张");
  } catch {
    box.innerHTML = `<p class="overview-loading">统计暂时取不到，稍后再试。</p>`;
  }
}

/**
 * 系列改名：就地编辑。
 *
 * 不用 window.prompt —— 部分浏览器/内嵌环境会直接拦掉，用户点了没反应。
 * 就地换成一个输入框，Enter 保存、Esc 取消，行为可预期也好测。
 */
document.addEventListener("click", async (event) => {
  /** 导出整个系列：一次拿到全部记录，拼成一份带目录的 Markdown */
  const exportBtn = event.target.closest("[data-series-export]");
  if (exportBtn) {
    if (exportBtn.dataset.busy === "1") return;
    exportBtn.dataset.busy = "1";
    try {
      const res = await api(`/api/cases/${encodeURIComponent(exportBtn.dataset.seriesExport)}/series?full=1`);
      const items = (res.data?.series || []).filter((item) => item.record);
      if (!items.length) {
        showToast("这个系列还没有可导出的内容。");
        return;
      }
      const name = items[0]?.seriesName || items[0]?.title || "系列";
      const lines = [`# ${name}`, `共 ${items.length} 部`, "", "## 目录", ""];
      items.forEach((item, i) => lines.push(`${i + 1}. ${item.title}`));
      lines.push("");
      items.forEach((item, i) => {
        lines.push("---", "");
        lines.push(`<!-- 第 ${i + 1} 部 / 共 ${items.length} 部 -->`, "");
        // 每部的标题降一级：整份文件只能有一个 H1（系列名）
        lines.push(recordToText(item.record).replace(/^# /, "## "));
        lines.push("");
      });
      downloadText(lines.join("\n"), `${name}.md`, "text/markdown;charset=utf-8");
      showToast(`已导出 ${items.length} 部。`);
    } catch {
      showToast("导出失败，请重试。");
    } finally {
      exportBtn.dataset.busy = "";
    }
    return;
  }

  const trigger = event.target.closest("[data-series-rename]");
  if (!trigger) return;
  const card = trigger.closest(".series-card");
  const nameEl = card?.querySelector(".series-card-name");
  if (!card || !nameEl || card.dataset.editing === "1") return;

  card.dataset.editing = "1";
  const original = nameEl.textContent;
  const wrap = document.createElement("span");
  wrap.className = "series-rename-form";
  wrap.innerHTML =
    `<input class="series-rename-input" maxlength="40" value="${esc(original)}" aria-label="系列名" />` +
    `<button type="button" data-series-save>保存</button>` +
    `<button type="button" data-series-cancel>取消</button>`;
  nameEl.replaceWith(wrap);
  const input = wrap.querySelector("input");
  input.focus();
  input.select();

  const cancel = () => {
    wrap.replaceWith(nameEl);
    card.dataset.editing = "";
  };

  wrap.querySelector("[data-series-cancel]").addEventListener("click", cancel);
  wrap.querySelector("[data-series-save]").addEventListener("click", async () => {
    const next = input.value.trim();
    try {
      const res = await api(`/api/cases/${encodeURIComponent(trigger.dataset.seriesRename)}/series`, {
        method: "PATCH",
        body: { name: next },
      });
      if (!res.data?.ok) throw new Error("failed");
      showToast(next ? "系列已改名。" : "已恢复默认名。");
      await loadPlaybook();
    } catch {
      showToast("改名失败，请重试。");
      cancel();
    }
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      wrap.querySelector("[data-series-save]").click();
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    }
  });
});
