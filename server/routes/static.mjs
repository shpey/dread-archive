/**
 * routes/static.mjs —— dist/ 静态文件。
 */

import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join, normalize, sep } from 'node:path';

import { PUBLIC_DIR } from '../config.mjs';
import { sendJson } from '../lib/http.mjs';

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  // .mjs 必须显式声明：否则会以 application/octet-stream + nosniff 返回，
  // 浏览器直接拒绝执行，动态 import 报错（试玩引擎就踩了这个）
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export async function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    sendJson(res, 400, { ok: false, kind: 'badpath' });
    return;
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel.includes('\0') || rel.split('/').some((seg) => seg === '..')) {
    sendJson(res, 400, { ok: false, kind: 'badpath' });
    return;
  }

  const filePath = normalize(join(PUBLIC_DIR, rel));
  // 必须真的在 PUBLIC_DIR 之内，防越界读文件
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + sep)) {
    sendJson(res, 403, { ok: false, kind: 'forbidden' });
    return;
  }

  if (!existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404');
    return;
  }

  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
  const isHtml = ext === '.html';
  const info = await stat(filePath);
  if (!info.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404');
    return;
  }
  // 弱 ETag：大小 + 修改时间。改一次构建就变，命中时回 304 省掉整份传输
  const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': cacheControlFor(ext, req.url),
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  };
  if (!isHtml && etagMatches(req.headers['if-none-match'], etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const buf = await readFile(filePath);
  res.writeHead(200, { ...headers, 'Content-Length': buf.length });
  res.end(req.method === 'HEAD' ? undefined : buf);
}

/**
 * 缓存策略：
 *   - HTML 一律不缓存（改一次立刻可见，入口里的 ?v= 才能生效）
 *   - 带构建哈希 ?v= 的资源（app.js / styles.css）内容变了 URL 就变 → 长期缓存
 *   - 图片缓存一天
 *   - 其它（懒加载的 .mjs 等）每次协商，靠 ETag 回 304
 * @param {string} ext
 * @param {string | undefined} url
 */
export function cacheControlFor(ext, url = '') {
  if (ext === '.html') return 'no-store';
  if (/[?&]v=[A-Za-z0-9]+/.test(url)) return 'public, max-age=31536000, immutable';
  if (ext === '.webp' || ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.svg' || ext === '.ico') return 'public, max-age=86400';
  return 'no-cache';
}

/** @param {string | string[] | undefined} header @param {string} etag */
function etagMatches(header, etag) {
  if (!header) return false;
  const raw = Array.isArray(header) ? header.join(',') : header;
  if (raw.trim() === '*') return true;
  const bare = (t) => t.trim().replace(/^W\//, '');
  return raw.split(',').some((t) => bare(t) === bare(etag));
}
