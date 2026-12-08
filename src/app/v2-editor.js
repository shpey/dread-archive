/**
 * v2-editor.js —— V2 结构可视化编辑器
 */
import { esc } from "./markup.js";

/** 将 V2 可视化编辑器的输入框同步回草稿对象 */
export function syncV2DraftFromInputs() {
  const d = window.__v2Draft;
  if (!d) return;
  const idx = d.selectedLoc || 0;
  const loc = d.locations[idx];
  if (loc) {
    const n = document.querySelector("#v2-loc-name")?.value?.trim();
    const a = document.querySelector("#v2-loc-access")?.value?.trim();
    const l = document.querySelector("#v2-loc-links")?.value || "";
    const note = document.querySelector("#v2-loc-note")?.value?.trim();
    if (n !== undefined && n) loc.name = n;
    if (a !== undefined) loc.access = a;
    loc.links = l.split(/[,，、/]/).map((s) => s.trim()).filter(Boolean);
    if (note !== undefined) loc.note = note;
  }
  document.querySelectorAll("[data-v2-tl-idx]").forEach((row) => {
    const i = Number(row.dataset.v2TlIdx);
    if (!d.timeline[i]) return;
    d.timeline[i].phase = row.querySelector("[data-tl-field='phase']")?.value?.trim() || d.timeline[i].phase;
    d.timeline[i].title = row.querySelector("[data-tl-field='title']")?.value?.trim() || d.timeline[i].title;
    d.timeline[i].event = row.querySelector("[data-tl-field='event']")?.value?.trim() || "";
  });
  document.querySelectorAll("[data-v2-clue-idx]").forEach((row) => {
    const i = Number(row.dataset.v2ClueIdx);
    if (!d.clues[i]) return;
    d.clues[i].source = row.querySelector("[data-clue-field='source']")?.value?.trim() || "";
    d.clues[i].find = row.querySelector("[data-clue-field='find']")?.value?.trim() || "";
    d.clues[i].leadsTo = row.querySelector("[data-clue-field='leadsTo']")?.value?.trim() || "";
  });
}

/** 渲染交互式 SVG 地点拓扑图 + 时间线/线索链编辑器 */
export function renderV2InteractiveEditor(host) {
  const d = window.__v2Draft;
  if (!host || !d) return;
  const locs = d.locations;
  const sel = Math.min(d.selectedLoc || 0, Math.max(0, locs.length - 1));
  d.selectedLoc = sel;

  // 计算每个节点在 SVG 画布中的坐标（双排拓扑布局）
  const cols = Math.max(2, Math.ceil(locs.length / 2));
  const nodeW = 156;
  const nodeH = 54;
  const gapX = 36;
  const gapY = 46;
  const pad = 20;
  const svgW = pad * 2 + cols * nodeW + (cols - 1) * gapX;
  const rows = locs.length > 2 ? 2 : 1;
  const svgH = pad * 2 + rows * nodeH + (rows - 1) * gapY;

  const pos = locs.map((_, i) => {
    const r = i < cols ? 0 : 1;
    const c = r === 0 ? i : i - cols;
    const x = pad + c * (nodeW + gapX);
    const y = pad + r * (nodeH + gapY);
    return { x, y, cx: x + nodeW / 2, cy: y + nodeH / 2 };
  });

  // 根据 links 匹配有向边（模糊匹配节点名，若无显式连线则按顺序连接保证拓扑可见）
  const edges = [];
  locs.forEach((loc, i) => {
    const targets = (loc.links || [])
      .map((lk) => locs.findIndex((other, j) => j !== i && (other.name.includes(lk) || lk.includes(other.name))))
      .filter((j) => j >= 0);
    if (targets.length) {
      targets.forEach((j) => edges.push([i, j]));
    } else if (i + 1 < locs.length) {
      edges.push([i, i + 1]);
    }
  });

  const edgeSvg = edges
    .map(([a, b]) => {
      const p1 = pos[a];
      const p2 = pos[b];
      return `<line x1="${p1.cx}" y1="${p1.cy}" x2="${p2.cx}" y2="${p2.cy}" class="v2-edge" marker-end="url(#v2-arrow)" />`;
    })
    .join("");

  const nodeSvg = locs
    .map((loc, i) => {
      const p = pos[i];
      const active = i === sel;
      return `<g class="v2-svg-node ${active ? "is-selected" : ""}" data-v2-select-loc="${i}" transform="translate(${p.x},${p.y})">
        <rect width="${nodeW}" height="${nodeH}" rx="4" />
        <text x="10" y="22" class="v2-svg-title">${esc(String(loc.name).slice(0, 12))}</text>
        <text x="10" y="40" class="v2-svg-sub">${esc(String(loc.access || "自由通行").slice(0, 15))}</text>
      </g>`;
    })
    .join("");

  const cur = locs[sel] || { name: "", access: "", links: [], note: "" };

  host.innerHTML = `<div class="v2-card v2-editor">
    <div class="v2-editor-head">
      <strong>V2 可视化节点图编辑器</strong>
      <div class="v2-editor-actions">
        <button class="plain-button" type="button" data-action="v2-add-loc">+ 新增地点</button>
        <button class="primary-button" type="button" data-action="save-v2-editor">保存 V2 结构并联动审查</button>
      </div>
    </div>
    <h4>A. 副本地图拓扑（点击画布节点编辑）</h4>
    <div class="v2-svg-wrap">
      <svg class="v2-svg-graph" viewBox="0 0 ${svgW} ${svgH}" role="img" aria-label="副本地图节点连线图">
        <defs>
          <marker id="v2-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#b96d68" />
          </marker>
        </defs>
        ${edgeSvg}
        ${nodeSvg}
      </svg>
    </div>
    <div class="v2-loc-inspector">
      <div class="v2-loc-fields">
        <label><span>节点名称</span><input class="control" id="v2-loc-name" value="${esc(cur.name)}" /></label>
        <label><span>通行条件</span><input class="control" id="v2-loc-access" value="${esc(cur.access || "")}" /></label>
        <label><span>相连区域（逗号分隔）</span><input class="control" id="v2-loc-links" value="${esc((cur.links || []).join("，"))}" /></label>
        <label><span>区域异常与线索</span><input class="control" id="v2-loc-note" value="${esc(cur.note || "")}" /></label>
      </div>
      ${locs.length > 1 ? `<button class="small-link" type="button" data-action="v2-del-loc">删除当前节点</button>` : ""}
    </div>
    <div class="v2-subhead"><h4>B. 事件时间线</h4><button class="small-link" type="button" data-action="v2-add-tl">+ 新增阶段</button></div>
    <div class="v2-edit-list">${d.timeline.map((t, i) => `<div class="v2-edit-row" data-v2-tl-idx="${i}">
      <input class="control v2-sm" data-tl-field="phase" value="${esc(t.phase)}" aria-label="阶段" />
      <input class="control v2-md" data-tl-field="title" value="${esc(t.title)}" aria-label="标题" />
      <input class="control v2-lg" data-tl-field="event" value="${esc(t.event)}" aria-label="事件内容" />
    </div>`).join("")}</div>
    <div class="v2-subhead"><h4>C. 线索依赖链</h4><button class="small-link" type="button" data-action="v2-add-clue">+ 新增线索</button></div>
    <div class="v2-edit-list">${d.clues.map((c, i) => `<div class="v2-edit-row" data-v2-clue-idx="${i}">
      <input class="control v2-sm" data-clue-field="source" value="${esc(c.source)}" aria-label="来源" />
      <input class="control v2-md" data-clue-field="find" value="${esc(c.find)}" aria-label="发现细节" />
      <input class="control v2-lg" data-clue-field="leadsTo" value="${esc(c.leadsTo)}" aria-label="推导结果" />
    </div>`).join("")}</div>
  </div>`;
}
