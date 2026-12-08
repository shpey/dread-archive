// @ts-check
/**
 * input.mjs —— 生成参数白名单。
 *
 * 把请求体收敛成受控参数。未知值一律回落到默认，
 * 不让任意字符串（比如自定义地点）无限长地流进提示词。
 */

import {
  findDimension,
  findDifficulty,
  DEFAULT_DIFFICULTY,
  SIZES,
  TASKS,
  findGenre,
  difficultyForGenre,
} from './catalog.mjs';

/**
 * 字符串去空白并截断；非字符串返回空串。
 * @param {unknown} v
 * @param {number} max
 */
export const clip = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** @param {any} body */
export function pickInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;

  const genre = findGenre(body.genre);
  const requestedDimension = findDimension(body.dimension);
  const dimension = requestedDimension && genre.dimensionIds.includes(requestedDimension.id)
    ? requestedDimension
    : findDimension(genre.defaults.dimension);
  const difficulty = difficultyForGenre(
    findDifficulty(body.difficulty) || findDifficulty(DEFAULT_DIFFICULTY),
    genre
  );

  const placeName = clip(body.place, 24);
  const preset = genre.places.find((/** @type {any} */ p) => p.name === placeName);

  const fear = genre.sources.includes(body.fear) ? body.fear : genre.defaults.source;
  const task =
    genre.tasks.includes(body.task) || (typeof body.task === 'string' && clip(body.task, 30))
      ? clip(body.task, 30) || TASKS[0]
      : genre.defaults.task;

  return {
    genre,
    dimension,
    difficulty,
    place: { name: placeName || genre.defaults.place, custom: !preset, image: preset?.image },
    fear,
    task,
    type: genre.types.includes(body.type) ? body.type : genre.defaults.type,
    size: SIZES.includes(body.size) ? body.size : SIZES[1],
    style: genre.styles.includes(body.style) ? body.style : genre.defaults.style,
    prompt: clip(body.prompt, 220),
    /**
     * 续作上下文：只带上一份副本的少量特征。
     *
     * 传整份记录过去既浪费 token 又会让模型照抄；只要「在哪、有什么东西、
     * 上次留下了什么悬念」，它就能把世界观接上，同时保持自己的写法。
     */
    series:
      body.series && typeof body.series === 'object'
        ? {
            title: clip(body.series.title, 40),
            place: clip(body.series.place, 30),
            entities: Array.isArray(body.series.entities)
              ? body.series.entities.map((/** @type {unknown} */ n) => clip(n, 12)).filter(Boolean).slice(0, 4)
              : [],
            hook: clip(body.series.hook, 80),
          }
        : null,
    title: clip(body.title, 40),
    mechanism: clip(body.mechanism, 180),
    cost: clip(body.cost, 80),
  };
}

/**
 * 从一份已保存的副本反推生成参数（编辑 / 局部重生成后重新校验用）。
 * @param {any} record
 */
export function inputFromRecord(record) {
  return pickInput({
    genre: record.genre,
    dimension: record.dimension,
    difficulty: record.difficultyId || record.difficulty,
    place: record.place,
    fear: record.fear,
    task: record.task,
    type: record.type,
    size: record.size,
    style: record.style,
  });
}

/**
 * 编辑 / 重生成后保留原副本的身份字段：编号与封面跟着原始记录走。
 * @param {any} next
 * @param {any} existing
 */
export function keepIdentity(next, existing) {
  return {
    ...next,
    id: existing.id,
    image: existing.image,
    label: existing.label,
    source: existing.source,
    generatedAt: existing.generatedAt,
  };
}
