/**
 * storage.js —— 本地历史与收藏
 */
import { HISTORY_KEY, HISTORY_LIMIT, SAVED_KEY } from "./service-config.js";
import { showToast } from "./markup.js";

/* ── 历史与收藏：都是「当前浏览器内」保存 ── */

export function readStore(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

export function writeStore(key, list) {
  try {
    localStorage.setItem(key, JSON.stringify(list));
    return true;
  } catch {
    showToast("浏览器本地存储已满或不可用，本次没有保存。");
    return false;
  }
}

export function pushHistory(record) {
  const list = readStore(HISTORY_KEY).filter((item) => item.id !== record.id);
  list.unshift({ ...record, openedAt: new Date().toISOString() });
  writeStore(HISTORY_KEY, list.slice(0, HISTORY_LIMIT));
}

export function readHistory() {
  return readStore(HISTORY_KEY);
}

export function isSaved(id) {
  return readStore(SAVED_KEY).some((item) => item.id === id);
}

/** 收藏 / 取消收藏，返回操作后的收藏状态 */
export function toggleFavourite(record) {
  const list = readStore(SAVED_KEY);
  const index = list.findIndex((item) => item.id === record.id);
  if (index >= 0) {
    list.splice(index, 1);
    writeStore(SAVED_KEY, list);
    showToast("已取消收藏。");
    return false;
  }
  list.unshift(record);
  writeStore(SAVED_KEY, list.slice(0, 50));
  showToast("已收藏到此浏览器的本地档案库。");
  return true;
}
