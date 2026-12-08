/**
 * share-view.js —— ?share=<token> 只读分享页
 */
import { appState } from "./state.js";
import { root } from "./dom.js";
import { api } from "./account.js";
import { startPlay } from "./play.js";
import { esc, previewMarkup } from "./markup.js";

/* ─────────────────────────────────────────── 只读分享页 ─────────────── */

/**
 * ?share=<token> 时渲染只读页。
 *
 * 返回 true 表示已经接管页面，启动流程就不再进工作台。
 * 故意不做任何写操作：没有收藏、没有配图、没有分享按钮。
 */
export async function maybeRenderShareView() {
  const token = new URLSearchParams(location.search).get("share");
  if (!token) return false;

  document.body.dataset.shareMode = "true";
  root.innerHTML = `<div class="share-loading">正在打开共享档案…</div>`;

  try {
    const res = await api(`/api/shared/${encodeURIComponent(token)}`);
    if (!res.data?.ok) {
      root.innerHTML = `<div class="share-empty"><h1>链接不可用</h1><p>${esc(
        res.data?.message || "这份分享不存在，或者创建者已经撤销了它。"
      )}</p><a class="button-primary" href="/">去生成一份自己的副本</a></div>`;
      return true;
    }
    // 记住 token：分享页也能试玩，对局要记到这份副本上
    appState.sharedToken = token;
    appState.sharePopularity = res.data.popularity || null;
    appState.currentRecord = res.data.record;
    appState.currentCaseKey = null;
    root.innerHTML = previewMarkup(res.data.record, {
      share: true,
      art: res.data.art || [],
      ownerName: res.data.ownerName,
      popularity: res.data.popularity || null,
    });
    // 分享页没有走 bindWorkbench，试玩按钮要单独接上
    root.querySelectorAll('[data-action="play"]').forEach((button) =>
      button.addEventListener("click", () => {
        startPlay();
      })
    );
    const crumb = document.querySelector("#crumb-current");
    if (crumb) crumb.textContent = "共享副本";
    document.title = `${res.data.record.title} · 歧路档案`;

    /**
     * 分享页要能被预览、被搜索到：动态改 og/title/description。
     * 爬虫不跑 JS，所以服务端 /s/ 也有兜底（见 server 的 share 页处理）。
     */
    const setMeta = (selector, attr, value) => {
      let el = document.head.querySelector(selector);
      if (!el) {
        el = document.createElement("meta");
        if (selector.includes("property=")) el.setAttribute("property", selector.split('"')[1]);
        else el.setAttribute("name", selector.split('"')[1]);
        document.head.appendChild(el);
      }
      el.setAttribute(attr, value);
    };
    const intro = String(res.data.record.intro || "").slice(0, 110);
    setMeta('meta[property="og:title"]', "content", `${res.data.record.title} · 歧路档案`);
    setMeta('meta[property="og:description"]', "content", intro);
    setMeta('meta[name="description"]', "content", intro);
    const scene = (res.data.art || []).find((item) => item.target === "scene");
    if (scene?.url) setMeta('meta[property="og:image"]', "content", `${location.origin}${scene.url}`);
  } catch {
    root.innerHTML = `<div class="share-empty"><h1>加载失败</h1><p>网络异常，请刷新重试。</p><a class="button-primary" href="/">回到首页</a></div>`;
  }
  return true;
}
