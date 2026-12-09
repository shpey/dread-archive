/**
 * browser.mjs —— 真实浏览器端到端验收（无头 Chrome + CDP）。
 *
 * 验证的是"后端集成测试覆盖不到"的那一层：
 *   页面加载 → JS 无异常 → 点「开始生成」→ 状态条出现 → 预览换成模型结果
 *   → 收藏 → 档案库出现该档案 → 从档案库打开它能回到工作台
 *
 * 跑法：node test/browser.mjs
 * 前置：本机有 Chrome（脚本会自己找几个常见安装路径）。
 *
 * 假上游由 test/mock-upstream.mjs 提供，不花钱、不依赖外网。
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const MOCK_PORT = 18801;
const APP_PORT = 18802;
const DEBUG_PORT = 9223;

const CHROME_CANDIDATES = [
  // 显式指定优先（CI / Linux / macOS）
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

const chromePath = CHROME_CANDIDATES.find((p) => p && existsSync(p));
if (!chromePath) {
  console.error('找不到 Chrome / Edge，跳过浏览器验收。');
  process.exit(0);
}

let pass = 0;
let fail = 0;
/**
 * 失败要留下证据。
 *
 * 这套用例在单独跑时全绿、全量串跑时偶发 2 条失败，
 * 而批量脚本只汇总数字，看不到是哪两条。所以把失败写进
 * test/.failures.log，串跑一次就能查到。
 */
const FAIL_LOG = join(dirname(fileURLToPath(import.meta.url)), '.failures.log');
function check(name, ok, detail = '') {
  if (ok) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`);
    try {
      appendFileSync(FAIL_LOG, `${new Date().toISOString()} | ${name} | ${detail}\n`);
    } catch {
      /* 记录失败不影响测试本身 */
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(label, fn, timeoutMs = 20000, intervalMs = 200) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(`等待超时：${label}（最后值：${String(last).slice(0, 200)}）`);
}

/* ─────────────────────────────────────── 起假上游与应用 ─────────────── */

const children = [];

// 给假上游一点延迟：流式内容是分段推的，太快就看不出「正在滚」这件事
const mock = spawn(process.execPath, [join('test', 'mock-upstream.mjs'), String(MOCK_PORT), '20'], { stdio: 'inherit' });
children.push(mock);

await waitFor('假上游就绪', async () => {
  const res = await fetch(`http://127.0.0.1:${MOCK_PORT}/v1/models`);
  return res.status === 404 || res.ok;
}, 10000);

const app = spawn(process.execPath, [join('server', 'server.mjs')], {
  stdio: 'inherit',
  env: {
    ...process.env,
    LLM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/v1`,
    LLM_KEY: 'browser-test-key',
    LLM_MODEL: 'mock-model',
    PORT: String(APP_PORT),
    HOST: '127.0.0.1',
    DAILY_CAP: '1000',
    RATE_PER_IP: '1000',
    RETRIES: '1',
  },
});
children.push(app);

await waitFor('应用就绪', async () => {
  const res = await fetch(`http://127.0.0.1:${APP_PORT}/api/health`);
  return res.ok;
}, 15000);

/* ─────────────────────────────────────── 起无头 Chrome ──────────────── */

const profile = mkdtempSync(join(tmpdir(), 'dread-chrome-'));
const chrome = spawn(
  chromePath,
  [
    '--headless=new',
    '--disable-gpu',
    // Linux 容器 / CI 里常以 root 运行，Chrome 沙箱起不来
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${profile}`,
    `http://127.0.0.1:${APP_PORT}/`,
  ],
  { stdio: 'ignore' }
);
children.push(chrome);

const pageTarget = await waitFor('Chrome 暴露调试目标', async () => {
  const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
  const list = await res.json();
  const page = list.find((t) => t.type === 'page' && t.url.includes(String(APP_PORT)));
  return page?.webSocketDebuggerUrl || null;
}, 25000);

const ws = new WebSocket(pageTarget);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});

let seq = 0;
const pending = new Map();
const consoleErrors = [];

ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
    return;
  }
  // 收集页面里的 JS 异常与 console.error：这是"页面白屏/点了没反应"的根因
  if (msg.method === 'Runtime.exceptionThrown') {
    consoleErrors.push(msg.params?.exceptionDetails?.exception?.description || 'exception');
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
    consoleErrors.push(msg.params.args?.map((a) => a.value ?? a.description).join(' ') || 'console.error');
  }
});

function send(method, params = {}) {
  seq += 1;
  const id = seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

/** 在页面里求值并取回 JS 值 */
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(`页面求值异常：${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`);
  }
  return result.result.value;
}

await send('Runtime.enable');
await send('Page.enable');

/* ─────────────────────────────────────── 验收 ───────────────────────── */

console.log('== 首次访问引导 ==');
{
  const shown = await waitFor('引导出现', () => evaluate(`Boolean(document.querySelector('#welcome-mask'))`), 15000);
  check('首次访问弹出引导', shown === true);
  const text = await evaluate(`document.querySelector('#welcome-title')?.textContent || ''`);
  check('引导说明这站能做什么', /生成|试玩/.test(text), text);
  await evaluate(`document.querySelector('[data-welcome="start"]').click()`);
  await sleep(400);
  check('能关掉引导', (await evaluate(`!document.querySelector('#welcome-mask')`)) === true);
  const remembered = await evaluate(`localStorage.getItem('qilu-welcomed')`);
  check('关掉后记住已看过', remembered === '1', String(remembered));

  // 焦点行为：弹层打开时焦点在里面，关掉后回到导航
  await evaluate(`localStorage.removeItem('qilu-welcomed')`);
  await evaluate(`location.reload()`);
  await sleep(2500);
  const focusInDialog = await waitFor('弹层再次出现', () => evaluate(`(() => {
    const mask = document.querySelector('#welcome-mask');
    if (!mask) return null;
    return mask.contains(document.activeElement) ? 'inside' : 'outside';
  })()`), 10000);
  check('弹层打开时焦点在弹层内', focusInDialog === 'inside', String(focusInDialog));

  // Esc 关闭
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(500);
  check('Esc 能关掉引导', (await evaluate(`!document.querySelector('#welcome-mask')`)) === true);
  const focusBack = await evaluate(`document.activeElement?.dataset?.nav || document.activeElement?.tagName`);
  check('关掉后焦点回到导航', String(focusBack).length > 0 && focusBack !== 'BODY', String(focusBack));
}

console.log('== 页面加载 ==');
{
  await waitFor('界面渲染出生成按钮', () => evaluate(`!!document.querySelector("#generate-button")`));

  const title = await evaluate(`document.title`);
  check('标题正确', title.includes('歧路档案') && title.includes('副本'), title);

  const live = await evaluate(`document.querySelector(".model-live")?.textContent.trim()`);
  // v2 起文案改成「AI 服务已连接」
  check('侧栏显示已接入模型', /已接入|已连接/.test(live || ''), live);

  const bannerHidden = await evaluate(`document.querySelector("#demo-banner")?.hidden`);
  check('服务可用时隐藏演示横幅', bannerHidden === true);

  // 侧栏额度要接真实计数，不能是写死的 03 / 03
  const quota = await evaluate(`(() => ({
    left: document.querySelector("#quota-left")?.textContent.trim(),
    total: document.querySelector("#quota-total")?.textContent.trim(),
    note: document.querySelector("#quota-note")?.textContent.trim(),
  }))()`);
  check('额度显示真实剩余数', /^\d+$/.test(quota.left || ""), JSON.stringify(quota));
  check('额度分母来自服务端上限', String(quota.total).includes("/"), JSON.stringify(quota));
  check('额度不再是示意文案', !String(quota.note).includes("示意"), JSON.stringify(quota));

  const defaultDimension = await evaluate(`document.querySelector("#dimension-select").value`);
  // 难度是 select（id=quick-level），不是 aria-pressed 的按钮组
  const defaultLevel = await evaluate(`document.querySelector("#quick-level").value`);
  const defaultLevelLabel = await evaluate(
    `document.querySelector("#quick-level").selectedOptions[0]?.textContent.trim()`
  );
  check('默认维度是现实层', defaultDimension === '现实层', defaultDimension);
  // v2 起 select 的 value 是难度 key（mild…），显示文字才是「微恐」
  check('默认难度是微恐', defaultLevel === 'mild' && /微恐/.test(defaultLevelLabel || ''), `${defaultLevel} / ${defaultLevelLabel}`);
  check('默认难度显示为「新手·微恐」', defaultLevelLabel === '新手·微恐', String(defaultLevelLabel));

  const labels = await evaluate(
    `Array.from(document.querySelectorAll('#generator-form label[for]')).every((l) => l.textContent.trim().length > 0)`
  );
  check('表单标签都有文字', labels === true);
}

console.log('== 换维度：说明文字要跟着变 ==');
{
  const before = await evaluate(`document.querySelector("#dimension-description").textContent`);
  await evaluate(`(() => {
    const sel = document.querySelector("#dimension-select");
    sel.value = "时间夹层";
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
  const after = await evaluate(`document.querySelector("#dimension-description").textContent`);
  check('维度说明随选择变化', before !== after && after.length > 0, `${before.slice(0, 12)} → ${after.slice(0, 12)}`);
}

console.log('== 难度会改变档案体量 ==');
{
  const mildHint = await evaluate(`document.querySelector("#difficulty-shape")?.textContent || ""`);
  check('默认难度显示体量', /规则 3-4 条/.test(mildHint), mildHint);

  await evaluate(`(() => {
    const sel = document.querySelector("#quick-level");
    sel.value = "nightmare"; // 恐怖题材下显示为「极致」
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
  const hardHint = await evaluate(`document.querySelector("#difficulty-shape")?.textContent || ""`);
  check('切到极致体量跟着变', /规则 6-8 条/.test(hardHint) && /实体 3-4 个/.test(hardHint), hardHint);

  // 切回默认，避免影响后面的生成用例
  await evaluate(`(() => {
    const sel = document.querySelector("#quick-level");
    sel.value = "微恐";
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
}

console.log('== 点「开始生成」 ==');
{
  await evaluate(`document.querySelector("#generate-button").click()`);
  await waitFor('状态条进入加载态', () => evaluate(`document.querySelector("#generate-status")?.dataset.state === "loading"`), 8000);
  check('加载态出现', true);

  // 构造过程控制台：用户等 1-3 分钟时要能看见"在干什么"
  const consoleVisible = await evaluate(`document.querySelector("#build-console")?.hidden === false`);
  check('构造控制台自动展开', consoleVisible === true);

  const streamed = await waitFor(
    '思考增量滚出来',
    () => evaluate(`(() => {
      const body = document.querySelector("#console-body");
      if (!body) return false;
      const reasoning = body.querySelector(".console-stream.is-reasoning");
      return Boolean(reasoning && reasoning.textContent.replace("思考", "").trim().length > 2);
    })()`),
    20000
  );
  check('思考过程实时滚出', streamed === true);

  const hasStages = await evaluate(`document.querySelectorAll("#console-stages .stage-chip").length > 0`);
  check('阶段提示条出现', hasStages === true);

  /* 切走再回来（用户实际踩到的 bug）：
     生成请求是全局的，但控制台和按钮是页面局部的。视图重建后如果不恢复，
     用户看到空白控制台，点按钮又被 inflight 静默挡住 —— 表现为「点了没反应」。
     这里断言的是：回来之后绝不会停在「按钮可点 + 控制台空白 + 预览没变」这个死状态。 */
  {
    const beforeTitle = await evaluate(`document.querySelector("#case-title")?.textContent || ""`);
    await evaluate(`document.querySelector('[data-nav="cases"]').click()`);
    await sleep(120);
    await evaluate(`document.querySelector('[data-nav="workbench"]').click()`);
    await waitFor('回到工作台', () => evaluate(`!!document.querySelector("#generate-button")`), 10000);

    const back = await evaluate(`(() => {
      const button = document.querySelector("#generate-button");
      const box = document.querySelector("#build-console");
      const body = document.querySelector("#console-body");
      return {
        disabled: Boolean(button?.disabled),
        consoleVisible: Boolean(box && box.hidden === false),
        consoleText: (body?.textContent || "").trim().length,
        title: document.querySelector("#case-title")?.textContent || "",
        status: document.querySelector("#generate-status")?.dataset.state || ""
      };
    })()`);

    // 两种都算正常：还在跑（按钮禁用 + 控制台有内容），或者已经完成（状态是终态）
    const stillRunning = back.disabled === true && back.consoleVisible === true && back.consoleText > 0;
    const finished = ["success", "error", "timeout", "demo", "malformed"].includes(back.status);
    check('切走再回来不会卡死在「点了没反应」', stillRunning || finished, JSON.stringify(back));
    if (stillRunning) {
      check('回来时控制台是接上的而不是空的', back.consoleText > 0, String(back.consoleText));
    }
    void beforeTitle;
  }

  await waitFor(
    '生成完成',
    () => evaluate(`["success","error","timeout","demo","malformed"].includes(document.querySelector("#generate-status")?.dataset.state)`),
    30000
  );

  const consoleText = await evaluate(`document.querySelector("#console-body")?.textContent || ""`);
  check('控制台里有校验结论', /校验通过|校验未通过/.test(consoleText), consoleText.slice(-120));
  check('控制台里有耗时汇总', /总耗时/.test(consoleText), consoleText.slice(-120));

  const stageChips = await evaluate(`Array.from(document.querySelectorAll("#console-stages .stage-chip")).map((c) => c.textContent)`);
  // 最后一个阶段现在是「文本成稿」（配图在后台继续）
  check('阶段走到完成', stageChips.some((t) => /完成|成稿/.test(t)), JSON.stringify(stageChips));

  // 增量必须合并进同一个流块。
  // 早先每批 flush 都新建块，屏幕上会出现一排重复的「产出」标签。
  const blockStats = await evaluate(`(() => {
    const blocks = Array.from(document.querySelectorAll("#console-body .console-stream"));
    const kinds = blocks.map((b) => b.dataset.stream);
    let adjacent = 0;
    for (let i = 1; i < kinds.length; i++) if (kinds[i] === kinds[i - 1]) adjacent += 1;
    return { total: blocks.length, adjacent, kinds };
  })()`);
  check('相邻同类型增量合并为同一块', blockStats.adjacent === 0, JSON.stringify(blockStats));
  check('控制台里有产出流', blockStats.kinds.includes('content'), JSON.stringify(blockStats.kinds));

  const state = await evaluate(`document.querySelector("#generate-status").dataset.state`);
  const statusText = await evaluate(`document.querySelector("#generate-status .status-text").textContent`);
  check('最终状态是 success', state === 'success', `${state} / ${statusText}`);

  const caseTitle = await evaluate(`document.querySelector("#case-title").textContent`);
  check('预览换成了模型结果', caseTitle === '十三分钟的回廊', caseTitle);

  const draft = await evaluate(`document.querySelector("#draft-label").textContent`);
  check('预览标注是模型生成', draft.includes('模型生成'), draft);

  const dimensionTag = await evaluate(`document.querySelector("#case-dimension").textContent`);
  check('预览维度跟随表单', dimensionTag === '时间夹层', dimensionTag);

  const ruleCount = await evaluate(`document.querySelectorAll("#rule-list li").length`);
  check('规则渲染出 4 条', ruleCount === 4, String(ruleCount));

  const choiceCount = await evaluate(`document.querySelectorAll(".choice-row").length`);
  check('关键选择渲染出 2 条', choiceCount === 2, String(choiceCount));

  const endingCount = await evaluate(`document.querySelectorAll(".ending-card").length`);
  check('结局渲染出 2 个', endingCount === 2, String(endingCount));

  const truth = await evaluate(`document.querySelector("#case-truth").textContent`);
  check('隐藏真相有内容', truth.length > 20, truth.slice(0, 20));
}

console.log('== 复制档案要带全实体 ==');
{
  // 拦截剪贴板，检查复制出去的文本内容
  await evaluate(`(() => {
    window.__copied = "";
    const orig = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = async (text) => { window.__copied = text; return orig(text).catch(() => {}); };
    return true;
  })()`);
  await evaluate(`document.querySelector('[data-action="copy"]').click()`);
  // 复制是异步的：等它真的写进去，别用固定 sleep 赌
  const copied = await waitFor(
    '复制内容写入',
    () => evaluate(`(window.__copied || '').length > 200 ? window.__copied : ''`),
    10000
  );
  check('复制内容包含实体段', /异常实体/.test(copied), copied.slice(0, 120));
  check('复制内容包含破绽', /破绽/.test(copied), "无破绽");
  check('复制内容包含规则', /入场须知/.test(copied), "无规则");
}

console.log('== 收藏 ==');
{
  await evaluate(`document.querySelector('[data-action="save"]').click()`);
  await sleep(300);
  const pressed = await evaluate(`document.querySelector('[data-action="save"]').getAttribute("aria-pressed")`);
  check('收藏按钮进入已收藏态', pressed === 'true', String(pressed));

  const stored = await evaluate(`JSON.parse(localStorage.getItem("qilu-saved-cases") || "[]").length`);
  check('收藏写进本地存储', stored === 1, String(stored));
}

console.log('== 档案库 ==');
{
  await evaluate(`document.querySelector('[data-nav="cases"]').click()`);
  await waitFor('档案库渲染', () => evaluate(`document.querySelectorAll(".library-card").length > 0`), 8000);

  const cards = await evaluate(`document.querySelectorAll(".library-card").length`);
  check('档案库有内容（收藏+预设）', cards >= 2, String(cards));

  const notice = await evaluate(`document.querySelector(".library-notice")?.textContent || ""`);
  check('明确说明保存在当前浏览器', notice.includes('当前浏览器'), notice.slice(0, 40));

  const hasGenerated = await evaluate(`Array.from(document.querySelectorAll(".library-card h2")).some((h) => h.textContent === "十三分钟的回廊")`);
  check('刚生成的副本出现在档案库', hasGenerated === true);
}

console.log('== 从档案库打开 ==');
{
  const opened = await evaluate(`(() => {
    const card = Array.from(document.querySelectorAll(".library-card")).find((c) => c.querySelector("h2")?.textContent === "十三分钟的回廊");
    if (!card) return false;
    card.querySelector("[data-open]").click();
    return true;
  })()`);
  check('找到并点击打开按钮', opened === true);

  await waitFor('回到工作台', () => evaluate(`document.body.dataset.currentView === "workbench"`), 8000);
  const caseTitle = await evaluate(`document.querySelector("#case-title").textContent`);
  check('打开的档案就是那一份', caseTitle === '十三分钟的回廊', caseTitle);
}

console.log('== 搜索档案 ==');
{
  await evaluate(`document.querySelector('[data-nav="cases"]').click()`);
  await waitFor('档案库再次渲染', () => evaluate(`!!document.querySelector("#case-search")`), 8000);
  await evaluate(`(() => {
    const input = document.querySelector("#case-search");
    input.value = "绝对不存在的关键词xyz";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  await sleep(200);
  const emptyShown = await evaluate(`document.querySelector("#empty-search")?.classList.contains("is-visible")`);
  check('搜不到时显示空态提示', emptyShown === true);
}

console.log('== 键盘可达 ==');
{
  await evaluate(`document.querySelector('[data-nav="workbench"]').click()`);
  await waitFor('回到工作台', () => evaluate(`!!document.querySelector("#generate-button")`), 8000);
  const focusable = await evaluate(`(() => {
    const el = document.querySelector("#generate-button");
    el.focus();
    return document.activeElement === el;
  })()`);
  check('生成按钮可聚焦', focusable === true);

  const enterSubmits = await evaluate(`(() => {
    const input = document.querySelector("#description-input");
    input.focus();
    return document.activeElement === input && input.form !== null;
  })()`);
  check('输入框在表单内（回车可提交）', enterSubmits === true);
}

console.log('== 它知道你：开局问卷（可跳过）==');
{
  await evaluate(`document.querySelector('[data-action="play"]').click()`);
  await waitFor('问卷出现', () => evaluate(`!!document.querySelector("#quiz-form")`), 15000);
  const quiz = await evaluate(`(() => ({
    qs: document.querySelectorAll('.quiz-q').length,
    privacy: document.querySelector('.quiz-privacy')?.textContent || '',
    skip: Boolean(document.querySelector('[data-quiz="skip"]')),
    local: document.querySelector('.quiz-local')?.textContent || '',
  }))()`);
  check('问卷 5–7 题', quiz.qs >= 5 && quiz.qs <= 7, String(quiz.qs));
  check('问卷说明用途：不写进副本、不发给模型', /不会写进副本/.test(quiz.privacy) && /不会发给模型/.test(quiz.privacy), quiz.privacy.slice(0, 80));
  check('未登录：说明答案只存本机', /只会存在这台设备/.test(quiz.local), quiz.local);
  check('可以整份跳过', quiz.skip);
  await evaluate(`document.querySelector('[data-quiz="skip"]').click()`);
  await waitFor('跳过后进入试玩', () => evaluate(`!!document.querySelector(".play-shell")`), 15000);
  const after = await evaluate(`({ skipped: localStorage.getItem('qilu-profile-skipped'), profile: localStorage.getItem('qilu-profile-v1') })`);
  check('跳过：记住了，不存任何答案', after.skipped === '1' && after.profile === null, JSON.stringify(after));
  check('试玩里有「它」', Boolean(await evaluate(`document.querySelector('.adv-hud')?.textContent.includes('它')`)));
}

console.log('== 试玩：有状态、有资源、会失败 ==');
{
  await waitFor('试玩视图渲染', () => evaluate(`!!document.querySelector(".play-shell")`), 15000);

  const initial = await evaluate(`(() => {
    const labels = Array.from(document.querySelectorAll(".play-stat-label")).map((el) => el.textContent);
    const values = Array.from(document.querySelectorAll(".play-stat strong")).map((el) => el.textContent);
    return {
      labels,
      values,
      choices: document.querySelectorAll("[data-play-choice]").length,
      scene: document.querySelector(".play-scene h2")?.textContent,
    };
  })()`);
  check('三条资源都在', JSON.stringify(initial.labels) === JSON.stringify(['理智', '时间', '线索']), JSON.stringify(initial.labels));
  check('给出了三个行动', initial.choices === 3, String(initial.choices));
  check('有当前场面', Boolean(initial.scene), String(initial.scene));
  const hintText = await evaluate(`document.querySelector('.play-hint')?.textContent || ''`);
  check('快捷键提示跟着选项数走', hintText.includes(String(initial.choices)), `${hintText} vs ${initial.choices}`);

  // 副本自己的规则要显示成"下一条要照做的规矩"，玩家才有具体目标
  const ruleLine = await evaluate(`(() => {
    const el = document.querySelector('.play-rule-line');
    return el ? { text: el.textContent, count: el.querySelector('.play-rule-count')?.textContent || '' } : null;
  })()`);
  check('试玩界面给出下一条规矩', ruleLine !== null, '没有 .play-rule-line');
  const targetLine = await evaluate(`document.querySelector('.play-target')?.textContent || ''`);
  check('试玩时有本局目标', targetLine.length > 0, String(targetLine));
  const endingPanel = await evaluate(`document.querySelector('.play-endings')?.textContent || ''`);
  check('试玩时列出结局条件', endingPanel.length > 0, '没有 .play-endings');
  check('结局条件带标题', (endingPanel.match(/结局走向/) || []).length === 1, String(endingPanel).slice(0, 40));
  check('规矩带已照做计数', /\d+\/\d+/.test(ruleLine?.count || ''), ruleLine?.count || '');
  check('线索不够时标注会被反噬', ruleLine === null || ruleLine.text.includes('反噬'), ruleLine?.text || '');

  // 开局是抉择回合：给的应该是方向性选项，而不是常规三种
  const openingChoices = await evaluate(
    `Array.from(document.querySelectorAll("[data-play-choice]")).map((el) => el.dataset.playChoice)`
  );
  check(
    '抉择回合给谨慎/冒进',
    openingChoices.includes('careful') && openingChoices.includes('bold') && !openingChoices.includes('force'),
    JSON.stringify(openingChoices)
  );

  // 观察一次：线索要涨
  const clueBefore = await evaluate(`Number(document.querySelectorAll(".play-stat strong")[2].textContent.replace(/\\/.*/, ""))`);
  await evaluate(`document.querySelector('[data-play-choice="observe"]').click()`);
  await sleep(300);
  const clueAfter = await evaluate(`Number(document.querySelectorAll(".play-stat strong")[2].textContent.replace(/\\/.*/, ""))`);
  check('观察后线索增加', clueAfter === clueBefore + 1, `${clueBefore} -> ${clueAfter}`);

  // 中途存档：动过一步之后 localStorage 里应有这一局的进度
  const saved = await evaluate(`(() => {
    const key = Object.keys(localStorage).find((k) => k.startsWith("qilu-play-"));
    if (!key) return null;
    const data = JSON.parse(localStorage.getItem(key));
    return { key, steps: data.choices.length };
  })()`);
  check('进度已写进本地存档', Boolean(saved?.key) && saved.steps >= 1, JSON.stringify(saved));

  // 一路撞过去，必须真的输。抉择回合没有"强闯"，就用"铤而走险"顶上。
  const ended = await waitFor(
    '试玩结束',
    () => evaluate(`(() => {
      const btn = document.querySelector('[data-play-choice="force"]') || document.querySelector('[data-play-choice="bold"]');
      if (btn) { btn.click(); return ""; }
      const ending = document.querySelector(".play-ending");
      return ending ? ending.dataset.kind : "";
    })()`),
    30000,
    150
  );
  check('会失败（理智归零）', ended === 'lost', String(ended));
  check('结算显示结局标题', Boolean(await evaluate(`document.querySelector(".play-ending h2")?.textContent`)), '');

  // 一路强闯会累积代价，结算屏要把它写出来
  const costLine = await evaluate(`document.querySelector(".play-side-effect")?.textContent || ""`);
  check('结算屏显示代价', /代价/.test(costLine), costLine);
  check('代价有等级', Boolean(await evaluate(`document.querySelector(".play-side-effect")?.dataset.level`)));

  // 结局收集：结算屏要有格子（未登录/未存档时全是锁定态）
  const collection = await evaluate(`(() => {
    const grid = document.querySelector("#play-collection .ending-grid");
    const cells = grid ? grid.querySelectorAll(".ending-cell") : [];
    return {
      cells: cells.length,
      unlocked: grid ? grid.querySelectorAll('.ending-cell[data-unlocked="yes"]').length : 0,
      title: document.querySelector("#play-collection .play-collection-title")?.textContent || "",
    };
  })()`);
  check('结算屏有结局收集', collection.cells >= 2, JSON.stringify(collection));
  check('收集进度有分母', /结局收集\s*\d+\s*\/\s*\d+/.test(collection.title), collection.title);

  // 分享战绩：按钮存在（不点，避免动剪贴板）
  const shareBtn = await evaluate(`Boolean(document.querySelector('[data-play="share-result"]'))`);
  check('结算屏有分享战绩按钮', shareBtn === true);

  // 「接下来」引导：三个出口都在
  const nextLinks = await evaluate(
    `Array.from(document.querySelectorAll(".play-next [data-play]")).map((el) => el.dataset.play)`
  );
  check(
    '结算屏给出下一步',
    ['next-daily', 'next-playbook', 'next-generate'].every((id) => nextLinks.includes(id)),
    JSON.stringify(nextLinks)
  );

  // 这一局要被记下来：结局屏上的战绩行会从"第一局"变成"已记录 1 局"
  const recordLine = await waitFor(
    '对局被记录',
    () => evaluate(`(() => {
      const el = document.querySelector("#play-record");
      const text = el ? el.textContent : "";
      return /已记录\\s*\\d+\\s*局/.test(text) ? text : "";
    })()`),
    15000
  );
  check('结局屏显示本副本战绩', /已记录/.test(recordLine), recordLine);
  check('战绩里有失败计数', /失败\s*1\s*次/.test(recordLine), recordLine);

  // 回放：记录里存了完整选择序列，点开应能逐步重演
  const hasReplay = await waitFor(
    '回放入口出现',
    () => evaluate(`Boolean(document.querySelector("[data-replay-id]"))`),
    15000
  );
  check('结局屏有回放入口', hasReplay === true);

  await evaluate(`document.querySelector("[data-replay-id]").click()`);
  try {
    await waitFor('进入回放', () => evaluate(`document.body.dataset.currentView === "replay"`), 8000);
  } catch (err) {
    const diag = await evaluate(`(() => ({
      view: document.body.dataset.currentView,
      hasReplayControls: Boolean(document.querySelector(".replay-controls")),
      button: document.querySelector("[data-replay-id]")?.dataset.replayId,
    }))()`);
    console.log(`   诊断：${JSON.stringify(diag)}`);
    throw err;
  }
  check('进入回放视图', true);

  const replayStart = await evaluate(`document.querySelector(".replay-progress")?.textContent`);
  check('回放停在开局', replayStart.trim().startsWith('0 /'), String(replayStart));

  /**
   * 点「下一步」并等进度真的变了再点下一次。
   * 以前是 250ms 死等，全量串跑、机器有负载时第二次点击会落在重渲染的空档里，
   * 结果只推进了一步、断言 '2 /' 失败——这就是那两条偶发失败的来源之一。
   */
  const replayStepOnce = async () => {
    const before = await evaluate(`document.querySelector(".replay-progress")?.textContent || ""`);
    await evaluate(`document.querySelector('[data-replay="next"]').click()`);
    return waitFor(
      '回放推进',
      async () => {
        const now = await evaluate(`document.querySelector(".replay-progress")?.textContent || ""`);
        return now && now !== before ? now : "";
      },
      8000,
      150
    );
  };

  await replayStepOnce();
  await replayStepOnce();
  const replayStep2 = await evaluate(`document.querySelector(".replay-progress")?.textContent`);
  check('下一步能推进', replayStep2.trim().startsWith('2 /'), String(replayStep2));

  await evaluate(`document.querySelector('[data-replay="end"]').click()`);
  const replayEndedOk = await waitFor(
    '回放跳到结算',
    () => evaluate(`Boolean(document.querySelector(".play-ending"))`),
    8000,
    150
  ).catch(() => false);
  check('跳到结算能看到结局', replayEndedOk === true);

  await evaluate(`document.querySelector('[data-replay="exit"]').click()`);
  await waitFor('退出回放', () => evaluate(`document.body.dataset.currentView === "play"`), 10000);
  check('能退出回放回到试玩', true);

  // 再来一次要复位
  await evaluate(`document.querySelector('[data-play="restart"]').click()`);
  await waitFor(
    '重开回到可行动',
    () => evaluate(`document.querySelectorAll("[data-play-choice]").length === 3 && !document.querySelector(".play-ending")`),
    10000
  ).catch(() => {});
  const restarted = await evaluate(`(() => ({
    ended: Boolean(document.querySelector(".play-ending")),
    choices: document.querySelectorAll("[data-play-choice]").length,
  }))()`);
  check('再来一次回到可行动状态', restarted.ended === false && restarted.choices === 3, JSON.stringify(restarted));

  // 键盘快捷键：重开一局后用数字键推进（放在这里，避免破坏前面的结算断言）
  await evaluate(`document.querySelector('[data-play="restart"]')?.click()`);
  // 等重开真的渲染完再按键：死等 500ms 在机器有负载时会按到旧页面上，键就白按了
  await waitFor(
    '重开后按钮就绪',
    () =>
      evaluate(
        `document.querySelectorAll("[data-play-choice]").length >= 3 && Boolean(document.querySelector(".play-sub"))`
      ),
    10000,
    150
  ).catch(() => {});
  const beforeKey = await evaluate(`document.querySelector(".play-sub")?.textContent || ""`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: '2', code: 'Digit2', windowsVirtualKeyCode: 50, text: '2' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: '2', code: 'Digit2', windowsVirtualKeyCode: 50 });
  const keyChanged = await waitFor(
    '按键推进回合',
    async () => {
      const now = await evaluate(`document.querySelector(".play-sub")?.textContent || ""`);
      return now && now !== beforeKey ? now : "";
    },
    8000,
    150
  ).catch(() => "");
  check('键盘 1/2/3 能推进回合', Boolean(beforeKey) && Boolean(keyChanged), `${beforeKey} -> ${keyChanged || beforeKey}`);

  // 道具：接着当前这一局，观察满 4 回合应该捡到东西，并多出第 4 个选项
  const items = await evaluate(`(async () => {
    const click = (id) => {
      const btn = document.querySelector('[data-play-choice="' + id + '"]');
      if (btn) btn.click();
      return Boolean(btn);
    };
    for (let i = 0; i < 4; i += 1) {
      click('observe');
      await new Promise((r) => setTimeout(r, 260));
    }
    return {
      inventory: document.querySelectorAll('.play-inventory .play-item').length,
      choices: Array.from(document.querySelectorAll('[data-play-choice]')).map((el) => el.dataset.playChoice),
      logHasItem: Array.from(document.querySelectorAll('.play-log-line')).some((el) => el.dataset.kind === 'item'),
    };
  })()`);
  check('观察够回合能捡到道具', items.inventory >= 1, JSON.stringify(items));
  check('有道具时多出用道具选项', items.choices.includes('useItem'), JSON.stringify(items.choices));
  check('过程里有拾取记录', items.logHasItem === true, JSON.stringify(items));

  // 回到副本
  await evaluate(`document.querySelector('[data-play="back"]').click()`);
  await waitFor('回到工作台', () => evaluate(`document.body.dataset.currentView === "workbench"`), 10000);
  check('能回到工作台', (await evaluate(`document.body.dataset.currentView`)) === 'workbench');
}

console.log('== 每日副本 ==');
{
  await waitFor('今日副本卡片出现', () => evaluate(`Boolean(document.querySelector("#daily-banner"))`), 15000);
  const banner = await evaluate(`(() => ({
    title: document.querySelector("#daily-banner h3")?.textContent,
    meta: document.querySelector("#daily-banner .daily-meta")?.textContent,
    button: Boolean(document.querySelector('[data-action="daily-play"]')),
  }))()`);
  check('工作台有今日副本卡片', Boolean(banner.title), JSON.stringify(banner));
  check('卡片带全站战况', Boolean(banner.meta), String(banner.meta));
  check('卡片有挑战按钮', banner.button === true);

  await evaluate(`document.querySelector('[data-action="daily-play"]').click()`);
  await waitFor('进入每日挑战', () => evaluate(`!!document.querySelector(".play-shell")`), 20000);
  const dailyHeader = await evaluate(`document.querySelector(".play-head .eyebrow")?.textContent || ""`);
  check('挑战页标注 DAILY', /DAILY/.test(dailyHeader), dailyHeader);

  // 打两下确认能记到"今天"（结算后战绩行会给全站口径）
  await evaluate(`document.querySelector('[data-play-choice="force"]')?.click()`);
  await sleep(400);
  await evaluate(`document.querySelector('[data-play-choice="force"]')?.click()`);
  await sleep(600);

  await evaluate(`document.querySelector('[data-play="back"]')?.click()`);
  await waitFor('回到工作台', () => evaluate(`document.body.dataset.currentView === "workbench"`), 10000);
  check('退出挑战回到工作台', (await evaluate(`document.body.dataset.currentView`)) === 'workbench');
}

console.log('== 战绩册（未登录但留有游客记录）==');
{
  await evaluate(`document.querySelector('[data-nav="playbook"]').click()`);
  await waitFor('战绩册渲染', () => evaluate(`document.body.dataset.currentView === "playbook"`), 10000);

  // 游客也有隐藏账号：前面生成并试玩过，所以这里通常已经有记录；
  // 没有记录时应该给引导，两种状态都算正常。
  const state = await waitFor(
    '战绩册有内容',
    () => evaluate(`(() => {
      const rows = document.querySelectorAll(".playbook-row");
      if (rows.length) {
        return { kind: "rows", count: rows.length, hasRate: /通关率/.test(document.body.innerText) };
      }
      const empty = document.querySelector(".playbook-empty");
      if (empty) return { kind: "empty", hint: /试玩|挑战/.test(empty.innerText) };
      return null;
    })()`),
    15000
  );
  check('未登录也能进战绩册', state.kind === 'rows' || state.kind === 'empty', JSON.stringify(state));
  check('有记录就展示通关率', state.kind !== 'rows' || state.hasRate === true, JSON.stringify(state));

  // 停在战绩册上不能一直拉接口：以前「渲染 → 拉汇总 → 重绘 → 再拉」无限循环，每秒几百个请求
  const polls = await evaluate(`(async () => {
    // 默认缓冲只有 250 条，满了就不再记，旧代码会被误判为「没再拉」
    performance.setResourceTimingBufferSize(100000);
    performance.clearResourceTimings();
    const entries = () => performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/plays/summary')).length;
    await new Promise((r) => setTimeout(r, 300));
    const before = entries();
    await new Promise((r) => setTimeout(r, 2000));
    return entries() - before;
  })()`);
  check('停在战绩册 2 秒内不重复拉汇总', polls <= 1, `${polls} 次`);

  await evaluate(`document.querySelector('[data-nav="workbench"]').click()`);
  await sleep(500);
}

console.log('== 减少动效偏好 ==');
{
  // 模拟系统开启「减少动态效果」，动效时长应被压到接近 0
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(300);
  const duration = await evaluate(`(() => {
    const el = document.querySelector('.console-caret') || document.querySelector('button') || document.body;
    const s = getComputedStyle(el);
    return { anim: s.animationDuration, trans: s.transitionDuration };
  })()`);
  check('减少动效时动画被压到极短', String(duration.anim).startsWith('0.00001') || parseFloat(duration.anim) < 0.05, JSON.stringify(duration));
  await send('Emulation.setEmulatedMedia', { features: [] });
}

console.log('== 每日副本跨天 ==');
{
  const banner = await evaluate(`document.querySelector('#daily-banner')?.textContent || ''`);
  check('工作台有每日副本横幅', /DAILY/.test(banner), banner.slice(0, 40));

  // 横幅日期文案应该等于今天（按北京时间）
  const shownDay = await evaluate(`document.querySelector('#daily-banner .daily-kicker')?.textContent || ''`);
  const today = await evaluate(`new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())`);
  check('横幅写的是今天', shownDay.includes(today), `${shownDay} vs ${today}`);
}
console.log('== 断网提示 ==');
{
  // CDP 的 Network.emulateNetworkConditions 能让 navigator.onLine 变 false
  await send('Network.enable');
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await evaluate(`window.dispatchEvent(new Event('offline'))`);
  const shown = await waitFor('断网提示出现', () => evaluate(`document.querySelector('.offline-banner')?.textContent || ''`), 8000);
  check('断网时出现提示', /网络/.test(shown), String(shown));

  await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await evaluate(`window.dispatchEvent(new Event('online'))`);
  await sleep(600);
  check('恢复后提示消失', (await evaluate(`!document.querySelector('.offline-banner')`)) === true);
}

console.log('== 移动端真实设备适配 ==');
{
  // 模拟 iPhone 视口（含安全区不可用时的退化路径）
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await evaluate(`document.querySelector('[data-nav="workbench"]').click()`);
  await sleep(800);

  const styles = await evaluate(`(() => {
    const actions = getComputedStyle(document.querySelector('.form-actions'));
    const root = getComputedStyle(document.querySelector('#view-root'));
    return {
      actionsPosition: actions.position,
      actionsBottom: actions.paddingBottom,
      rootPaddingBottom: root.paddingBottom,
      bodyMinHeight: getComputedStyle(document.body).minHeight,
    };
  })()`);
  check('移动端主按钮吸底', styles.actionsPosition === 'sticky', JSON.stringify(styles));
  check('底部留出安全区', parseFloat(styles.rootPaddingBottom) >= 28, styles.rootPaddingBottom);

  // 键盘态：手动打标记，吸底应失效（避免压住输入框）
  await evaluate(`document.body.dataset.keyboard = 'open'`);
  await sleep(200);
  const kb = await evaluate(`getComputedStyle(document.querySelector('.form-actions')).position`);
  check('键盘弹起时吸底取消', kb === 'static', String(kb));
  await evaluate(`document.body.dataset.keyboard = 'closed'`);

  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
}
console.log('== 手机布局 ==');
{
  // 按 iPhone 尺寸模拟，检查横向溢出——这是手机端最常见的破版
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  // 前面的交互把页面滚下去了，量布局前先回顶部，否则 top 会是负值
  await evaluate(`window.scrollTo(0, 0)`);
  await sleep(500);

  const overflow = await evaluate(`document.documentElement.scrollWidth - window.innerWidth`);
  check('手机宽度下没有横向溢出', overflow <= 1, `溢出 ${overflow}px`);

  const buttonVisible = await evaluate(`(() => {
    const el = document.querySelector("#generate-button");
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom <= window.innerHeight + 1;
  })()`);
  check('生成按钮在首屏内可见', buttonVisible === true);

  const layout = await evaluate(`(() => {
    const sb = document.querySelector(".sidebar");
    const r = sb.getBoundingClientRect();
    return {
      width: Math.round(r.width),
      height: Math.round(r.height),
      top: Math.round(r.top),
      viewport: window.innerWidth,
      hidden: r.width < 1 || getComputedStyle(sb).visibility === "hidden",
    };
  })()`);
  // 窄屏的设计是「侧栏重排成整宽顶部导航条」，不是隐藏。
  // 所以这里接受两种合理形态：真隐藏，或者整宽横向条（顶部对齐）。
  const reflowedBar = layout.width >= layout.viewport - 2 && layout.height > 0 && layout.top >= -1;
  check('窄屏下侧栏重排为顶部导航条', layout.hidden || reflowedBar, JSON.stringify(layout));

  const navUsable = await evaluate(`(() => {
    const btn = document.querySelector('[data-nav="cases"]');
    if (!btn) return false;
    const r = btn.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.top >= 0 && r.left >= 0;
  })()`);
  check('窄屏下导航按钮仍可点击', navUsable === true);

  // 手机上顺序必须是 表单 → 构造过程 → 预览 → 热门推荐。
  // 热门推荐被移进左栏后靠 display:contents + order 重排，
  // 一旦这块失效，用户会先看到"推荐"卡片而看不到自己刚生成的副本。
  const mobileOrder = await evaluate(`(() => {
    const y = (sel) => {
      const el = document.querySelector(sel);
      return el ? Math.round(el.getBoundingClientRect().top + window.scrollY) : null;
    };
    return { form: y(".builder-panel"), preview: y("#case-preview"), recent: y(".recent-section") };
  })()`);
  check(
    '窄屏顺序：表单 → 预览 → 热门推荐',
    mobileOrder.form < mobileOrder.preview && mobileOrder.preview < mobileOrder.recent,
    JSON.stringify(mobileOrder)
  );
}

console.log('== 手机端生成后要能看见结果 ==');
{
  // 实测踩到的问题：状态条和预览面板长在表单下方约两屏，
  // 手机上点了生成后什么都不动，用户以为没反应（"手机无法预览"）。
  // 修法是生成开始/结束时把预览滚进视口，这里验证它真的发生了。
  await evaluate(`window.scrollTo(0, 0)`);
  await sleep(300);

  // 用预览面板量而不是状态条：状态条 idle 时是 hidden，矩形为 0×0 会误判
  const previewBefore = await evaluate(`(() => {
    const el = document.querySelector("#case-preview");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), inView: r.top >= 0 && r.top < window.innerHeight };
  })()`);
  check('生成前预览面板在视口外（这正是问题所在）', previewBefore?.inView === false, JSON.stringify(previewBefore));

  await evaluate(`document.querySelector("#generate-button").click()`);
  await sleep(1500);

  const previewAfter = await evaluate(`(() => {
    const el = document.querySelector("#case-preview");
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), inView: r.top >= -2 && r.top < window.innerHeight };
  })()`);
  check('生成中预览自动滚进视口', previewAfter.inView === true, JSON.stringify(previewAfter));

  await waitFor(
    '生成结束',
    () => evaluate(`["success","error","timeout","demo","malformed"].includes(document.querySelector("#generate-status")?.dataset.state)`),
    40000
  );

  const finalVisible = await evaluate(`(() => {
    const el = document.querySelector("#case-title");
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.top <= window.innerHeight;
  })()`);
  check('生成完成后结果标题在视口内', finalVisible === true, String(finalVisible));
}

/* 手机端试玩：这是手机上真正会花时间的地方，之前只测过桌面宽度。
   两个重点：一是别横向破版；二是别给物理键盘的提示（用户找不到那个键）。 */

/* 封面不能是 "undefined"：模型生成的副本没有 record.image 字段，
   旧代码直接拼 record.image，浏览器会去请求 /undefined 显示破图。
   分享页是别人点进来的第一屏，破图最伤。 */
console.log('== 预览封面不留破图 ==');
{
  const cover = await evaluate(`(() => {
    const img = document.querySelector("#case-image");
    if (!img) return { missing: true };
    const src = img.getAttribute("src") || "";
    return {
      src,
      bad: src === "undefined" || src.endsWith("/undefined"),
      complete: img.complete,
      natural: img.naturalWidth,
    };
  })()`);
  check('封面地址不是 undefined', cover.bad !== true, JSON.stringify(cover));
  check('封面确实加载出来了', cover.natural > 0, JSON.stringify(cover));

  const brokenAll = await evaluate(`Array.from(document.images)
    .filter((i) => (i.getAttribute('src') || '').trim().length > 0 && i.complete && i.naturalWidth === 0)
    .map((i) => i.getAttribute('src'))`);
  check('页面上没有加载失败的图', brokenAll.length === 0, JSON.stringify(brokenAll));
}

console.log('== 手机端试玩 ==');
{
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await evaluate(`window.scrollTo(0, 0)`);
  await sleep(300);

  const entered = await evaluate(`(() => {
    const btn = document.querySelector('[data-action="play"]');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  if (!entered) {
    check('手机端能进入试玩', false, '找不到试玩按钮');
  } else {
    await waitFor('手机端试玩渲染', () => evaluate(`!!document.querySelector(".play-shell")`), 15000);

    const mobilePlay = await evaluate(`(() => {
      const scrollX = document.documentElement.scrollWidth - window.innerWidth;
      const hint = document.querySelector(".play-hint")?.textContent || "";
      const choices = Array.from(document.querySelectorAll("[data-play-choice]")).map((el) => {
        const r = el.getBoundingClientRect();
        return { h: Math.round(r.height), right: Math.round(r.right), left: Math.round(r.left) };
      });
      const scene = document.querySelector(".play-scene-text")?.getBoundingClientRect();
      return { scrollX, hint, choices, sceneRight: scene ? Math.round(scene.right) : null, vw: window.innerWidth };
    })()`);

    check('手机端试玩没有横向溢出', mobilePlay.scrollX <= 1, `溢出 ${mobilePlay.scrollX}px`);
    check('触屏上不给键盘快捷键提示', !mobilePlay.hint.includes('按 1'), mobilePlay.hint);
    check('触屏提示改成点击引导', mobilePlay.hint.includes('点'), mobilePlay.hint);
    const tappable = mobilePlay.choices.length > 0
      && mobilePlay.choices.every((c) => c.h >= 40 && c.left >= -1 && c.right <= mobilePlay.vw + 1);
    check('行动按钮在手机上够大且不出屏', tappable, JSON.stringify(mobilePlay.choices));
    check(
      '场景文字没有越界',
      mobilePlay.sceneRight === null || mobilePlay.sceneRight <= mobilePlay.vw + 1,
      `${mobilePlay.sceneRight} / ${mobilePlay.vw}`
    );

    // 点一下，确认手机上真的能推进（不是只有键盘能用）
    const beforeLog = await evaluate(`document.querySelector(".play-log")?.textContent?.length || 0`);
    await evaluate(`document.querySelector("[data-play-choice]").click()`);
    await sleep(600);
    const afterLog = await evaluate(`document.querySelector(".play-log")?.textContent?.length || 0`);
    check('手机上点选项能推进', afterLog !== beforeLog, `${beforeLog} → ${afterLog}`);
  }

  // 复原：后面的用例按桌面宽度和键盘交互写
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await evaluate(`document.querySelector('[data-nav="workbench"]').click()`);
  await sleep(400);
}


console.log('== 320px 小屏 ==');
{
  // iPhone SE 一代 / 老安卓是 320 宽，原来 html 的 min-width:360 会强制横向滚动
  await send('Emulation.setDeviceMetricsOverride', {
    width: 320,
    height: 568,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await evaluate(`window.scrollTo(0, 0)`);
  await sleep(500);

  const layout = await evaluate(`({
    inner: window.innerWidth,
    scroll: document.documentElement.scrollWidth,
    minWidth: getComputedStyle(document.documentElement).minWidth,
  })`);
  check('320 宽下没有横向溢出', layout.scroll <= layout.inner, JSON.stringify(layout));
  check('html 最小宽度已放宽到 320', layout.minWidth === '320px', layout.minWidth);

  await send('Emulation.clearDeviceMetricsOverride');
  await sleep(300);
}

console.log('== 演示模式：没有模型服务时的回退 ==');
{
  // 起第二个实例，故意不给 LLM 配置，模拟"服务端没接模型"
  const demoPort = APP_PORT + 1;
  const demoApp = spawn(process.execPath, [join('server', 'server.mjs')], {
    stdio: 'inherit',
    env: {
      ...process.env,
      LLM_BASE_URL: '',
      LLM_KEY: '',
      LLM_MODEL: '',
      PORT: String(demoPort),
      HOST: '127.0.0.1',
    },
  });
  children.push(demoApp);

  await waitFor('演示实例就绪', async () => {
    const res = await fetch(`http://127.0.0.1:${demoPort}/api/health`);
    const json = await res.json();
    return json.configured === false;
  }, 15000);

  await send('Page.navigate', { url: `http://127.0.0.1:${demoPort}/` });
  await sleep(1200);
  await waitFor('演示实例界面就绪', () => evaluate(`!!document.querySelector("#generate-button")`), 15000);

  const badge = await evaluate(`document.querySelector(".model-live")?.textContent.trim()`);
  check('侧栏显示静态演示', /静态演示|演示模式/.test(badge || ''), badge);

  const bannerVisible = await evaluate(`document.querySelector("#demo-banner")?.hidden === false`);
  check('演示横幅可见', bannerVisible === true);

  await evaluate(`document.querySelector("#generate-button").click()`);
  await waitFor(
    '回退到演示生成',
    () => evaluate(`document.querySelector("#generate-status")?.dataset.state === "demo"`),
    15000
  );
  const demoText = await evaluate(`document.querySelector("#generate-status .status-text").textContent`);
  check('状态条说明未调用模型', demoText.includes('未调用模型') || demoText.includes('演示'), demoText.slice(0, 40));

  const stillHasPreview = await evaluate(`!!document.querySelector("#case-title")?.textContent`);
  check('回退后仍有可用预览', stillHasPreview === true);

  const draft = await evaluate(`document.querySelector("#draft-label").textContent`);
  check('预览标注为演示样例', draft.includes('演示'), draft);

  // 回到带服务的实例，确认后续断言环境干净
  await send('Page.navigate', { url: `http://127.0.0.1:${APP_PORT}/` });
  await sleep(1200);

  // 同一浏览器已经看过引导，重新加载不该再弹
  const noRepeat = await evaluate(`Boolean(document.querySelector("#welcome-mask"))`);
  check('刷新后不再弹引导', noRepeat === false, String(noRepeat));
}

console.log('== 对比度（WCAG AA）==');
{
  // 算法与 tools/audit-contrast.mjs 一致：浏览器算最终色，才能算准层叠
  const CONTRAST_SCAN = `(() => {
    const parse = (c) => {
      const m = String(c).match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const p = m[1].split(',').map((x) => parseFloat(x.trim()));
      return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
    };
    const lum = ({ r, g, b }) => {
      const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const bgOf = (el) => {
      let node = el, acc = null;
      while (node && node !== document.documentElement) {
        const s = getComputedStyle(node);
        const c = parse(s.backgroundColor);
        if (c && c.a > 0) { acc = acc ? over(acc, c) : c; if (c.a >= 0.99) return acc; }
        node = node.parentElement;
      }
      const root = parse(getComputedStyle(document.body).backgroundColor) || { r: 12, g: 11, b: 14, a: 1 };
      return acc ? over(acc, root.a >= 0.99 ? root : { r: 12, g: 11, b: 14, a: 1 }) : root;
    };
    const bad = [];
    document.querySelectorAll('body *').forEach((el) => {
      if (el.closest('[hidden]')) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      const s = getComputedStyle(el);
      if (s.visibility === 'hidden' || s.display === 'none' || parseFloat(s.opacity) === 0) return;
      const hasText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!hasText) return;
      const fg = parse(s.color);
      if (!fg) return;
      const bg = bgOf(el);
      const r = ratio(over(fg, bg), bg);
      const size = parseFloat(s.fontSize);
      const large = size >= 24 || (parseInt(s.fontWeight, 10) >= 700 && size >= 18.66);
      const need = large ? 3 : 4.5;
      if (r < need) bad.push({ text: el.textContent.trim().slice(0, 24), color: s.color, size, ratio: Math.round(r * 100) / 100, need, cls: String(el.className || '').slice(0, 30) });
    });
    return bad;
  })()`;

  const views = ['workbench', 'cases', 'rules', 'guide', 'playbook'];
  for (const view of views) {
    await evaluate(`document.querySelector('[data-nav="${view}"]').click()`);
    await sleep(700);
    const bad = await evaluate(CONTRAST_SCAN);
    check(`${view} 视图文字对比度达标`, bad.length === 0, JSON.stringify(bad.slice(0, 3)));
  }
  await evaluate(`document.querySelector('[data-nav="workbench"]').click()`);
  await sleep(500);
}
console.log('== 续写系列 ==');
{
  const seriesBtn = await evaluate(`Boolean(document.querySelector('[data-action="series"]'))`);
  check('预览有续写按钮', seriesBtn === true);

  const afterClick = await evaluate(`(() => {
    document.querySelector('[data-action="series"]').click();
    const banner = document.querySelector('#series-banner');
    return {
      view: document.body.dataset.currentView,
      visible: banner ? !banner.hidden : false,
      text: banner?.textContent || '',
    };
  })()`);
  check('点续写回到工作台', afterClick.view === 'workbench', afterClick.view);
  check('显示接续横幅', afterClick.visible === true, JSON.stringify(afterClick));
  check('横幅写明前作', afterClick.text.length > 2, afterClick.text.slice(0, 40));

  const cancelled = await evaluate(`(() => {
    document.querySelector('[data-action="series-clear"]')?.click();
    const banner = document.querySelector('#series-banner');
    return { hidden: banner ? banner.hidden : null, text: banner?.textContent || '' };
  })()`);
  check('能取消接续', cancelled.hidden === true && cancelled.text === '', JSON.stringify(cancelled));
}
console.log('== 导出文件 ==');
{
  // 截获 createObjectURL / a.click，验证确实生成了一个带文件名的下载
  const result = await evaluate(`(() => {
    let captured = null;
    const origCreate = URL.createObjectURL;
    URL.createObjectURL = (blob) => { captured = { size: blob.size, type: blob.type }; return 'blob:mock'; };
    const origClick = HTMLAnchorElement.prototype.click;
    let downloaded = null;
    HTMLAnchorElement.prototype.click = function () { downloaded = this.download; };
    const btn = document.querySelector('[data-action="download"]');
    if (!btn) return { error: 'no-button' };
    btn.click();
    URL.createObjectURL = origCreate;
    HTMLAnchorElement.prototype.click = origClick;
    return { captured, downloaded };
  })()`);

  check('有导出按钮并能触发', !result.error, JSON.stringify(result));
  check('导出的文件是 Markdown', result.captured && /markdown/.test(result.captured.type), JSON.stringify(result.captured));
  check('导出内容非空', result.captured && result.captured.size > 200, String(result.captured?.size));
  check('文件名带 .md 后缀', /\.md$/.test(result.downloaded || ''), String(result.downloaded));
}
console.log('== 内容自检提示 ==');
{
  // 无警告时容器应隐藏
  const hiddenByDefault = await evaluate(`document.querySelector('#content-warnings')?.hidden !== false`);
  check('没有警告时不显示', hiddenByDefault === true, String(hiddenByDefault));

  // 容器存在于预览面板里（没有它，服务端返回的 warnings 无处显示）
  const exists = await evaluate(`Boolean(document.querySelector('#content-warnings'))`);
  check('预览里有自检容器', exists === true);

  // 塞一条内容进去，验证可见性与文案渲染
  const shown = await evaluate(`(() => {
    const box = document.querySelector('#content-warnings');
    if (!box) return null;
    box.hidden = false;
    box.innerHTML = '<span class="warn-label">自检提示</span><p>测试文案</p>';
    return { display: getComputedStyle(box).display, text: box.textContent };
  })()`);
  check('容器显示后能看到文案', shown && shown.display !== 'none' && /测试文案/.test(shown.text), JSON.stringify(shown));

  // 复原，别影响后续视图
  await evaluate(`(() => { const b = document.querySelector('#content-warnings'); if (b) { b.hidden = true; b.innerHTML = ''; } return true; })()`);
}
console.log('== v4「它」：答问卷 → 被它叫出名字 → 背叛 → 揭示 → 回放 → 清除答案 ==');
{
  // 干净开局：清掉中途存档，回工作台再进试玩
  await evaluate(`(() => { Object.keys(localStorage).filter((k) => k.startsWith('qilu-play-')).forEach((k) => localStorage.removeItem(k)); document.querySelector('[data-nav="workbench"]')?.click(); return true; })()`);
  await waitFor('回到工作台', () => evaluate(`document.body.dataset.currentView === "workbench"`), 10000);
  await evaluate(`document.querySelector('[data-action="play"]').click()`);
  await waitFor('进入试玩', () => evaluate(`!!document.querySelector(".play-shell")`), 15000);
  check('开局有「它知道你」入口', Boolean(await evaluate(`document.querySelector('[data-play="profile"]')`)));
  await evaluate(`document.querySelector('[data-play="profile"]').click()`);
  await waitFor('问卷出现', () => evaluate(`!!document.querySelector("#quiz-form")`), 10000);
  await evaluate(`(() => {
    const set = (n, v) => { const el = document.querySelector('#quiz-form input[name="' + n + '"]'); el.value = v; };
    set('floor', '7'); set('sound', '滴水声'); set('name', '阿杰<img src=x onerror=alert(1)>'); set('road', '梧桐路');
    // 记下之后所有请求体：答案一个字都不能出这台设备
    window.__bodies = [];
    const f = window.fetch;
    window.fetch = (u, o) => { window.__bodies.push(String(u) + ' ' + String(o?.body || '')); return f(u, o); };
    document.querySelector('[data-quiz="submit"]').click();
    return true;
  })()`);
  await waitFor('答完进入试玩', () => evaluate(`!!document.querySelector(".play-shell")`), 10000);
  const stored = await evaluate(`JSON.parse(localStorage.getItem('qilu-profile-v1') || 'null')`);
  check('答案只存在本机，且已清洗', stored && stored.name && !/[<>=]/.test(stored.name) && stored.road === '梧桐路', JSON.stringify(stored));

  // 一路照它的话做：最容易被背叛
  const seen = await evaluate(`(async () => {
    const out = { marks: [], betrayOverlay: false, ai: false, turns: 0 };
    for (let i = 0; i < 30; i += 1) {
      if (document.querySelector('.play-ending')) break;
      if (document.querySelector('.play-choices[data-busy="true"]')) { await new Promise((r) => setTimeout(r, 120)); i -= 1; continue; }
      document.querySelectorAll('mark.known').forEach((m) => out.marks.push(m.textContent));
      if (/模型推演/.test(document.querySelector('.adv-hud-mode')?.textContent || '')) out.ai = true;
      const adviceLabel = document.querySelector('.play-voice-hint b')?.textContent?.trim();
      const buttons = Array.from(document.querySelectorAll('[data-play-choice]'));
      const pick = buttons.find((b) => adviceLabel && b.querySelector('.play-choice-label').textContent.trim() === adviceLabel)
        || buttons.find((b) => b.dataset.playChoice === 'observe') || buttons[0];
      if (!pick) break;
      pick.click();
      out.turns += 1;
      await new Promise((r) => setTimeout(r, 350));
      const ov = document.querySelector('.adv-overlay');
      if (ov) { if (ov.dataset.kind === 'betray') out.betrayOverlay = true; ov.click(); }
    }
    out.ended = Boolean(document.querySelector('.play-ending'));
    return out;
  })()`);
  check('这一局打完了', seen.ended, JSON.stringify(seen));
  check('接了模型时由模型推演「它」', seen.ai === true);
  check('它在中后期用到了你的答案（屏幕上）', seen.marks.some((m) => /阿杰|梧桐路|滴水声|7/.test(m)), JSON.stringify(seen.marks.slice(0, 6)));
  check('答案里的标记没有被当成 HTML', !(await evaluate(`Boolean(document.querySelector('.play-shell img[src="x"]'))`)));
  check('一路照做：背叛演出出现', seen.betrayOverlay === true, JSON.stringify(seen));
  const reveal = await evaluate(`(() => {
    const el = document.querySelector('.play-reveal');
    return el ? { text: el.textContent, rows: el.querySelectorAll('.reveal-row').length, betrayed: el.dataset.betrayed, acts: el.querySelectorAll('.reveal-acts li').length } : null;
  })()`);
  check('结局揭示：它骗了你什么', reveal && /它骗了你什么/.test(reveal.text) && reveal.rows >= 1, JSON.stringify(reveal)?.slice(0, 160));
  check('揭示：标出背叛', reveal?.betrayed === '1');
  check('揭示：列出它每回合的真实行动', reveal && reveal.acts >= 2);
  const bodies = await evaluate(`window.__bodies.join('\\n')`);
  check('整局没有任何请求带出答案', !/阿杰|梧桐路|滴水声/.test(bodies), bodies.slice(0, 200));
  check('对局记录带上了「它」的回放数据', /"adversary":\{"slots":\[/.test(bodies));

  // 回放：能看到它每一步的真实行动
  await waitFor('最近对局出现', () => evaluate(`Boolean(document.querySelector('[data-replay-id]'))`), 10000).catch(() => false);
  if (await evaluate(`Boolean(document.querySelector('[data-replay-id]'))`)) {
    await evaluate(`document.querySelector('[data-replay-id]').click()`);
    await waitFor('回放视图', () => evaluate(`document.body.dataset.currentView === "replay"`), 10000);
    await evaluate(`document.querySelector('[data-replay="next"]').click()`);
    await sleep(200);
    check('回放显示它这一步做了什么', Boolean(await evaluate(`document.querySelector('.replay-it')?.textContent.includes('它')`)));
    await evaluate(`document.querySelector('[data-replay="end"]').click()`);
    await sleep(200);
    check('回放到结尾：揭示与当时一致', (await evaluate(`document.querySelector('.play-reveal')?.dataset.betrayed`)) === '1');
    await evaluate(`document.querySelector('[data-replay="exit"]').click()`);
    await waitFor('退出回放', () => evaluate(`document.body.dataset.currentView === "play"`), 10000);
  } else {
    // 本地副本（没存云端）不进「最近对局」；回放在 browser-auth 的云端/分享副本上验
    console.log('  · 本地副本没有云端对局记录，回放留给 browser-auth 验');
  }

  // 清除我的答案
  await evaluate(`document.querySelector('[data-play="profile"]').click()`);
  await waitFor('问卷出现', () => evaluate(`!!document.querySelector('[data-quiz="clear"]')`), 10000);
  await evaluate(`document.querySelector('[data-quiz="clear"]').click()`);
  await waitFor('清除后回到试玩', () => evaluate(`!!document.querySelector(".play-shell")`), 10000);
  const cleared = await evaluate(`({ p: localStorage.getItem('qilu-profile-v1'), skip: localStorage.getItem('qilu-profile-skipped'), text: document.querySelector('.play-shell').textContent })`);
  check('清除：本机答案删掉', cleared.p === null && cleared.skip === '1', JSON.stringify({ p: cleared.p, skip: cleared.skip }));
  check('清除：页面上不再出现答案', !/阿杰|梧桐路|滴水声/.test(cleared.text));
  await evaluate(`document.querySelector('[data-play="back"]').click()`);
  await waitFor('回到工作台', () => evaluate(`document.body.dataset.currentView === "workbench"`), 10000);
}

console.log('== 页面无 JS 异常 ==');
{
  check('没有未捕获异常或 console.error', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);

/* ─────────────────────────────────────── 收尾 ───────────────────────── */

try {
  ws.close();
} catch {
  /* ignore */
}
for (const child of children) {
  try {
    child.kill();
  } catch {
    /* ignore */
  }
}
await sleep(300);
try {
  rmSync(profile, { recursive: true, force: true });
} catch {
  /* 占用中就算了，临时目录系统会清 */
}
process.exitCode = fail === 0 ? 0 : 1;





















