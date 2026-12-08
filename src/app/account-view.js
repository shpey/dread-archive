/**
 * account-view.js —— 账号页交互
 */
import { appState } from "./state.js";
import { root } from "./dom.js";
import { afterAuthSuccess, api, reflectAccount, syncCloudCases } from "./account.js";
import { showToast } from "./markup.js";
import { renderView } from "./render.js";

export function bindAccount() {
  const form = document.querySelector("#auth-form");
  const passwordForm = document.querySelector("#password-form");

  if (passwordForm) {
    passwordForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const errorBox = document.querySelector("#pw-error");
      const submit = document.querySelector("#pw-submit");
      const current = document.querySelector("#pw-current").value;
      const next = document.querySelector("#pw-next").value;
      const confirm = document.querySelector("#pw-confirm").value;

      const fail = (message) => {
        if (errorBox) {
          errorBox.textContent = message;
          errorBox.hidden = false;
        }
      };
      if (errorBox) errorBox.hidden = true;
      if (!current) return fail("请输入当前密码");
      if (next.length < 8) return fail("新密码至少 8 位");
      if (next !== confirm) return fail("两次输入的新密码不一致");
      if (next === current) return fail("新密码不能和当前密码相同");

      submit.disabled = true;
      submit.textContent = "保存中…";
      try {
        const res = await api("/api/auth/password", { method: "POST", body: { currentPassword: current, newPassword: next } });
        if (!res.data?.ok) {
          fail(res.data?.message || "保存失败");
          return;
        }
        const revoked = Number(res.data.revokedSessions) || 0;
        showToast(revoked > 0 ? `密码已更新，其它 ${revoked} 台设备需要重新登录。` : "密码已更新。");
        renderView("account");
      } catch {
        fail("网络异常，未保存");
      } finally {
        submit.disabled = false;
        submit.textContent = "保存新密码";
      }
    });
  }

  if (!form) {
    // 已登录视图：只绑两个动作
    root.querySelectorAll('[data-action="logout"]').forEach((button) =>
      button.addEventListener("click", async () => {
        await api("/api/auth/logout", { method: "POST" });
        appState.account.user = null;
        appState.cloudCases = [];
        reflectAccount();
        showToast("已退出登录。");
        renderView("account");
      })
    );
    root.querySelectorAll('[data-action="refresh-cloud"]').forEach((button) =>
      button.addEventListener("click", async () => {
        await syncCloudCases();
        showToast(`已刷新，云端共 ${appState.cloudCases.length} 份副本。`);
        renderView("account");
      })
    );
    return;
  }

  let mode = "login";
  const emailBlock = document.querySelector("#auth-email-block");
  const emailInput = document.querySelector("#auth-email");
  const passwordInput = document.querySelector("#auth-password");
  const errorBox = document.querySelector("#auth-error");
  const submit = document.querySelector("#auth-submit");

  const setMode = (next) => {
    mode = next;
    document.querySelectorAll("[data-auth-tab]").forEach((tab) => {
      const active = tab.dataset.authTab === next;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", String(active));
    });
    if (emailBlock) emailBlock.hidden = next !== "register";
    if (emailInput) emailInput.required = false;
    if (passwordInput) passwordInput.autocomplete = next === "register" ? "new-password" : "current-password";
    if (submit) submit.textContent = next === "register" ? "注册并登录" : "登录";
    if (errorBox) {
      errorBox.hidden = true;
      errorBox.textContent = "";
    }
  };

  document.querySelectorAll("[data-auth-tab]").forEach((tab) =>
    tab.addEventListener("click", () => setMode(tab.dataset.authTab))
  );

  const showError = (message) => {
    if (!errorBox) return;
    errorBox.textContent = message;
    errorBox.hidden = false;
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (errorBox) errorBox.hidden = true;
    const username = document.querySelector("#auth-username").value.trim();
    const password = passwordInput.value;
    const email = emailInput ? emailInput.value.trim() : "";

    // 前端先做一遍，省一次往返；服务端仍然会再校验
    if (username.length < 3) return showError("用户名至少 3 个字符");
    if (password.length < 8) return showError("密码至少 8 位");

    submit.disabled = true;
    const original = submit.textContent;
    submit.textContent = mode === "register" ? "注册中…" : "登录中…";
    try {
      const path = mode === "register" ? "/api/auth/register" : "/api/auth/login";
      const res = await api(path, { method: "POST", body: { username, password, email } });
      if (!res.data?.ok) {
        showError(res.data?.message || "操作失败，请重试");
        return;
      }
      const moved = Number(res.data.migratedCases || 0);
      const suffix = moved > 0 ? ` 已同步游客期间的 ${moved} 份副本。` : "";
      await afterAuthSuccess(mode === "register" ? `注册成功，欢迎 ${res.data.user.username}。${suffix}` : `欢迎回来，${res.data.user.username}。${suffix}`);
    } catch {
      showError("网络异常，请稍后重试");
    } finally {
      submit.disabled = false;
      submit.textContent = original;
    }
  });

  setMode("login");

  /* ── 忘记密码：用恢复码重设 ──
     这是唯一免登录的改密码入口，前端不做"这个码对不对"的预判，
     一律交给服务端；失败提示照原样显示，因为服务端故意不区分原因。 */
  const recoverToggle = document.querySelector('[data-action="toggle-recover"]');
  const recoverForm = document.querySelector("#recover-form");
  if (recoverToggle && recoverForm) {
    recoverToggle.addEventListener("click", () => {
      recoverForm.hidden = !recoverForm.hidden;
      if (!recoverForm.hidden) document.querySelector("#recover-username")?.focus();
    });
  }
  if (recoverForm) {
    const recoverError = document.querySelector("#recover-error");
    const recoverSubmit = document.querySelector("#recover-submit");
    const showRecoverError = (message) => {
      if (!recoverError) return;
      recoverError.textContent = message;
      recoverError.hidden = false;
    };
    recoverForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (recoverError) recoverError.hidden = true;
      const username = document.querySelector("#recover-username").value.trim();
      const code = document.querySelector("#recover-code").value.trim();
      const newPassword = document.querySelector("#recover-password").value;
      if (username.length < 3) return showRecoverError("请输入用户名");
      if (!code) return showRecoverError("请输入恢复码");
      if (newPassword.length < 8) return showRecoverError("新密码至少 8 位");

      recoverSubmit.disabled = true;
      const original = recoverSubmit.textContent;
      recoverSubmit.textContent = "重设中…";
      try {
        const res = await api("/api/auth/recover", { method: "POST", body: { username, code, newPassword } });
        if (!res.data?.ok) {
          showRecoverError(res.data?.message || "重设失败，请检查用户名和恢复码。");
          return;
        }
        // 成功不等于登录：会话已全部吊销，回到登录页用新密码登一次
        recoverForm.reset();
        recoverForm.hidden = true;
        setMode("login");
        const nameInput = document.querySelector("#auth-username");
        if (nameInput) nameInput.value = username;
        showToast("密码已重设，请用新密码登录。");
      } catch {
        showRecoverError("网络异常，请稍后重试");
      } finally {
        recoverSubmit.disabled = false;
        recoverSubmit.textContent = original;
      }
    });
  }
}
