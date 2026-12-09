/**
 * account-danger.js —— 账号危险区：导出、注销、导入
 */
import { appState } from "./state.js";
import { api, syncCloudCases } from "./account.js";
import { loadAccountOverview } from "./playbook.js";
import { showToast } from "./markup.js";
import { downloadText } from "./export.js";

/**
 * 账号页的两个危险/重要动作。
 *
 * 注销是不可逆的，所以：
 *   1. 要点「注销账号」先展开表单（防误触）
 *   2. 要完整输入用户名
 *   3. 有本地密码的账号还要验密码
 * 三重确认听起来多，但这一个动作之后什么都没了。
 */

/**
 * 注销前把后果说清楚。
 *
 * "无法恢复"太抽象——用户不知道自己到底会失去几份副本。
 * 这里用总览数字拼一句具体的话，并在有内容时把「先导出再注销」的按钮亮出来。
 * 不做阻断：用户想删就该能删，只是让他知道自己删的是什么。
 */
export function renderDeleteImpact() {
  const box = document.querySelector("#delete-impact");
  const btn = document.querySelector("#export-before-delete");
  const o = appState.accountOverviewData;
  if (!box) return;
  if (!o) {
    box.hidden = true;
    if (btn) btn.hidden = true;
    return;
  }
  const parts = [];
  if (o.cases) parts.push(`${o.cases} 份副本`);
  if (o.series) parts.push(`${o.series} 个系列`);
  if (o.plays) parts.push(`${o.plays} 局对局`);
  if (o.endings) parts.push(`${o.endings} 个结局记录`);
  if (o.images) parts.push(`${o.images} 张配图`);
  if (!parts.length) {
    box.textContent = "这个账号下还没有保存任何内容。";
    box.hidden = false;
    if (btn) btn.hidden = true;
    return;
  }
  box.textContent = `将失去：${parts.join("、")}。`;
  box.hidden = false;
  if (btn) btn.hidden = false;
}
/**
 * 导出全部数据。两个按钮共用：账号页的「导出全部数据」和注销表单里的「先导出再注销」。
 * 抽成一个函数是为了保证两条路径导出的内容完全一致——不会出现"注销前导出的少了几项"。
 */
export async function exportAllData(trigger) {
  if (trigger) trigger.disabled = true;
  try {
    const res = await fetch("/api/account/export", { headers: { Accept: "application/json" }, credentials: "same-origin" });
    if (!res.ok) throw new Error("failed");
    const text = await res.text();
    const name = downloadText(text, `dread-archive-${appState.account.user?.username || "me"}.json`, "application/json;charset=utf-8");
    showToast(`已导出 ${name}`);
  } catch {
    showToast("导出失败，请重试。");
  } finally {
    if (trigger) trigger.disabled = false;
  }
}

export function bindAccountDangerZone() {
  const exportBtn = document.querySelector('[data-action="export-all"]');
  if (exportBtn) exportBtn.addEventListener("click", () => exportAllData(exportBtn));

  // 恢复码：生成一次、只显示一次。不做任何本地保存——存了就等于把凭据留在这台机器上
  const recoveryBtn = document.querySelector('[data-action="issue-recovery"]');
  if (recoveryBtn) {
    recoveryBtn.addEventListener("click", async () => {
      const result = document.querySelector("#recovery-result");
      const codeEl = document.querySelector("#recovery-code");
      const errorEl = document.querySelector("#recovery-error");
      recoveryBtn.disabled = true;
      if (errorEl) errorEl.hidden = true;
      try {
        const res = await api("/api/account/recovery", { method: "POST", body: {} });
        if (!res.data?.ok) {
          if (errorEl) {
            errorEl.textContent = res.data?.message || "生成失败，请重试。";
            errorEl.hidden = false;
          }
          return;
        }
        if (codeEl) codeEl.textContent = res.data.code;
        if (result) result.hidden = false;
        showToast("恢复码已生成，请立刻抄下来。");
      } catch {
        if (errorEl) {
          errorEl.textContent = "生成失败，请检查网络后重试。";
          errorEl.hidden = false;
        }
      } finally {
        recoveryBtn.disabled = false;
      }
    });
  }

  // 导入：选文件 → 读文本 → POST，成功后刷新账号页
  const importBtn = document.querySelector('[data-action="import-data"]');
  const importFile = document.querySelector("#import-file");
  if (importBtn && importFile) {
    importBtn.addEventListener("click", () => importFile.click());
    importFile.addEventListener("change", async () => {
      const file = importFile.files?.[0];
      if (!file) return;
      importBtn.disabled = true;
      try {
        const text = await file.text();
        let payload = null;
        try {
          payload = JSON.parse(text);
        } catch {
          showToast("这个文件不是合法的 JSON。");
          return;
        }
        const res = await api("/api/account/import", { method: "POST", body: payload });
        if (!res.data?.ok) {
          showToast(res.data?.message || "导入失败。");
          return;
        }
        const dup = res.data.duplicates || 0;
        showToast(
          `已导入 ${res.data.casesImported} 份副本、${res.data.playsImported} 局记录。${dup ? `${dup} 项账号里已经有了（编号、标题都相同），没有重复导入。` : ""}`
        );
        await syncCloudCases();
        loadAccountOverview();
      } catch {
        showToast("导入失败，请重试。");
      } finally {
        importBtn.disabled = false;
        importFile.value = "";
      }
    });
  }

  // 注销前的"先导出"：导完不收表单，让用户自己决定还要不要删
  const exportBefore = document.querySelector("#export-before-delete");
  if (exportBefore) exportBefore.addEventListener("click", () => exportAllData(exportBefore));

  const form = document.querySelector("#delete-form");
  const askBtn = document.querySelector('[data-action="ask-delete"]');
  if (askBtn && form) {
    askBtn.addEventListener("click", () => {
      form.hidden = false;
      askBtn.disabled = true;
      renderDeleteImpact();
      document.querySelector("#delete-confirm")?.focus();
    });
  }
  document.querySelector('[data-action="cancel-delete"]')?.addEventListener("click", () => {
    if (form) form.hidden = true;
    if (askBtn) askBtn.disabled = false;
    const err = document.querySelector("#delete-error");
    if (err) err.hidden = true;
  });

  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const err = document.querySelector("#delete-error");
    const submit = document.querySelector("#delete-submit");
    const confirmText = document.querySelector("#delete-confirm")?.value?.trim() || "";
    const password = document.querySelector("#delete-password")?.value || "";
    const fail = (msg) => {
      if (err) {
        err.textContent = msg;
        err.hidden = false;
      }
    };
    if (!confirmText) return fail("请输入用户名以确认。");
    submit.disabled = true;
    try {
      const res = await api("/api/account", { method: "DELETE", body: { confirm: confirmText, password } });
      if (!res.data?.ok) {
        fail(res.data?.message || "注销失败，请检查用户名和密码。");
        return;
      }
      showToast("账号已注销，正在返回首页。");
      appState.account.user = null;
      window.setTimeout(() => {
        location.href = "/";
      }, 900);
    } catch {
      fail("网络异常，请重试。");
    } finally {
      submit.disabled = false;
    }
  });
}
