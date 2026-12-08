/**
 * art.js —— 副本配图：保存、轮询、重画
 */
import { appState } from "./state.js";
import { HISTORY_KEY, SAVED_KEY } from "./service-config.js";
import { api, cancelIllustration, redoBusy, syncCloudCases } from "./account.js";
import { clearSeries } from "./network.js";
import { readStore, writeStore } from "./storage.js";
import { coverImageOf, showToast } from "./markup.js";

/* ─────────────────────────────────────────── 云端保存与配图 ─────────── */

/** 当前副本在服务端的 key；只有登录并保存过才有 */
appState.currentCaseKey = null;

/** 把当前副本存到账号下，返回 caseKey */
export async function persistCase(record) {
  const res = await api("/api/cases", {
    method: "POST",
    // 续作要挂到前作上：服务端会校验父副本确实属于自己
    body: { record, ...(appState.pendingSeries?.parentKey ? { parentKey: appState.pendingSeries.parentKey } : {}) },
  });
  if (!res.data?.ok) return null;
  appState.currentCaseKey = res.data.caseKey;
  // 存住了就消耗掉续作上下文，下一次生成才是全新的一份
  if (appState.pendingSeries) clearSeries();
  await syncCloudCases();
  return appState.currentCaseKey;
}

export function setArtProgress(text) {
  const el = document.querySelector("#art-progress");
  if (el) el.textContent = text || "";
}

/** 把一张图填进对应槽位 */
export function fillArtSlot(target, url) {
  const slot = document.querySelector(`[data-art-target="${target}"]`);
  if (!slot) return;
  const img = slot.querySelector("img");
  const placeholder = slot.querySelector(".art-placeholder");
  if (!img) return;
  img.src = url;
  img.hidden = false;
  if (placeholder) placeholder.remove();
  slot.dataset.state = "ready";

  // 场景图同时当封面用。
  // 之前封面永远停在预设素材上，用户看到的下方配图和自己生成的东西对不上，
  // 直观感受就是"右侧没变成生成的内容"。
  if (target === "scene") {
    applySceneCover(url);
    patchStoredScene(appState.currentRecord?.id, url);
  }
}

/**
 * 把生成出来的场景图记到本机记录上。
 *
 * 档案库的卡片读 record.sceneUrl；不写回去的话，
 * 每次回头看历史，封面永远是同一张预设素材（用户反馈"图片不太对"）。
 */
export function patchStoredScene(recordId, url) {
  if (!recordId || !url) return;
  if (appState.currentRecord && appState.currentRecord.id === recordId) appState.currentRecord.sceneUrl = url;
  for (const key of [HISTORY_KEY, SAVED_KEY]) {
    const list = readStore(key);
    let changed = false;
    for (const item of list) {
      if (item && item.id === recordId && item.sceneUrl !== url) {
        item.sceneUrl = url;
        changed = true;
      }
    }
    if (changed) writeStore(key, list);
  }
  // 服务端档案的列表也缓存在内存里，图出来后要一起更新，
  // 否则进档案库看到的还是保存那一刻（没有图）的状态
  for (const item of appState.cloudCases) {
    if (item && item.id === recordId && !item.sceneUrl) item.sceneUrl = url;
  }
}

/** 在顶部封面挂一个轻提示：配图还在后台逐张画，避免用户盯着预设封面以为没画 */
export function setCoverIllustrating(on, text = "") {
  const box = document.querySelector("#case-cover");
  if (!box) return;
  let tag = box.querySelector(".cover-loading-tag");
  if (!on) {
    if (tag) tag.remove();
    return;
  }
  if (!tag) {
    tag = document.createElement("span");
    tag.className = "cover-loading-tag";
    box.appendChild(tag);
  }
  tag.textContent = text || "正在绘制 AI 配图…";
}

/**
 * 代理超时（504）或短断网时，服务端可能其实已经落盘成功了。
 * 查一次 /api/cases/<key>/images，若目标已 ready 直接挂回，不白报错。
 */
export async function recoverReadyImage(caseKey, target) {
  if (!caseKey || !target) return null;
  await new Promise((r) => window.setTimeout(r, 1500));
  try {
    const res = await api(`/api/cases/${encodeURIComponent(caseKey)}/images`);
    const hit = (res.data?.images || []).find((img) => img.target === target && img.status === "ready" && img.url);
    return hit ? `${hit.url}?v=${Date.now()}` : null;
  } catch {
    return null;
  }
}

/** 用生成的场景图替换封面，并挂一个"AI 生成"标记 */
export function applySceneCover(url) {
  const cover = document.querySelector("#case-image");
  if (!cover || !url) return;
  cover.src = url;
  cover.dataset.generated = "true";
  const box = document.querySelector("#case-cover");
  if (box) {
    box.dataset.generated = "true";
    const loadingTag = box.querySelector(".cover-loading-tag");
    if (loadingTag) loadingTag.remove();
    if (!box.querySelector(".cover-generated-tag")) {
      const tag = document.createElement("span");
      tag.className = "cover-generated-tag";
      tag.textContent = "AI 场景图";
      box.appendChild(tag);
    }
  }
  // 场景图已经在封面上了，配图区不再重复放一张
  const slot = document.querySelector('[data-art-target="scene"]');
  if (slot) slot.dataset.usedAsCover = "true";
  const note = document.querySelector("#art-progress");
  if (note && !note.textContent) note.textContent = "场景图已用于上方封面";
}

/** 换副本时把封面退回预设素材，避免张冠李戴 */
export function resetCover(record) {
  const cover = document.querySelector("#case-image");
  if (!cover) return;
  cover.src = coverImageOf(record);
  cover.alt = `${record.place}场景`;
  delete cover.dataset.generated;
  const box = document.querySelector("#case-cover");
  if (box) {
    delete box.dataset.generated;
    const tag = box.querySelector(".cover-generated-tag");
    if (tag) tag.remove();
    const loadingTag = box.querySelector(".cover-loading-tag");
    if (loadingTag) loadingTag.remove();
  }
}

export function markArtSlot(target, state, note) {
  const slot = document.querySelector(`[data-art-target="${target}"]`);
  if (!slot) return;
  slot.dataset.state = state;
  if (note) {
    const em = slot.querySelector(".art-placeholder em");
    if (em) em.textContent = note;
  }
}

/**
 * 逐张生成配图。
 *
 * 为什么串行而不是并发：上游生图并发通常只有 1，
 * 一次性打 4 个只会排队，还可能被限流。串行还能让用户一张张看到结果。
 */
/** 把服务端返回的配图状态同步到当前工作台 DOM，返回是否还有在途（pending）任务 */
export function applyImagesSnapshot(caseKey, images = []) {
  const totalSlots = document.querySelectorAll("[data-art-target]").length || images.length;
  let ready = 0;
  let pending = 0;
  let failed = 0;

  for (const item of images) {
    const slot = document.querySelector(`[data-art-target="${item.target}"]`);
    if (item.status === "ready") {
      ready += 1;
      if (slot && slot.dataset.state !== "ready") {
        fillArtSlot(item.target, `/media/${caseKey}/${item.target}?v=${Date.now()}`);
      } else if (item.target === "scene" && !document.querySelector("#case-cover")?.dataset.generated) {
        applySceneCover(`/media/${caseKey}/${item.target}?v=${Date.now()}`);
      }
    } else if (item.status === "pending") {
      pending += 1;
      if (slot) {
        const em = slot.querySelector(".art-placeholder em");
        if (em) {
          if (!slot.dataset.origLabel) slot.dataset.origLabel = em.textContent || "";
          em.textContent = `${slot.dataset.origLabel || "配图"} · 后台绘制中…`;
        }
        slot.dataset.state = "loading";
      }
    } else if (item.status === "failed") {
      failed += 1;
      if (slot) {
        markArtSlot(item.target, "failed", item.error && /额度/.test(item.error) ? "额度用完" : "没画出来（可点重画）");
      }
    }
  }

  if (pending > 0) {
    const done = ready + failed;
    const stepText = `${Math.min(done + 1, totalSlots)} / ${totalSlots}`;
    setArtProgress(`后台绘制中（已完成 ${ready} / ${totalSlots}，切页或试玩不中断）…`);
    if (!document.querySelector("#case-cover")?.dataset.generated) {
      setCoverIllustrating(true, `正在绘制 AI 配图 ${stepText}…`);
    }
    return true;
  }

  setCoverIllustrating(false);
  if (images.length) {
    setArtProgress(failed ? `完成 ${ready} 张，${failed} 张失败（可重试）` : `完成 ${ready} 张`);
  }
  return false;
}

/** 轻量轮询服务端后台配图队列：离开工作台自动停轮询，但服务端队列继续画 */
export async function pollCaseImages(caseKey, token) {
  if (!caseKey) return;
  try {
    for (let round = 0; round < 160; round += 1) {
      if (token !== appState.illustrateToken || appState.currentCaseKey !== caseKey) return;
      await new Promise((r) => window.setTimeout(r, 3000));
      if (token !== appState.illustrateToken || appState.currentCaseKey !== caseKey) return;
      try {
        const res = await api(`/api/cases/${encodeURIComponent(caseKey)}/images`);
        if (token !== appState.illustrateToken || appState.currentCaseKey !== caseKey) return;
        const stillPending = applyImagesSnapshot(caseKey, res.data?.images || []);
        if (!stillPending) {
          syncCloudCases().catch(() => {});
          return;
        }
      } catch {
        /* 单次轮询抖动不中断，下一轮继续 */
      }
    }
  } finally {
    if (token === appState.illustrateToken) {
      appState.illustrateBusy = false;
      setCoverIllustrating(false);
    }
  }
}

export async function illustrateCurrent({ force = false } = {}) {
  if (!appState.account.images) {
    showToast("服务端还没配置生图通道。");
    return;
  }

  const record = appState.currentRecord;
  if (force && appState.illustrateBusy) cancelIllustration();
  if (appState.illustrateBusy) return;
  appState.illustrateBusy = true;
  const token = ++appState.illustrateToken;

  try {
    if (!appState.currentCaseKey) {
      const key = await persistCase(record);
      if (token !== appState.illustrateToken) return;
      if (!key) {
        setArtProgress("保存副本失败，配图未开始");
        appState.illustrateBusy = false;
        return;
      }
    }
    const targetKey = appState.currentCaseKey;
    if (force) {
      // 重新生成要先把旧图从界面上撤下来，否则看起来像没反应
      resetCover(record);
      document.querySelectorAll(".art-slot").forEach((slot) => {
        const img = slot.querySelector("img");
        if (img) {
          img.hidden = true;
          img.removeAttribute("src");
        }
        delete slot.dataset.usedAsCover;
        slot.dataset.state = "pending";
      });
    }

    const res = await api(`/api/cases/${encodeURIComponent(targetKey)}/illustrate`, {
      method: "POST",
      body: { force },
    });
    if (token !== appState.illustrateToken) return;
    if (!res.data?.ok) {
      setArtProgress(res.data?.message || "启动后台配图失败");
      if (res.data?.message) showToast(res.data.message);
      appState.illustrateBusy = false;
      setCoverIllustrating(false);
      return;
    }

    const stillPending = applyImagesSnapshot(targetKey, res.data.images || []);
    if (stillPending) {
      // 不阻塞当前函数，交由轻量轮询持续回填
      pollCaseImages(targetKey, token);
      return;
    }
    appState.illustrateBusy = false;
    syncCloudCases().catch(() => {});
  } catch {
    if (token === appState.illustrateToken) {
      setArtProgress("触发配图失败，可点「重新生成配图」重试");
      appState.illustrateBusy = false;
      setCoverIllustrating(false);
    }
  }
}


/**
 * 只重画一张。
 *
 * 与整批 illustrateCurrent 共用 illustrateToken：
 * 换副本/重渲染时旧轮次作废，单张重画也一起作废，避免往失效节点里塞图。
 */
export async function illustrateOne(target) {
  if (!appState.account.images) {
    showToast("服务端还没配置生图通道。");
    return;
  }
  if (redoBusy.has(target)) return;
  const slot = document.querySelector(`[data-art-target="${target}"]`);
  if (slot?.dataset.state === "loading") {
    showToast("这张正在绘制中，稍等片刻…");
    return;
  }
  if (!appState.currentCaseKey) {
    const key = await persistCase(appState.currentRecord);
    if (!key) {
      showToast("保存副本失败，没法单独重画。");
      return;
    }
  }

  redoBusy.add(target);
  const token = appState.illustrateToken;
  const button = slot?.querySelector("[data-redo]");
  if (slot) slot.dataset.state = "loading";
  if (button) {
    button.disabled = true;
    button.dataset.label = button.textContent;
    button.textContent = "重画中…";
  }

  try {
    const res = await api("/api/illustrate", { method: "POST", body: { caseKey: appState.currentCaseKey, target } });
    if (token !== appState.illustrateToken) return;
    if (res.data?.ok && res.data.url) {
      // 重画成功后要先把旧图标成失效，再填新图，否则看起来像没变
      if (slot) {
        const img = slot.querySelector("img");
        if (img) img.hidden = true;
        slot.dataset.usedAsCover = slot.dataset.usedAsCover; // 保留原状态
      }
      fillArtSlot(target, `${res.data.url}?v=${Date.now()}`);
      setArtProgress("已重画 1 张");
      showToast("这张已重画。");
    } else if (res.data?.kind === "image-quota") {
      if (slot) slot.dataset.state = "failed";
      setArtProgress(res.data.message || "配图额度用完了");
      showToast(res.data.message || "配图额度用完了。");
    } else {
      const recovered = !res.data ? await recoverReadyImage(appState.currentCaseKey, target) : null;
      if (token !== appState.illustrateToken) return;
      if (recovered) {
        fillArtSlot(target, recovered);
        setArtProgress("已重画 1 张");
        showToast("这张已重画。");
        return;
      }
      markArtSlot(target, "failed", "没画出来（可再试）");
      showToast(res.data?.message || "这张没画出来，可以再试一次。");
    }
  } catch {
    const recovered = await recoverReadyImage(appState.currentCaseKey, target);
    if (token === appState.illustrateToken && recovered) {
      fillArtSlot(target, recovered);
      setArtProgress("已重画 1 张");
      showToast("这张已重画。");
      return;
    }
    markArtSlot(target, "failed", "网络异常（可再试）");
    showToast("网络异常，重画失败。");
  } finally {
    redoBusy.delete(target);
    if (button) {
      button.disabled = false;
      button.textContent = button.dataset.label || "重画";
    }
  }
}

/** 打开一份已有副本或切回工作台时，把已画好的图挂回去；若后台仍在画则续上轮询 */
export async function loadCaseImages(caseKey) {
  if (!caseKey) return;
  try {
    const res = await api(`/api/cases/${encodeURIComponent(caseKey)}/images`);
    if (appState.currentCaseKey !== caseKey) return;
    const images = res.data?.images || [];
    const stillPending = applyImagesSnapshot(caseKey, images);
    if (stillPending && !appState.illustrateBusy) {
      appState.illustrateBusy = true;
      const token = ++appState.illustrateToken;
      pollCaseImages(caseKey, token);
    }
  } catch {
    /* 拿不到已生成的图不影响看副本 */
  }
}
