// @ts-check
/**
 * files.mjs —— 配图文件的读取与清理。
 *
 * 图片文件不在数据库事务里：行删掉后由这里把磁盘文件一起清掉；
 * 读取时一律校验路径落在 IMAGE_DIR 之内，防越界读文件。
 */

import { existsSync, unlinkSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, normalize, sep } from 'node:path';

import { IMAGE_DIR } from '../config.mjs';
import { notFound } from './http.mjs';

/**
 * 相对路径 → IMAGE_DIR 内的绝对路径；越界返回 null。
 * @param {string} rel
 */
export function imagePath(rel) {
  const abs = normalize(join(IMAGE_DIR, rel));
  return abs.startsWith(IMAGE_DIR + sep) ? abs : null;
}

/**
 * 删除一批图片文件，返回真正删掉的数量。单个文件删不掉不算失败。
 * @param {Iterable<string>} rels
 */
export function removeImageFiles(rels) {
  let removed = 0;
  for (const rel of rels) {
    try {
      const abs = imagePath(rel);
      if (abs && existsSync(abs)) {
        unlinkSync(abs);
        removed += 1;
      }
    } catch {
      /* 单个文件删不掉不影响主流程 */
    }
  }
  return removed;
}

/**
 * 把一张已就绪的配图写回响应；不可用时回 404。
 * @param {import('node:http').ServerResponse} res
 * @param {{ status?: string, file?: string | null, mime?: string | null } | null | undefined} image
 * @param {string} cacheControl
 */
export async function sendImage(res, image, cacheControl) {
  if (!image || image.status !== 'ready' || !image.file) {
    notFound(res);
    return;
  }
  const filePath = imagePath(image.file);
  if (!filePath || !existsSync(filePath)) {
    notFound(res);
    return;
  }
  const buf = await readFile(filePath);
  res.writeHead(200, {
    'Content-Type': image.mime || 'image/webp',
    'Content-Length': buf.length,
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(buf);
}
