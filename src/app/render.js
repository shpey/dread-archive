/**
 * render.js —— 视图切换与全局事件委托
 */
import { appState } from "./state.js";
import { crumb, icon, root } from "./dom.js";
import { genreProfiles } from "./samples.js";
import { ensureCaseAuditor, lockedParams } from "./service-config.js";
import { api, cancelIllustration, syncCloudCases } from "./account.js";
import { loadDailyStats } from "./daily.js";
import { loadCaseCollection } from "./play-record.js";
import { loadAccountOverview, loadPlaybook, playbookView } from "./playbook.js";
import { illustrateCurrent, illustrateOne } from "./art.js";
import { probeService } from "./service.js";
import { esc, showToast } from "./markup.js";
import { accountView, casebookView, guideView, indexEntries, modelView, rulesView, workbenchView } from "./views.js";
import { bindAccount } from "./account-view.js";
import { bindWorkbench, updatePreview, viewNames } from "./workbench.js";
import { exportCurrentRecordHtml } from "./export.js";
import { openCreatorStudio } from "./creator-studio.js";
import { bindAccountDangerZone } from "./account-danger.js";
import { bindCasebook } from "./casebook.js";
import { renderV2InteractiveEditor, syncV2DraftFromInputs } from "./v2-editor.js";

/**
 * @param {string} viewName
 * @param {{ refetch?: boolean }} [options] refetch=false：只用已有数据重绘，不再拉接口。
 *   数据加载完成后的重绘必须传它，否则「渲染 → 拉数据 → 渲染 → 拉数据…」会无限循环
 *  （战绩册以前就是这样：停在页面上每秒向 /api/plays/summary 发几百个请求）。
 */
export function renderView(viewName, { refetch = true } = {}) {
  // 换视图会重建整棵 DOM，正在跑的配图轮次必须作废（否则它会往旧节点里塞图）
  cancelIllustration();
  const views = {
    workbench: workbenchView,
    cases: casebookView,
    rules: rulesView,
    guide: guideView,
    account: accountView,
    model: modelView,
    playbook: playbookView,
  };
  const view = views[viewName] || views.workbench;
  // 记住是哪个导航按钮触发的切换：渲染完要把焦点放回导航，不然键盘用户会掉到 body 上
  const triggeredByNav = document.activeElement?.closest?.("[data-nav]") || null;
  const activeNavName = triggeredByNav?.dataset?.nav || null;

  root.innerHTML = view();
  root.dataset.currentView = viewName;
  document.body.dataset.currentView = viewName;
  // 切视图回到顶部：从试玩/档案库回来时，页面还停在上一个视图的滚动位置会很难受
  window.scrollTo({ top: 0, behavior: "instant" });

  /**
   * 焦点管理。
   *
   * 整棵 DOM 被换掉之后，原来的焦点节点已经不存在，浏览器会把焦点丢回 body。
   * 键盘用户这时按 Tab 会从头开始，等于每次切页都要重走一遍导航。
   * 所以：从导航点进来的，焦点还给导航；其它情况送到主内容容器，
   * 让 Tab 从这个视图的第一站开始。
   */
  if (activeNavName && viewName !== "workbench") {
    const sameNav = document.querySelector(`.nav-item[data-nav="${viewName}"]`);
    if (sameNav) sameNav.focus();
  } else if (viewName !== "workbench") {
    root.focus({ preventScroll: true });
  }
  // 工作台要顺带拉一次今日副本的全站战况（失败不影响页面）
  if (viewName === "workbench") {
    loadDailyStats();
    loadCaseCollection();
  }
  if (viewName === "playbook" && refetch) loadPlaybook();
  if (viewName === "account") loadAccountOverview();
  crumb.textContent = viewNames[viewName] || viewNames.workbench;
  document.querySelectorAll("[data-nav]").forEach((button) => {
    const active = button.dataset.nav === viewName;
    button.classList.toggle("is-active", active && button.classList.contains("nav-item"));
    if (button.classList.contains("nav-item")) {
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
  });
  if (viewName === "workbench") bindWorkbench();
  if (viewName === "cases") bindCasebook();
  if (viewName === "account") {
    bindAccount();
    bindAccountDangerZone();
  }
  if (viewName === "model") {
    document.querySelector("#settings-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      // 这里不保存任何密钥（浏览器里本来就没有），只是重新探测服务端状态
      await probeService();
      showToast(appState.serviceState.ready ? `服务可用，当前模型：${appState.serviceState.model || "已配置"}` : "服务不可用，仍在演示模式。");
      renderView("model");
    });
  }
}

document.addEventListener("click", (event) => {
  const navButton = event.target.closest("[data-nav]");
  if (navButton) {
    const viewName = navButton.dataset.nav;
    renderView(viewName);
    if (window.innerWidth < 760) root.scrollIntoView({ behavior: "smooth", block: "start" });
  }
});

/**
 * 重画按钮用事件委托。
 *
 * 配图区在 updatePreview 里会被整块重绘（换副本、编辑保存后都会），
 * 逐个绑监听的话，重绘之后按钮就变哑巴了 —— 实测踩到过。
 * 挂在 root 上只绑一次，节点换多少批都有效。
 */
root.addEventListener("click", (event) => {
  const illustrateAll = event.target.closest('[data-action="illustrate"]');
  if (illustrateAll) {
    event.preventDefault();
    illustrateCurrent({ force: true });
    return;
  }
  const dlHtml = event.target.closest('[data-action="download-html"]');
  if (dlHtml) {
    event.preventDefault();
    exportCurrentRecordHtml();
    return;
  }
  const studio = event.target.closest('[data-action="creator-studio"]');
  if (studio) {
    event.preventDefault();
    openCreatorStudio();
    return;
  }
  const perspBtn = event.target.closest("[data-set-perspective]");
  if (perspBtn) {
    event.preventDefault();
    appState.previewPerspective = perspBtn.dataset.setPerspective || "creator";
    const panel = document.querySelector("#case-preview");
    if (panel) panel.dataset.perspective = appState.previewPerspective;
    document.querySelectorAll("[data-set-perspective]").forEach((b) =>
      b.classList.toggle("is-active", b.dataset.setPerspective === appState.previewPerspective)
    );
    showToast(appState.previewPerspective === "player" ? "已切至玩家探索视角（隐藏真相与剧透）。" : "已切至创作者档案视角（显示完整设定）。");
    return;
  }
  const lockBtn = event.target.closest("[data-lock-param]");
  if (lockBtn) {
    event.preventDefault();
    const key = lockBtn.dataset.lockParam;
    const labels = { dimension: "维度", style: "风格", type: "类型" };
    if (lockedParams.has(key)) lockedParams.delete(key);
    else lockedParams.add(key);
    const on = lockedParams.has(key);
    lockBtn.classList.toggle("is-locked", on);
    lockBtn.setAttribute("aria-pressed", String(on));
    lockBtn.textContent = on ? `已锁${labels[key]}` : `锁${labels[key]}`;
    return;
  }
  const inheritBtn = event.target.closest("[data-inherit-kind]");
  if (inheritBtn) {
    event.preventDefault();
    const kind = inheritBtn.dataset.inheritKind;
    const name = inheritBtn.dataset.inheritName || "";
    const genre = inheritBtn.dataset.inheritGenre || "horror";
    const from = inheritBtn.dataset.inheritFrom || "";
    const profile = genreProfiles[genre] || genreProfiles.horror;
    appState.currentCaseKey = null;
    appState.currentSettings = {
      ...appState.currentSettings,
      genre,
      dimension: profile.defaults?.dimension || profile.dimensions?.[0] || "现实层",
      style: profile.defaults?.style || profile.styles?.[0] || "中式恐怖",
      type: [profile.defaults?.type || profile.types?.[0] || "恐怖探索"],
      place: kind === "place" ? name : (profile.defaults?.place || profile.places?.[0] || ""),
      fear: kind === "rule" ? name : (profile.defaults?.fear || profile.sources?.[0] || ""),
    };
    renderView("workbench");
    const desc = document.querySelector("#description-input");
    if (desc) desc.value = `【世界观继承】承接《${from}》的${kind === "entity" ? "角色/实体" : kind === "place" ? "地点" : kind === "artifact" ? "遗产道具" : "机制"}「${name}」`;
    showToast(`已继承「${name}」到新副本工作台。`);
    return;
  }
  const auditBtn = event.target.closest('[data-action="run-audit"]');
  if (auditBtn) {
    event.preventDefault();
    const out = document.querySelector("#case-audit-output");
    if (!out || !appState.currentRecord) return;
    out.hidden = false;
    out.innerHTML = `<p class="v2-loading">正在运行 7 项逻辑审查与 4 类模拟玩家通关测试…</p>`;
    Promise.all([
      ensureCaseAuditor(),
      appState.playEngine ? Promise.resolve(appState.playEngine) : import("/play-engine.mjs").then((m) => (appState.playEngine = m)),
    ])
      .then(([auditor, engine]) => {
        const rep = auditor.auditCaseRecord(appState.currentRecord, engine);
        out.innerHTML = `<div class="audit-card">
          <div class="audit-head">
            <div><strong>质量审查报告 · 评级 ${esc(rep.grade)}（${rep.score} / 100）</strong><small>4 类模拟玩家覆盖 ${rep.reachableEndings.length} / ${rep.totalEndings} 个结局</small></div>
            <button class="plain-button" type="button" data-action="run-ai-review">${icon("pulse")}召唤 AI 独立审查 Agent</button>
          </div>
          <div class="audit-checks">${rep.checks.map((c) => `<span class="audit-pill ${c.ok ? "is-ok" : "is-warn"}">${c.ok ? "✓" : "!"} ${esc(c.label)} · ${esc(c.detail)}</span>`).join("")}</div>
          <div class="sim-grid">${rep.simulations.map((s) => `<div class="sim-card ${s.survived ? "is-pass" : "is-fail"}"><strong>${esc(s.label)}</strong><p>${esc(s.endingTitle)}（${s.turns} 回合）</p><small>线索 ${s.clue} · 状态 ${s.sanity}</small></div>`).join("")}</div>
          ${rep.issues.length ? `<ul class="audit-issues">${rep.issues.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : `<p class="audit-pass-note">全部逻辑检查与模拟通关验证通过，未发现明显死局或规则冲突。</p>`}
          <div id="ai-review-host" hidden></div>
        </div>`;
      })
      .catch(() => {
        out.innerHTML = `<p class="v2-loading">审查模块加载失败，请刷新重试。</p>`;
      });
    return;
  }
  const aiRevBtn = event.target.closest('[data-action="run-ai-review"]');
  if (aiRevBtn) {
    event.preventDefault();
    const host = document.querySelector("#ai-review-host");
    if (!host || !appState.currentRecord) return;
    aiRevBtn.disabled = true;
    host.hidden = false;
    host.innerHTML = `<p class="v2-loading">正在召唤独立对抗式 AI 审查 Agent（从 5 个维度找漏洞与套路）…</p>`;
    const key = appState.currentCaseKey || "preview";
    api(`/api/cases/${encodeURIComponent(key)}/ai-review`, {
      method: "POST",
      body: key === "preview" ? { record: appState.currentRecord } : {},
    })
      .then((res) => {
        const data = res?.data;
        if (!res?.ok || !data?.ok) {
          host.innerHTML = `<p class="v2-loading">${esc(data?.message || "AI 审查调用失败，请稍后重试。")}</p>`;
          return;
        }
        if (!data.aiReview) {
          host.innerHTML = `<p class="v2-loading">${esc(data.message || "未接入模型，仅展示本地确定性审查。")}</p>`;
          return;
        }
        const rv = data.aiReview;
        host.innerHTML = `<div class="ai-review-box">
          <div class="ai-review-top"><strong>AI 独立审查 Agent · ${rv.overallScore} / 100</strong><p>${esc(rv.verdict)}</p></div>
          ${rv.dimensions?.length ? `<div class="ai-dim-list">${rv.dimensions.map((d) => `<div class="ai-dim-row"><span>${esc(d.name)}</span><div class="ai-dim-bar"><i style="width:${d.score}%"></i></div><code>${d.score}</code><small>${esc(d.comment)}</small></div>`).join("")}</div>` : ""}
          ${rv.weaknesses?.length ? `<div class="ai-review-sec"><h5>发现的硬伤与漏洞</h5><ul>${rv.weaknesses.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></div>` : ""}
          ${rv.rewriteSuggestions?.length ? `<div class="ai-review-sec"><h5>可执行修改建议</h5><ul>${rv.rewriteSuggestions.map((s) => `<li>${esc(s)}</li>`).join("")}</ul></div>` : ""}
          ${rv.strengths?.length ? `<div class="ai-review-sec"><h5>亮点保留</h5><ul>${rv.strengths.map((s) => `<li>${esc(s)}</li>`).join("")}</ul></div>` : ""}
        </div>`;
      })
      .catch(() => {
        host.innerHTML = `<p class="v2-loading">网络异常，AI 审查未能完成。</p>`;
      })
      .finally(() => {
        aiRevBtn.disabled = false;
      });
    return;
  }
  const regenToggle = event.target.closest('[data-action="toggle-regen"]');
  if (regenToggle) {
    event.preventDefault();
    const out = document.querySelector("#case-regen-output");
    if (!out || !appState.currentRecord) return;
    if (!out.hidden && out.innerHTML) {
      out.hidden = true;
      return;
    }
    out.hidden = false;
    out.innerHTML = `<div class="v2-card regen-card">
      <div class="v2-editor-head">
        <strong>单模块 AI 局部重生成</strong>
        <small>${appState.currentCaseKey ? "改完自动校验、落盘并联动审查" : "提示：请先保存为云端副本后使用"}</small>
      </div>
      <div class="regen-sections" role="group" aria-label="选择重生成模块">
        <button class="choice-chip is-active" type="button" data-regen-sec="rules">核心入场规则</button>
        <button class="choice-chip" type="button" data-regen-sec="entities">关键角色与实体</button>
        <button class="choice-chip" type="button" data-regen-sec="choices_endings">关键抉择与结局</button>
        <button class="choice-chip" type="button" data-regen-sec="world">世界观与真相</button>
        <button class="choice-chip" type="button" data-regen-sec="structure">V2 地图/时间线/线索链</button>
      </div>
      <div class="regen-input-row">
        <input class="control" id="regen-instruction" maxlength="240" placeholder="可选：补充修改方向（如：规则更隐晦、增加一个反转结局、强化实体破绽）" />
        <button class="primary-button" type="button" data-action="exec-regen" ${appState.currentCaseKey ? "" : "disabled"}>AI 重生成该模块</button>
      </div>
      <p class="v2-loading" id="regen-status" hidden></p>
    </div>`;
    return;
  }
  const regenSecBtn = event.target.closest("[data-regen-sec]");
  if (regenSecBtn) {
    event.preventDefault();
    document.querySelectorAll("[data-regen-sec]").forEach((b) => b.classList.toggle("is-active", b === regenSecBtn));
    return;
  }
  const execRegenBtn = event.target.closest('[data-action="exec-regen"]');
  if (execRegenBtn) {
    event.preventDefault();
    if (!appState.currentCaseKey) {
      showToast("请先将副本保存到「我的副本」后再局部重生成。");
      return;
    }
    const activeSec = document.querySelector("[data-regen-sec].is-active")?.dataset.regenSec || "rules";
    const instruction = document.querySelector("#regen-instruction")?.value?.trim() || "";
    const status = document.querySelector("#regen-status");
    execRegenBtn.disabled = true;
    if (status) {
      status.hidden = false;
      status.textContent = "正在调用模型定向重写该模块并做逻辑校验…";
    }
    api(`/api/cases/${encodeURIComponent(appState.currentCaseKey)}/regenerate-section`, {
      method: "POST",
      body: { section: activeSec, instruction },
    })
      .then((res) => {
        if (!res?.ok || !res.data?.ok) {
          if (status) status.textContent = res?.data?.message || "局部重生成失败，请稍后重试。";
          return;
        }
        appState.currentRecord = res.data.record;
        updatePreview(appState.currentRecord);
        syncCloudCases().catch(() => {});
        const a = res.data.audit;
        showToast(a ? `局部重生成已保存 · 联动审查 ${a.grade}（${a.score} 分）。` : "局部重生成已保存。");
      })
      .catch(() => {
        if (status) status.textContent = "网络异常，局部重生成未完成。";
      })
      .finally(() => {
        execRegenBtn.disabled = false;
      });
    return;
  }
  const v2Btn = event.target.closest('[data-action="toggle-v2"]');
  if (v2Btn) {
    event.preventDefault();
    const out = document.querySelector("#case-v2-output");
    if (!out || !appState.currentRecord) return;
    if (!out.hidden && out.innerHTML) {
      out.hidden = true;
      return;
    }
    out.hidden = false;
    ensureCaseAuditor()
      .then((auditor) => {
        const v2 = auditor.deriveCaseStructureV2(appState.currentRecord);
        window.__v2Draft = {
          locations: v2.locations.map((l) => ({ ...l, links: Array.isArray(l.links) ? [...l.links] : [] })),
          timeline: v2.timeline.map((t) => ({ ...t })),
          clues: v2.clues.map((c) => ({ ...c })),
          selectedLoc: 0,
        };
        renderV2InteractiveEditor(out);
      })
      .catch(() => {
        out.innerHTML = `<p class="v2-loading">V2 结构模块加载失败。</p>`;
      });
    return;
  }
  const v2NodeClick = event.target.closest("[data-v2-select-loc]");
  if (v2NodeClick && window.__v2Draft) {
    event.preventDefault();
    window.__v2Draft.selectedLoc = Number(v2NodeClick.dataset.v2SelectLoc) || 0;
    renderV2InteractiveEditor(document.querySelector("#case-v2-output"));
    return;
  }
  const v2AddLoc = event.target.closest('[data-action="v2-add-loc"]');
  if (v2AddLoc && window.__v2Draft) {
    event.preventDefault();
    const n = window.__v2Draft.locations.length + 1;
    window.__v2Draft.locations.push({ id: `loc-${n}`, name: `新区域 ${n}`, access: "待定通行条件", links: [], note: "补充该区域线索或异常" });
    window.__v2Draft.selectedLoc = window.__v2Draft.locations.length - 1;
    renderV2InteractiveEditor(document.querySelector("#case-v2-output"));
    return;
  }
  const v2DelLoc = event.target.closest('[data-action="v2-del-loc"]');
  if (v2DelLoc && window.__v2Draft && window.__v2Draft.locations.length > 1) {
    event.preventDefault();
    const idx = window.__v2Draft.selectedLoc || 0;
    window.__v2Draft.locations.splice(idx, 1);
    window.__v2Draft.selectedLoc = Math.max(0, idx - 1);
    renderV2InteractiveEditor(document.querySelector("#case-v2-output"));
    return;
  }
  const v2AddTl = event.target.closest('[data-action="v2-add-tl"]');
  if (v2AddTl && window.__v2Draft) {
    event.preventDefault();
    const n = window.__v2Draft.timeline.length + 1;
    window.__v2Draft.timeline.push({ phase: `第${n}阶段`, title: "新增事件节点", event: "描述局势如何推进" });
    renderV2InteractiveEditor(document.querySelector("#case-v2-output"));
    return;
  }
  const v2AddClue = event.target.closest('[data-action="v2-add-clue"]');
  if (v2AddClue && window.__v2Draft) {
    event.preventDefault();
    const n = window.__v2Draft.clues.length + 1;
    window.__v2Draft.clues.push({ step: String(n).padStart(2, "0"), source: "现场线索", find: "可观察细节", leadsTo: "推导结论" });
    renderV2InteractiveEditor(document.querySelector("#case-v2-output"));
    return;
  }
  const v2SaveBtn = event.target.closest('[data-action="save-v2-editor"]');
  if (v2SaveBtn && window.__v2Draft && appState.currentRecord) {
    event.preventDefault();
    syncV2DraftFromInputs();
    const payload = {
      locations: window.__v2Draft.locations,
      timeline: window.__v2Draft.timeline,
      clues: window.__v2Draft.clues,
    };
    v2SaveBtn.disabled = true;
    const finishSave = (savedRec) => {
      appState.currentRecord = savedRec;
      renderV2InteractiveEditor(document.querySelector("#case-v2-output"));
      Promise.all([
        ensureCaseAuditor(),
        appState.playEngine ? Promise.resolve(appState.playEngine) : import("/play-engine.mjs").then((m) => (appState.playEngine = m)),
      ])
        .then(([auditor, engine]) => {
          const rep = auditor.auditCaseRecord(appState.currentRecord, engine);
          showToast(`V2 节点结构已保存 · 联动审查 ${rep.grade}（${rep.score} 分）。`);
        })
        .catch(() => showToast("V2 节点结构已保存。"));
    };
    if (appState.currentCaseKey) {
      api(`/api/cases/${encodeURIComponent(appState.currentCaseKey)}`, { method: "PATCH", body: payload })
        .then((res) => {
          if (!res?.ok || !res.data?.ok) {
            showToast(res?.data?.message || "保存 V2 结构失败。");
            return;
          }
          syncCloudCases().catch(() => {});
          finishSave(res.data.record);
        })
        .catch(() => showToast("网络异常，未保存 V2 结构。"))
        .finally(() => { v2SaveBtn.disabled = false; });
    } else {
      finishSave({ ...appState.currentRecord, ...payload });
      v2SaveBtn.disabled = false;
    }
    return;
  }
  const useIndex = event.target.closest("[data-use-index]");
  if (useIndex) {
    event.preventDefault();
    const entry = indexEntries[Number(useIndex.dataset.useIndex)];
    if (entry && entry[4]) {
      const preset = entry[4];
      const profile = genreProfiles[preset.genre] || genreProfiles.horror;
      appState.currentCaseKey = null;
      appState.currentSettings = {
        ...appState.currentSettings,
        genre: preset.genre,
        dimension: preset.dimension || profile.defaultDimension,
        style: preset.style || profile.styles[0],
        fear: preset.fear || profile.fears[0],
        place: preset.place || profile.places[0],
        type: [profile.types[0]],
        task: profile.tasks[0],
      };
      renderView("workbench");
      showToast(`已带入「${entry[0]}」设定，可直接点开始生成。`);
    }
    return;
  }
  const redo = event.target.closest("[data-redo]");
  if (!redo) return;
  event.preventDefault();
  illustrateOne(redo.dataset.redo);
});
