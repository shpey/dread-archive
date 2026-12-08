/**
 * routes/generate.mjs —— 副本生成（非流式 + 流式 SSE）。
 */

import { CFG, MAX_BODY_BYTES } from '../config.mjs';
import { beijingDayKey } from '../daykey.mjs';
import { buildUserPrompt, systemPromptFor } from '../prompt.mjs';
import { extractJson, validateRecord, describeFailure, salvageRecord, contentWarnings } from '../validate.mjs';
import { pickInput } from '../input.mjs';
import { clientIp, maskIp, readBody, sendJson, errorText } from '../lib/http.mjs';
import { callUpstream, streamUpstream } from '../lib/upstream.mjs';
import { rateAllow, dailyTake, dailyUsed } from '../lib/quota.mjs';
import { noteGenerateOk, noteGenerateFail } from '../lib/metrics.mjs';

/** 校验不通过 → 回给前端的失败描述 */
function failureFromCheck(checked) {
  return {
    ok: false,
    kind: checked.reason === 'mirrored' ? 'mirrored-rules' : 'malformed',
    field: checked.field,
    reason: checked.reason,
    message: describeFailure(checked),
  };
}

export async function handleGenerate(req, res) {
  const ip = clientIp(req);

  if (!CFG.configured) {
    // 没有服务配置就如实说，让前端进入演示模式
    sendJson(res, 200, { ok: false, kind: 'unconfigured' });
    return;
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, kind: 'badinput' });
    return;
  }

  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    sendJson(res, 413, { ok: false, kind: 'badinput' });
    return;
  }

  if (!rateAllow(ip)) {
    console.error(`[dread] 429 限流 ip=${maskIp(ip)}`);
    sendJson(res, 429, { ok: false, kind: 'ratelimit' });
    return;
  }

  let raw;
  try {
    raw = await readBody(req);
  } catch (err) {
    sendJson(res, err?.tooLarge ? 413 : 400, { ok: false, kind: 'badinput' });
    return;
  }

  let body;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    body = null;
  }
  const input = pickInput(body);
  if (!input) {
    sendJson(res, 400, { ok: false, kind: 'badinput' });
    return;
  }

  if (!dailyTake()) {
    console.error(`[dread] 每日额度用尽 day=${beijingDayKey()} cap=${CFG.dailyCap}`);
    sendJson(res, 200, { ok: false, kind: 'quota' });
    return;
  }

  const user = buildUserPrompt(input);
  const started = Date.now();

  let lastFailure = null;
  const attempts = 1 + CFG.retries;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const system = systemPromptFor(input.genre);
    const up = await callUpstream(system, user);

    if (!up.ok) {
      console.error(
        `[dread] 上游失败 attempt=${attempt} kind=${up.kind} status=${up.status} ` +
          `ip=${maskIp(ip)} ms=${Date.now() - started}`
      );
      // 鉴权 / 额度 / 超时重试也没用，直接回报
      sendJson(res, 200, { ok: false, kind: up.kind });
      return;
    }

    const json = extractJson(up.text);
    if (!json) {
      console.error(`[dread] 无法解析 JSON attempt=${attempt} finish=${up.finish} len=${up.text.length}`);
      lastFailure = { ok: false, kind: 'malformed', field: 'root', message: '返回内容不是合法 JSON' };
      continue;
    }

    const checked = validateRecord(json, input);
    if (!checked.ok) {
      console.error(
        `[dread] 校验失败 attempt=${attempt} field=${checked.field} reason=${checked.reason}`
      );
      lastFailure = failureFromCheck(checked);
      continue;
    }

    console.log(
      `[dread] 200 ok id=${checked.record.id} attempt=${attempt} ` +
        `dim=${input.dimension.id} lvl=${input.difficulty.id} ip=${maskIp(ip)} ` +
        `ms=${Date.now() - started} used=${dailyUsed()}/${CFG.dailyCap}`
    );
    // 打点：非流式（向后兼容接口）也要计入，否则统计只覆盖一半流量
    noteGenerateOk({ ms: Date.now() - started, attempt });

    sendJson(res, 200, { ok: true, record: checked.record, attempts: attempt, warnings: contentWarnings(checked.record) });
    return;
  }

  console.error(`[dread] ${attempts} 次尝试均失败 ip=${maskIp(ip)} ms=${Date.now() - started}`);
  noteGenerateFail(lastFailure?.kind);
  sendJson(res, 200, lastFailure ?? { ok: false, kind: 'malformed', message: '生成失败' });
}

/**
 * 流式生成：把"正在干什么"实时推给前端。
 *
 * 事件类型：
 *   stage     阶段切换（组装提示词 / 调用模型 / 解析 / 校验）
 *   log       一行日志（带时间戳的进度、重试、耗时）
 *   reasoning 模型思考增量 —— 这是"黑客帝国滚动代码"的主体
 *   content   正文增量（真正要解析的 JSON）
 *   usage     token 用量
 *   done      最终结果（record）
 *   error     失败原因
 *
 * 为什么用 POST + SSE 而不是 EventSource：EventSource 只能 GET，
 * 而生成要带表单参数。所以前端用 fetch 读流，手工解析 SSE。
 */
export async function handleGenerateStream(req, res) {
  const ip = clientIp(req);

  if (!CFG.configured) {
    sendJson(res, 200, { ok: false, kind: 'unconfigured' });
    return;
  }
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, kind: 'badinput' });
    return;
  }
  if (!rateAllow(ip)) {
    sendJson(res, 429, { ok: false, kind: 'ratelimit' });
    return;
  }

  let body;
  try {
    body = JSON.parse((await readBody(req)).toString('utf8'));
  } catch {
    sendJson(res, 400, { ok: false, kind: 'badinput' });
    return;
  }
  const input = pickInput(body);
  if (!input) {
    sendJson(res, 400, { ok: false, kind: 'badinput' });
    return;
  }
  if (!dailyTake()) {
    sendJson(res, 200, { ok: false, kind: 'quota' });
    return;
  }

  // ── SSE 头：必须关掉一切缓冲，否则用户要等到结束才一次性看到 ──
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff',
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  let closed = false;
  req.on('close', () => {
    closed = true;
  });

  const started = Date.now();
  const send = (event, data) => {
    if (closed) return;
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      closed = true;
    }
  };
  const log = (text, level = 'info') => send('log', { level, text, t: Date.now() - started });

  try {
    log(`收到请求 · ${input.genre.name} · 维度 ${input.dimension.name} · 难度 ${input.difficulty.label}`);
    log(`地点 ${input.place.name} · ${input.genre.sourceLabel} ${input.fear} · 目标 ${input.task}`);

    const user = buildUserPrompt(input);
    const system = systemPromptFor(input.genre);
    send('stage', { name: 'prompt', label: '01 世界观与提示词构建', detail: `${user.length} 字` });
    log(`系统提示词 ${system.length} 字 / 用户提示词 ${user.length} 字`);
    log(`上游 ${CFG.model} · 温度 ${CFG.temperature} · ${CFG.maxTokens > 0 ? `max_tokens ${CFG.maxTokens}` : '不限制输出长度'}`);
    log('开始调用模型，思考过程会实时滚在这里…');

    const attempts = 1 + CFG.retries;
    let lastFailure = null;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (closed) return;
      if (attempt > 1) {
        // 重试不能只说"上一次不合格"——把具体哪一项不合格带出来，
        // 用户才知道这次等待是在补什么
        const why = lastFailure ? lastFailure.message : '上一次结构不合格';
        send('stage', { name: 'retry', label: `第 ${attempt} 次尝试`, detail: why });
        log(`第 ${attempt} 次尝试开始（上次：${why}）`, 'warn');
      }

      let reasoningChars = 0;
      let contentChars = 0;
      let up;
      try {
        send('stage', { name: 'model', label: '02 规则·人物·分支推演', detail: CFG.model });
        up = await streamUpstream({
          system,
          user,
          onDelta: (kind, delta) => {
            if (kind === 'reasoning') {
              reasoningChars += delta.length;
              send('reasoning', { delta });
            } else {
              contentChars += delta.length;
              send('content', { delta });
            }
          },
          onUsage: (usage) => send('usage', usage),
        });
      } catch (err) {
        const kind = err?.timeout ? 'timeout' : err?.status === 401 || err?.status === 403 ? 'auth' : 'network';
        console.error(`[dread] 流式上游失败 attempt=${attempt} kind=${kind} msg=${errorText(err).slice(0, 160)}`);
        log(`上游失败：${kind}`, 'error');
        send('error', { kind, message: kind === 'timeout' ? '模型响应超时' : '模型通道异常' });
        return;
      }

      send('stage', { name: 'parse', label: '03 副本结构化解析', detail: `思考 ${reasoningChars} 字 / 正文 ${contentChars} 字` });
      log(`模型返回完毕 · 思考 ${reasoningChars} 字 · 正文 ${contentChars} 字 · ${(up.elapsedMs / 1000).toFixed(1)}s`);
      if (up.fromReasoning) log('正文为空，改从思考内容里提取结构', 'warn');

      const json = extractJson(up.text);
      if (!json) {
        log('没解析出 JSON，准备重试', 'error');
        lastFailure = { ok: false, kind: 'unparsable', message: '返回内容不是合法 JSON' };
        continue;
      }

      send('stage', { name: 'validate', label: '04 逻辑与可达性校验' });
      let checked = validateRecord(json, input);
      let salvageNotes = null;

      /**
       * 校验不过时先试一次"保守修正"：只截掉超量的、去掉重复的规则，
       * 绝不替模型编内容。救得回来就不必让用户白等两分钟。
       */
      if (!checked.ok) {
        const salvaged = salvageRecord(json, input);
        if (salvaged) {
          const again = validateRecord(salvaged.raw, input);
          if (again.ok) {
            log(`校验未通过（${describeFailure(checked)}），已自动修正：${salvaged.notes.join('；')}`, 'warn');
            send('stage', { name: 'salvage', label: '自动修正', detail: salvaged.notes.join('；') });
            checked = again;
            salvageNotes = salvaged.notes;
          }
        }
      }

      if (!checked.ok) {
        log(`校验未通过：${describeFailure(checked)}（字段 ${checked.field}）`, 'error');
        lastFailure = failureFromCheck(checked);
        continue;
      }

      log(`校验通过 · 规则 ${checked.record.rules.length} 条 · 实体 ${checked.record.entities.length} 个 · 结局 ${checked.record.endings.length} 个`, 'ok');
      send('stage', { name: 'done', label: '05 文本成稿（配图队列中）', detail: `${((Date.now() - started) / 1000).toFixed(1)}s` });
      log(`总耗时 ${((Date.now() - started) / 1000).toFixed(1)}s · 第 ${attempt} 次尝试通过`, 'ok');
      // 打点：成功、耗时、是否修正/重试
      noteGenerateOk({ ms: Date.now() - started, attempt, salvaged: Boolean(salvageNotes) });

      send('done', {
        record: checked.record,
        attempts: attempt,
        elapsedMs: Date.now() - started,
        salvaged: salvageNotes,
        warnings: contentWarnings(checked.record),
      });
      return;
    }

    console.error(`[dread] 流式生成 ${attempts} 次均失败 ip=${maskIp(ip)}`);
    // 失败打点：记下最后一次失败的类型，便于区分"模型通道"和"校验不合格"
    noteGenerateFail(lastFailure?.kind);
    send('error', lastFailure || { kind: 'malformed', message: '生成失败' });
  } catch (err) {
    console.error(`[dread] 流式生成异常: ${errorText(err).slice(0, 200)}`);
    send('error', { kind: 'server', message: '服务端异常' });
  } finally {
    if (!closed) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
  }
}
