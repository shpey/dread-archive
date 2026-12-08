/**
 * export.js —— 复制 / 下载 / 导出 HTML
 */
import { appState } from "./state.js";
import { difficultyDisplayLabel, genreProfiles } from "./samples.js";
import { api } from "./account.js";
import { coverImageOf, esc, showToast } from "./markup.js";

/**
 * 把一份副本拼成可复制的纯文本。
 *
 * 抽成独立函数是因为「复制档案」和「导出文件」要用同一份内容——
 * 各写一份迟早漂移，改了这边忘了那边。
 */
export function recordToText(record) {
  const lines = [
    `# ${record.title}`,
    `档案编号：${record.id}`,
    `题材核心：${genreProfiles[record.genre]?.name || "恐怖怪谈"} · ${record.fear} · 地点：${record.place}`,
    `副本题材：${genreProfiles[record.genre]?.name || "恐怖怪谈"} · 维度：${record.dimension || "现实层"} · 难度：${difficultyDisplayLabel(record)}`,
    `副本规模：${record.size} · 风格：${record.style}`,
    `行动目标：${record.task}`,
    "",
    `简介：${record.intro}`,
    `运行机制：${record.mechanism}`,
    "",
    "入场须知：",
    ...record.rules.map((rule, index) => `${index + 1}. ${rule}`),
    "",
    `隐藏真相：${record.truth}`,
    "",
  ];

  if (Array.isArray(record.keyChoices) && record.keyChoices.length) {
    lines.push("关键选择：");
    record.keyChoices.forEach((item, index) => {
      lines.push(`${index + 1}. ${item.choice}`);
      lines.push(`   → ${item.consequence}`);
    });
    lines.push("");
  }

  lines.push(`副本遗产：${record.reward}`);
  lines.push(`副本代价：${record.cost}`);

  // 实体以前漏在复制内容外：主持人拿不到角色描述，等于少半份档案
  if (Array.isArray(record.entities) && record.entities.length) {
    lines.push("", "异常实体：");
    record.entities.forEach((item, index) => {
      lines.push(`【${index + 1}】${item.name}`);
      if (item.form) lines.push(`  外形：${item.form}`);
      if (item.behavior) lines.push(`  行为：${item.behavior}`);
      if (item.tell) lines.push(`  破绽：${item.tell}`);
    });
  }

  if (Array.isArray(record.endings) && record.endings.length) {
    lines.push("", "结局分支：");
    record.endings.forEach((item, index) => {
      lines.push(`【${index + 1}】${item.title}`);
      lines.push(`  条件：${item.condition}`);
      if (item.text) lines.push(`  描写：${item.text}`);
    });
  }

  return lines.join("\n");
}

export async function copyCurrentRecord() {
  const text = recordToText(appState.currentRecord);
  try {
    await navigator.clipboard.writeText(text);
    showToast("完整副本档案已复制。");
  } catch {
    showToast("浏览器未开放剪贴板权限，请手动选中档案内容。");
  }
}

/**
 * 导出成文件。
 *
 * 用 Blob + 临时 a 标签，不经过服务端——不占额度、不需要登录、离线也能导。
 * 默认 .md：贴进笔记、Issue、wiki 都是现成排版；开团前想直接念，
 * 用任意编辑器打开就行，所以没有再单独做 .txt 按钮（多一个按钮反而难选）。
 */
/**
 * 把一个字符串存成文件下载。
 *
 * 单份导出和系列导出都走这里——两边各自拼一套 Blob/a 标签，
 * 迟早有一边忘了 revoke 或者忘了过滤文件名里的非法字符。
 */
export function downloadText(text, filename, mime = "text/markdown;charset=utf-8") {
  const safe = String(filename || "副本").replace(/[\\/:*?"<>|]/g, "").slice(0, 60);
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = safe;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // 立刻 revoke 在某些浏览器会让下载中断，推迟一帧更稳
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return safe;
}

export function downloadCurrentRecord(format = "md") {
  const record = appState.currentRecord;
  if (!record) return;
  const isMarkdown = format === "md";
  const name = downloadText(recordToText(record), `${record.title || "副本"}.${isMarkdown ? "md" : "txt"}`, isMarkdown ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8");
  showToast(`已导出 ${name}`);
}

export async function fetchAsDataUrl(url) {
  if (!url) return "";
  try {
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok) return "";
    const blob = await res.blob();
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : "");
      reader.onerror = () => resolve("");
      reader.readAsDataURL(blob);
    });
  } catch {
    return "";
  }
}

/** 导出带内嵌配图的独立离线 HTML 档案卡，双击即可离线阅读或发到群里分享 */
export async function exportCurrentRecordHtml() {
  const record = appState.currentRecord;
  if (!record) return;
  showToast("正在打包图文档案…");
  const artUrls = {};
  if (appState.currentCaseKey) {
    try {
      const res = await api(`/api/cases/${encodeURIComponent(appState.currentCaseKey)}/images`);
      for (const item of res.data?.images || []) {
        if (item.status === "ready") artUrls[item.target] = `/media/${appState.currentCaseKey}/${item.target}`;
      }
    } catch {
      /* ignore */
    }
  }
  const coverSrc = await fetchAsDataUrl(artUrls.scene || record.sceneUrl || coverImageOf(record));
  const entities = Array.isArray(record.entities) ? record.entities : [];
  const entityDataUrls = await Promise.all(entities.map((_, i) => fetchAsDataUrl(artUrls["entity-" + i])));
  const genreName = genreProfiles[record.genre]?.name || "恐怖怪谈";
  const entityTitle = record.genre === "urban_martial" ? "关键人物与强敌" : record.genre === "cultivation" ? "关键人物与灵物" : "诡异实体";
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(record.title)} · 歧路档案</title><style>
body{margin:0;background:#0c0a0d;color:#e7ddd9;font:15px/1.75 "Noto Serif SC","Songti SC",serif;padding:24px 16px}
.card{max-width:860px;margin:0 auto;border:1px solid rgba(176,72,76,.45);background:#141014;box-shadow:0 20px 60px rgba(0,0,0,.6)}
.hero{position:relative;aspect-ratio:16/9;background:#1c1517;overflow:hidden}
.hero img{width:100%;height:100%;object-fit:cover;display:block}
.hero-cap{position:absolute;inset:auto 0 0;padding:24px;background:linear-gradient(0deg,rgba(12,10,13,.94),transparent)}
.hero-cap h1{margin:6px 0 0;font-size:28px;color:#fff2ec}
.tags{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 14px}
.tag{padding:2px 8px;border:1px solid rgba(180,108,110,.45);font-size:12px;color:#e2c6c3;background:rgba(48,18,24,.55)}
.body{padding:24px}
h2{margin:24px 0 10px;padding-bottom:6px;border-bottom:1px solid rgba(156,92,96,.3);font-size:17px;color:#f0c4bc}
ol{padding-left:20px}li{margin:6px 0}
.entities{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}
.entity{border:1px solid rgba(140,86,90,.35);background:#1b151a;overflow:hidden}
.entity img{width:100%;aspect-ratio:4/3;object-fit:cover;display:block}
.entity-copy{padding:12px}.entity-copy p{margin:4px 0;font-size:13px;color:#cabab8}
.endings{display:grid;gap:10px}.ending{padding:12px 14px;border:1px solid rgba(140,86,90,.35);background:#191418}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin-top:16px}
.box{padding:12px 14px;border:1px solid rgba(140,86,90,.32);background:#181317}
.foot{padding:14px 24px;border-top:1px solid rgba(140,86,90,.25);font-size:12px;color:#998887;display:flex;justify-content:space-between}
</style></head><body><article class="card">
${coverSrc ? `<div class="hero"><img src="${coverSrc}" alt="${esc(record.place)}"><div class="hero-cap"><small>${esc(record.id)} · ${esc(record.place)} · ${esc(record.dimension || "")}</small><h1>${esc(record.title)}</h1></div></div>` : `<div class="body"><h1>${esc(record.title)}</h1></div>`}
<div class="body">
<div class="tags"><span class="tag">${esc(genreName)}</span><span class="tag">${esc(record.type || "")}</span><span class="tag">${esc(record.size || "")}</span><span class="tag">${esc(difficultyDisplayLabel(record))}</span><span class="tag">${esc(record.style || "")}</span></div>
<p>${esc(record.intro)}</p>
<h2>行动目标</h2><p>${esc(record.task)}</p>
<h2>运行机制与真相</h2><p><strong>核心：</strong>${esc(record.fear)} — ${esc(record.mechanism)}</p><p><strong>真相：</strong>${esc(record.truth)}</p>
<h2>入场须知</h2><ol>${(record.rules || []).map((r) => `<li>${esc(r)}</li>`).join("")}</ol>
${entities.length ? `<h2>${entityTitle}</h2><div class="entities">${entities.map((e, i) => `<div class="entity">${entityDataUrls[i] ? `<img src="${entityDataUrls[i]}" alt="${esc(e.name)}">` : ""}<div class="entity-copy"><strong>${esc(e.name)}</strong>${e.form ? `<p>形态：${esc(e.form)}</p>` : ""}${e.behavior ? `<p>行为：${esc(e.behavior)}</p>` : ""}${e.tell ? `<p>破绽：${esc(e.tell)}</p>` : ""}</div></div>`).join("")}</div>` : ""}
${(record.keyChoices || []).length ? `<h2>关键抉择</h2><ul>${record.keyChoices.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>` : ""}
${(record.endings || []).length ? `<h2>结局分支</h2><div class="endings">${record.endings.map((e, i) => `<div class="ending"><strong>END 0${i + 1} · ${esc(e.title)}</strong><p><small>条件：${esc(e.condition || "")}</small></p><p>${esc(e.text || "")}</p></div>`).join("")}</div>` : ""}
<div class="grid2"><div class="box"><strong>副本遗产</strong><p>${esc(record.reward)}</p></div><div class="box"><strong>副本代价</strong><p>${esc(record.cost)}</p></div></div>
</div><footer class="foot"><span>歧路档案 · THE DREAD ARCHIVE</span><span>${esc(record.id)}</span></footer></article></body></html>`;
  const name = downloadText(html, `${record.title || "副本"}-图文档案.html`, "text/html;charset=utf-8");
  showToast(`已导出 ${name}`);
}
