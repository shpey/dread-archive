// @ts-check
/**
 * upstream.mjs —— OpenAI 兼容 /chat/completions 调用。
 *
 * 安全红线：baseURL / model / 采样参数一律取自 config.mjs（环境变量），
 * 绝不从请求体读；上游原始错误体不回给客户端。
 */

import httpModule from 'node:http';
import httpsModule from 'node:https';

import { CFG } from '../config.mjs';

/**
 * @param {string} system
 * @param {string} user
 * @param {boolean} stream
 */
function chatPayload(system, user, stream) {
  return {
    model: CFG.model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    temperature: CFG.temperature,
    stream,
    ...(CFG.maxTokens > 0 ? { max_tokens: CFG.maxTokens } : {}),
  };
}

/**
 * 非流式调用，等完整响应。
 *
 * 不抛异常：失败以 { kind, status } 返回，kind ∈ auth | quota | upstream | empty | truncated | timeout | network。
 * @param {string} system
 * @param {string} user
 * @returns {Promise<{ ok: true, text: string, finish: string | null } | { ok?: undefined, kind: string, status: number | string }>}
 */
export async function callUpstream(system, user, { timeoutMs = CFG.upstreamTimeoutMs } = {}) {
  const ctrl = new AbortController();
  // 每回合都要等的调用（「它」）传更短的超时：等太久不如降级成启发式
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const res = await fetch(CFG.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${CFG.key}`,
      },
      body: JSON.stringify(chatPayload(system, user, false)),
      signal: ctrl.signal,
    });

    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {
        /* ignore */
      }
      if (res.status === 401 || res.status === 403) return { kind: 'auth', status: res.status };
      if (res.status === 402 || res.status === 429) return { kind: 'quota', status: res.status };
      return { kind: 'upstream', status: res.status };
    }

    let json;
    try {
      json = await res.json();
    } catch {
      return { kind: 'empty', status: res.status };
    }

    const choice = json?.choices?.[0];
    const message = choice?.message ?? {};
    const content = typeof message.content === 'string' ? message.content : '';
    const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content : '';
    // 推理模型（Agents-A1 / DeepSeek-R1 等）可能把内容写进 reasoning_content
    const text = content.trim() ? content : reasoning;

    if (!text.trim()) {
      return { kind: String(choice?.finish_reason ?? '') === 'length' ? 'truncated' : 'empty', status: res.status };
    }
    return { ok: true, text, finish: choice?.finish_reason ?? null };
  } catch (err) {
    const aborted = /** @type {any} */ (err)?.name === 'AbortError';
    return { kind: aborted ? 'timeout' : 'network', status: aborted ? 'timeout' : 'fetch-failed' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 向上游发起流式请求，边收边把思考/正文增量交给回调。
 *
 * 为什么单独写一份：callUpstream 用的是 fetch + 等完整响应，
 * 拿不到"正在想什么"。用户等 1-3 分钟只看到"正在生成"会以为是卡死，
 * 这里把 SSE 一段段解出来，前端就能实时滚动。
 *
 * 只连直连，不走代理：LLM 通道本来就在境外可直连，加代理反而多一跳。
 * 如果以后要代理，参照 oauth.mjs 的 tunnel 实现。
 *
 * @param {{ system: string, user: string, onDelta?: (kind: 'reasoning' | 'content', delta: string) => void, onUsage?: (usage: any) => void }} options
 * @returns {Promise<{ ok: true, text: string, finish: string | null, usage: any, fromReasoning: boolean, elapsedMs: number }>}
 */
export function streamUpstream({ system, user, onDelta, onUsage }) {
  return new Promise((resolve, reject) => {
    const url = new URL(CFG.endpoint);
    const secure = url.protocol === 'https:';
    const transport = secure ? httpsModule : httpModule;
    const payload = JSON.stringify(chatPayload(system, user, true));

    const req = transport.request({
      method: 'POST',
      host: url.hostname,
      port: url.port || (secure ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${CFG.key}`,
        Accept: 'text/event-stream',
        'Content-Length': Buffer.byteLength(payload),
      },
      timeout: CFG.upstreamTimeoutMs,
    });

    const state = { text: '', reasoning: '', finish: null, usage: null, startedAt: Date.now() };

    req.on('response', (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(Object.assign(new Error(`上游 HTTP ${res.statusCode}`), { status: res.statusCode }));
        return;
      }

      let buffer = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buffer += chunk;
        // SSE：事件之间用空行分隔；这里逐行消费，兼容 \r\n
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index).replace(/\r$/, '');
          buffer = buffer.slice(index + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let json;
          try {
            json = JSON.parse(data);
          } catch {
            continue;
          }
          const choice = json?.choices?.[0];
          if (json?.usage) {
            state.usage = json.usage;
            if (onUsage) onUsage(json.usage);
          }
          if (!choice) continue;
          if (choice.finish_reason) state.finish = choice.finish_reason;
          const delta = choice.delta || {};
          if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
            state.reasoning += delta.reasoning_content;
            if (onDelta) onDelta('reasoning', delta.reasoning_content);
          }
          if (typeof delta.content === 'string' && delta.content) {
            state.text += delta.content;
            if (onDelta) onDelta('content', delta.content);
          }
        }
      });

      res.on('end', () => {
        // 缺正文时退回思考内容：推理模型可能把 JSON 写在 reasoning 里
        const text = state.text.trim() ? state.text : state.reasoning;
        resolve({
          ok: true,
          text,
          finish: state.finish,
          usage: state.usage,
          fromReasoning: !state.text.trim() && Boolean(state.reasoning.trim()),
          elapsedMs: Date.now() - state.startedAt,
        });
      });

      res.on('error', reject);
    });

    req.on('timeout', () => {
      req.destroy(Object.assign(new Error('上游超时'), { timeout: true }));
    });
    req.on('error', (err) => {
      const e = /** @type {any} */ (err);
      if (e?.timeout || e?.code === 'ETIMEDOUT') reject(Object.assign(new Error('上游超时'), { timeout: true }));
      else reject(err);
    });

    req.write(payload);
    req.end();
  });
}
