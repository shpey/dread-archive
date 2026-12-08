/**
 * edit-sheet.js —— 副本编辑抽屉
 */
import { appState } from "./state.js";
import { ensureCaseAuditor } from "./service-config.js";
import { api, syncCloudCases } from "./account.js";
import { esc, showToast } from "./markup.js";
import { updatePreview } from "./workbench.js";

/* ─────────────────────────────────────────── 编辑已生成副本 ─────────── */

/**
 * 编辑抽屉。
 *
 * 只开放文字类字段：地点/维度/主题这些会改编号和封面的参数故意不给改，
 * 想换就重新生成一份（服务端也按白名单忽略）。
 */
export function editSheetMarkup(record) {
  const input = (id, label, value) =>
    `<label class="edit-field"><span>${label}</span><input class="control" id="edit-${id}" value="${esc(value)}" /></label>`;
  const area = (id, label, value, rows) =>
    `<label class="edit-field"><span>${label}</span><textarea class="control edit-area" id="edit-${id}" rows="${rows}">${esc(value)}</textarea></label>`;

  return `<section class="edit-sheet" id="edit-sheet" aria-label="编辑副本">
    <header class="edit-sheet-head">
      <strong>编辑副本</strong>
      <span>保存后会重新跑一遍校验，不合格会被拦下</span>
    </header>
    ${input("title", "标题", record.title)}
    ${area("intro", "简介", record.intro, 4)}
    ${input("task", "任务目标", record.task)}
    ${area("mechanism", "运行机制", record.mechanism, 4)}
    ${area("truth", "隐藏真相", record.truth, 4)}
    ${area("rules", "入场规则（一行一条）", (record.rules || []).join("\n"), 6)}
    ${input("reward", "副本遗产", record.reward)}
    ${input("cost", "副本代价", record.cost)}
    <p class="edit-error" id="edit-error" role="alert" hidden></p>
    <div class="edit-actions">
      <button class="button-primary" type="button" data-action="save-edit">保存修改</button>
      <button class="plain-button" type="button" data-action="cancel-edit">取消</button>
    </div>
  </section>`;
}

export function openEditSheet() {
  const panel = document.querySelector("#case-preview");
  if (!panel) return;
  if (document.querySelector("#edit-sheet")) return;

  // 插在工具栏后面（面板顶部），而不是追加到最底部 ——
  // 预览面板是吸顶可滚动的，放底部要滚很久才看得到（实测）。
  const anchor = panel.querySelector(".preview-toolbar") || panel.firstElementChild;
  if (anchor) anchor.insertAdjacentHTML("afterend", editSheetMarkup(appState.currentRecord));
  else panel.insertAdjacentHTML("afterbegin", editSheetMarkup(appState.currentRecord));

  const sheet = document.querySelector("#edit-sheet");

  // 抽屉是点开后才插进 DOM 的，bindWorkbench 早就跑过了，
  // 所以这里必须自己绑一次，否则按钮点了没反应（实测踩到）。
  sheet?.querySelector('[data-action="save-edit"]')?.addEventListener("click", saveEdit);
  sheet?.querySelector('[data-action="cancel-edit"]')?.addEventListener("click", closeEditSheet);

  panel.scrollTop = 0;
  sheet?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  document.querySelector("#edit-title")?.focus();
}

export function closeEditSheet() {
  document.querySelector("#edit-sheet")?.remove();
  // 抽屉关掉后焦点回到「编辑」按钮，不然键盘用户会掉回 body
  document.querySelector('[data-action="edit"]')?.focus();
}

export async function saveEdit() {
  const sheet = document.querySelector("#edit-sheet");
  if (!sheet || !appState.currentCaseKey) {
    showToast("这份副本还没存到账号里，没法编辑。");
    return;
  }
  const value = (id) => document.querySelector(`#edit-${id}`)?.value ?? "";
  const patch = {
    title: value("title").trim(),
    intro: value("intro").trim(),
    task: value("task").trim(),
    mechanism: value("mechanism").trim(),
    truth: value("truth").trim(),
    reward: value("reward").trim(),
    cost: value("cost").trim(),
    rules: value("rules")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  };

  const button = sheet.querySelector('[data-action="save-edit"]');
  const error = document.querySelector("#edit-error");
  if (error) error.hidden = true;
  if (button) {
    button.disabled = true;
    button.textContent = "保存中…";
  }

  try {
    const res = await api(`/api/cases/${encodeURIComponent(appState.currentCaseKey)}`, { method: "PATCH", body: patch });
    if (!res.data?.ok) {
      if (error) {
        error.textContent = res.data?.message || "保存失败";
        error.hidden = false;
      }
      return;
    }
    appState.currentRecord = res.data.record;
    closeEditSheet();
    updatePreview(appState.currentRecord);
    syncCloudCases().catch(() => {});
    try {
      const [auditor, engine] = await Promise.all([
        ensureCaseAuditor(),
        appState.playEngine ? Promise.resolve(appState.playEngine) : import("/play-engine.mjs").then((m) => (appState.playEngine = m)),
      ]);
      const report = auditor.auditCaseRecord(appState.currentRecord, engine);
      showToast(
        report.issues.length
          ? `已保存修改（质量 ${report.score} 分 · 提醒：${report.issues[0]}）`
          : `已保存修改 · 联动检查通过（质量 ${report.grade} / ${report.score} 分）。`
      );
    } catch {
      showToast("已保存修改。");
    }
  } catch {
    if (error) {
      error.textContent = "网络异常，未保存";
      error.hidden = false;
    }
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "保存修改";
    }
  }
}
