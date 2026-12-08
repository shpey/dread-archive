/**
 * dom.js —— DOM 根节点与图标
 */

export const root = document.querySelector("#view-root");
export const toast = document.querySelector("#toast");
export const crumb = document.querySelector("#crumb-current");

export const icon = (name) => {
  const paths = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    dice: '<rect x="4" y="4" width="16" height="16" rx="2"/><circle cx="8" cy="8" r=".8" fill="currentColor" stroke="none"/><circle cx="16" cy="8" r=".8" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r=".8" fill="currentColor" stroke="none"/><circle cx="8" cy="16" r=".8" fill="currentColor" stroke="none"/><circle cx="16" cy="16" r=".8" fill="currentColor" stroke="none"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="1"/><path d="M16 8V5H5v11h3"/>',
    bookmark: '<path d="M6 4.5h12v16l-6-3.8-6 3.8z"/>',
    refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.6 9A7 7 0 0 1 18 6l2 6M4 12l2 6a7 7 0 0 0 12.4-3"/>',
    eye: '<path d="M2.5 12s3.4-5.5 9.5-5.5 9.5 5.5 9.5 5.5-3.4 5.5-9.5 5.5S2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.5"/>',
    search: '<circle cx="10.8" cy="10.8" r="6.3"/><path d="m16 16 4 4"/>',
    warning: '<path d="m12 3 9 16H3L12 3Z"/><path d="M12 9v4M12 16h.01"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    seed: '<path d="M19 4c-7.5.2-12.8 3.5-14 10.3 6.7.4 11.7-3.1 14-10.3Z"/><path d="M5 20c3.1-5.7 6.7-9.4 12.4-13"/>',
    moon: '<path d="M19.8 14.1A8 8 0 0 1 9.9 4.2 8.1 8.1 0 1 0 19.8 14Z"/><path d="M15.2 4.5v3M13.7 6h3"/>',
    market: '<path d="M4 9.5h16l-1.3-5H5.3L4 9.5ZM5.5 9.5V20h13V9.5M9 20v-6h6v6"/><path d="M4 9.5c0 1.2.8 2 2 2s2-.8 2-2c0 1.2.8 2 2 2s2-.8 2-2c0 1.2.8 2 2 2s2-.8 2-2c0 1.2.8 2 2 2s2-.8 2-2"/>',
    file: '<path d="M5 3.5h9l5 5V20H5zM14 3.5v5h5M8 12h8M8 15.5h6"/>',
    lock: '<rect x="4.5" y="10" width="15" height="10" rx="1"/><path d="M7.5 10V7a4.5 4.5 0 0 1 9 0v3M12 14v2"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>',
    pulse: '<path d="M3 12h4l2.2-6 4.2 12 2.1-6H21"/>',
    book: '<path d="M4 5c2.8-1.2 5.3-.8 8 1.2V20c-2.7-2-5.2-2.4-8-1.2zM20 5c-2.8-1.2-5.3-.8-8 1.2V20c2.7-2 5.2-2.4 8-1.2z"/>',
    link: '<path d="M10 13.5a3.5 3.5 0 0 0 5 0l3-3a3.5 3.5 0 0 0-5-5l-1.5 1.5"/><path d="M14 10.5a3.5 3.5 0 0 0-5 0l-3 3a3.5 3.5 0 0 0 5 5L12.5 17"/>',
    martial: '<path d="M3 20h18M5 20v-7l3-3 4 3 4-5 3 2v10M8 10V5l4-2 4 2v3"/><path d="M10 7h4M12 5v4"/>',
    cultivation: '<path d="m3 20 6-9 3 4 3-7 6 12H3Z"/><path d="M8 7c1.1-1.8 2.4-2.7 4-2.7S14.9 5.2 16 7M10 19c.5-2 1.2-3 2-3s1.5 1 2 3"/>',
  };
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name] || paths.file}</svg>`;
};
