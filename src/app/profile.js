/**
 * profile.js —— v4「它知道你」：开局问卷、本机存储、账号同步、清除。
 *
 * 隐私边界（和 src/personal.mjs 的说明一致）：
 *   - 答案默认只存在这台设备（localStorage）；
 *   - 登录后，只有玩家勾选「保存到账号」才上传；随时可以「清除我的答案」（本机 + 账号）；
 *   - 副本、对局记录、分享页、导出、发给模型的内容里都只有占位符，永远没有答案本身。
 */
import { appState } from "./state.js";
import { root, crumb } from "./dom.js";
import { api } from "./account.js";
import { esc, showToast } from "./markup.js";

export const PROFILE_KEY = "qilu-profile-v1";
export const PROFILE_SKIP_KEY = "qilu-profile-skipped";

/** 懒加载共享模块（题目、清洗、占位符渲染）：和试玩引擎一样不进首屏包 */
export async function loadPersonal() {
  if (!appState.personalMod) appState.personalMod = await import("/personal.mjs");
  return appState.personalMod;
}

export function readLocalProfile() {
  try {
    const raw = JSON.parse(localStorage.getItem(PROFILE_KEY) || "null");
    return raw && typeof raw === "object" && appState.personalMod ? appState.personalMod.sanitizeProfile(raw) : raw || null;
  } catch {
    return null;
  }
}

function writeLocalProfile(answers) {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(answers));
    localStorage.removeItem(PROFILE_SKIP_KEY);
  } catch {
    /* 隐私模式：只在这一次会话里有效 */
  }
  appState.profile = answers;
}

/** 当前生效的答案：内存 > 本机。没有返回 null */
export function currentProfile() {
  if (appState.profile === undefined) appState.profile = readLocalProfile();
  return appState.profile && Object.keys(appState.profile).length ? appState.profile : null;
}

/** 填了哪些槽位（只有名字）。引擎和对局记录只拿这个 */
export function profileSlots() {
  const p = currentProfile();
  return p && appState.personalMod ? appState.personalMod.slotsOf(p) : [];
}

/** 渲染占位符（用本机答案）。只用于玩家自己屏幕上的文字；返回纯文本，调用方照常转义 */
export function renderP(text) {
  if (!appState.personalMod) return String(text ?? "").replace(/\{\{P\.\w+\}\}/g, "……");
  return appState.personalMod.renderTokens(text, currentProfile());
}

/** 占位符渲染 + HTML 转义。被回收的那几个字加一层标记，好做演出 */
export function escP(text) {
  const raw = String(text ?? "");
  if (!/\{\{P\.\w+\}\}/.test(raw)) return esc(raw);
  return raw
    .split(/(\{\{P\.\w+\}\})/)
    .map((piece) => (/^\{\{P\.\w+\}\}$/.test(piece) ? `<mark class="known">${esc(renderP(piece))}</mark>` : esc(piece)))
    .join("");
}

export function quizSettled() {
  if (currentProfile()) return true;
  try {
    return localStorage.getItem(PROFILE_SKIP_KEY) === "1";
  } catch {
    return false;
  }
}

/** 登录用户：本机没有答案时，试着从账号取回（换设备的场景） */
export async function pullAccountProfile() {
  if (!appState.account?.user || currentProfile()) return;
  try {
    const res = await api("/api/profile");
    if (res.ok && res.data?.answers && Object.keys(res.data.answers).length) {
      writeLocalProfile(appState.personalMod.sanitizeProfile(res.data.answers));
    }
  } catch {
    /* 取不到就当没有 */
  }
}

/** 清除我的答案：本机 + 账号。之后的副本、回放里那些地方都会变回泛称 */
export async function clearProfile() {
  try {
    localStorage.removeItem(PROFILE_KEY);
    localStorage.setItem(PROFILE_SKIP_KEY, "1");
  } catch {
    /* ignore */
  }
  appState.profile = null;
  let server = "skipped";
  if (appState.account?.user) {
    try {
      const res = await api("/api/profile", { method: "DELETE" });
      server = res.ok ? "deleted" : "failed";
    } catch {
      server = "failed";
    }
  }
  showToast(server === "failed" ? "本机答案已清除；账号里的那份没删掉，请稍后再试。" : "已清除你的答案。它不再认识你了。");
  return server;
}

/**
 * 显示问卷。resolve 时问卷已经有结论（填了 / 跳过了）。
 * @param {{ reason?: "first" | "edit" }} [opts]
 */
export async function showQuiz({ reason = "first" } = {}) {
  const mod = await loadPersonal();
  const existing = currentProfile() || {};
  const loggedIn = Boolean(appState.account?.user);
  return new Promise((resolve) => {
    root.innerHTML = `<section class="quiz-shell" aria-labelledby="quiz-title">
      <p class="eyebrow"><span class="eyebrow-rule"></span>BEFORE YOU ENTER</p>
      <h1 id="quiz-title">进去之前</h1>
      <p class="quiz-sub">几个很平常的问题。每一题都可以不填，也可以整份跳过。</p>
      <div class="quiz-privacy" role="note">
        <strong>这些答案拿来做什么</strong>
        <p>只用来让副本「认识你」：它们会在<b>你自己的屏幕上</b>出现在规则、门牌、某些人的台词里。</p>
        <p>答案默认只存在这台设备上。不会写进副本，不会出现在分享页和导出文件里，也不会发给模型——模型只知道「这里有个空」，不知道空里填的是什么。</p>
      </div>
      <form class="quiz-form" id="quiz-form" autocomplete="off">
        ${mod.QUESTIONS.map(
          (q, i) => `<label class="quiz-q">
            <span class="quiz-no">${String(i + 1).padStart(2, "0")}</span>
            <span class="quiz-text">${esc(q.q)}</span>
            <input class="control" name="${esc(q.id)}" ${q.kind === "number" ? 'inputmode="numeric"' : ""} maxlength="${q.kind === "number" ? 2 : q.max}" placeholder="${esc(q.hint)}" value="${esc(existing[q.id] || "")}" />
          </label>`
        ).join("")}
        ${loggedIn ? `<label class="quiz-sync"><input type="checkbox" name="sync" /> 同时保存到我的账号（换设备也能用；随时可以清除）</label>` : `<p class="quiz-local">你没有登录：答案只会存在这台设备上。</p>`}
        <div class="quiz-actions">
          <button class="button-primary" type="submit" data-quiz="submit">就这样进去</button>
          <button class="plain-button" type="button" data-quiz="skip">${reason === "edit" ? "不改了" : "跳过，不回答"}</button>
          ${currentProfile() ? `<button class="small-link" type="button" data-quiz="clear">清除我的答案</button>` : ""}
        </div>
      </form>
    </section>`;
    root.dataset.currentView = "quiz";
    document.body.dataset.currentView = "quiz";
    crumb.textContent = "进去之前";
    const form = root.querySelector("#quiz-form");
    form.querySelector("input")?.focus({ preventScroll: true });
    const done = (value) => {
      root.onclick = null;
      resolve(value);
    };
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form).entries());
      const answers = mod.sanitizeProfile(data);
      if (!Object.keys(answers).length) {
        try {
          localStorage.setItem(PROFILE_SKIP_KEY, "1");
        } catch {
          /* ignore */
        }
        appState.profile = null;
        done("skipped");
        return;
      }
      writeLocalProfile(answers);
      if (loggedIn && data.sync) {
        const res = await api("/api/profile", { method: "PUT", body: { answers } }).catch(() => null);
        showToast(res?.ok ? "答案已保存到你的账号。" : "答案只存在了本机：保存到账号没有成功。");
      }
      done("answered");
    });
    root.onclick = async (event) => {
      const btn = event.target.closest("[data-quiz]");
      if (!btn) return;
      if (btn.dataset.quiz === "skip") {
        if (reason !== "edit") {
          try {
            localStorage.setItem(PROFILE_SKIP_KEY, "1");
          } catch {
            /* ignore */
          }
        }
        done("skipped");
      } else if (btn.dataset.quiz === "clear") {
        await clearProfile();
        done("cleared");
      }
    };
  });
}
