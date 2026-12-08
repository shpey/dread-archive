/**
 * welcome.js —— 首次访问欢迎层
 */
import { WELCOME_KEY } from "./service-config.js";
import { startDailyPlay } from "./daily.js";

/* ─────────────────────────────────────────── 首次访问引导 ───────────── */

export function welcomedBefore() {
  try {
    return localStorage.getItem(WELCOME_KEY) === "1";
  } catch {
    // 隐私模式下读不到，就当作看过了，别一直弹
    return true;
  }
}

export function markWelcomed() {
  try {
    localStorage.setItem(WELCOME_KEY, "1");
  } catch {
    /* ignore */
  }
}

export function welcomeMarkup() {
  return `<div class="welcome-mask" id="welcome-mask" role="dialog" aria-modal="true" aria-labelledby="welcome-title">
    <section class="welcome-card">
      <p class="welcome-kicker">THE DREAD ARCHIVE</p>
      <h2 id="welcome-title">这站不只是"生成一段文字"</h2>
      <ul class="welcome-list">
        <li><span class="welcome-num">01</span><div><strong>生成副本档案</strong><p>选择恐怖怪谈、都市高武或修仙玄幻，生成可验证的机制、角色、抉择与多结局。</p></div></li>
        <li><span class="welcome-num">02</span><div><strong>配图与试玩</strong><p>为场景和角色配图，再亲手推进副本；资源与行动会改变结局，选择序列可稳定回放。</p></div></li>
        <li><span class="welcome-num">03</span><div><strong>记录与每日副本</strong><p>每局都会记下来，可回放、可收集结局；每天还有一份全站共玩的挑战。</p></div></li>
      </ul>
      <div class="welcome-actions">
        <button class="button-primary" type="button" data-welcome="start">先随便看看</button>
        <button class="plain-button" type="button" data-welcome="daily">直接挑战今日副本</button>
      </div>
      <p class="welcome-foot">不需要注册也能生成和试玩。</p>
    </section>
  </div>`;
}

export function openWelcome() {
  if (welcomedBefore()) return;
  if (document.querySelector("#welcome-mask")) return;
  document.body.insertAdjacentHTML("beforeend", welcomeMarkup());
  const mask = document.querySelector("#welcome-mask");
  // 焦点送进弹层：键盘用户不该还停在背后的页面上
  mask?.querySelector("[data-welcome]")?.focus();
  mask?.addEventListener("click", (event) => {
    const action = event.target.closest("[data-welcome]")?.dataset.welcome;
    if (!action) {
      // 点击遮罩空白也算"看过了"，但别误伤卡片内部
      if (event.target === mask) closeWelcome();
      return;
    }
    if (action === "daily") {
      closeWelcome();
      startDailyPlay();
      return;
    }
    closeWelcome();
  });
}

export function closeWelcome() {
  markWelcomed();
  document.querySelector("#welcome-mask")?.remove();
  // 焦点回到导航，别让它掉到 body 上
  document.querySelector('.nav-item[data-nav="workbench"]')?.focus();
}
