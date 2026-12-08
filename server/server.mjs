#!/usr/bin/env node
/**
 * server.mjs —— THE DREAD ARCHIVE（歧路档案）服务端入口
 *
 * 零第三方依赖，只用 Node 22.5+ 内置模块（node:sqlite）。
 *
 * 安全红线（改动前先读）：
 *   1. 模型 API Key 只从环境变量读。绝不写进前端、浏览器存储、日志、Git。
 *   2. 上游 baseURL / model / 采样参数一律取自环境变量，绝不从请求体读——
 *      否则这台机器就成了任何人都能 FREE 打的代理（SSRF + 无限刷额度）。
 *   3. 请求体只认白名单字段，长度全部截断。
 *   4. 不发任何 CORS 头：只给同源 nginx 反代用。
 *   5. 上游原始错误体不回给客户端，可能含账号信息。
 *
 * 模块结构：
 *   config.mjs          环境变量（唯一入口）
 *   router.mjs          URL → 处理函数
 *   routes/*.mjs        各业务接口
 *   lib/*.mjs           HTTP 工具、限流、额度、上游调用、指标、文件
 *   db / auth / oauth / imagery / prompt / validate / catalog  领域模块
 *
 * 环境变量见 .env.example。
 */

import http from 'node:http';

import { CFG, DB_FILE, IMAGE, PUBLIC_DIR } from './config.mjs';
import { beijingDayKey } from './daykey.mjs';
import { openDb, purgeGuestAccounts, purgeUsageBefore } from './db.mjs';
import { fail, errorText } from './lib/http.mjs';
import { removeImageFiles } from './lib/files.mjs';
import { dailyUsed, USAGE_KEEP_DAYS } from './lib/quota.mjs';
import { route } from './router.mjs';
import { resumePendingImages, sweepStalePendingImages, stopImageQueue } from './routes/images.mjs';

openDb(DB_FILE);

const server = http.createServer(async (req, res) => {
  /**
   * 兜住所有抛出：路由里万一有 bug（比如漏了 import、调用 undefined），
   * 不能让请求挂在那儿等超时。至少回一个 500，客户端能立刻看到失败。
   */
  try {
    await route(req, res);
  } catch (err) {
    fail(res, err);
  }
});

process.on('unhandledRejection', (err) => {
  console.error(`[dread] unhandledRejection: ${errorText(err)}`);
});

/**
 * 同步路由里抛的异常必须当场回 500（由上面的 try/catch 负责）。
 * 这里只兜进程级别的漏网之鱼，记日志、不退出。
 */
process.on('uncaughtException', (err) => {
  console.error(`[dread] uncaughtException: ${String(err?.stack || err).slice(0, 400)}`);
});

/** 游客是自动建的，会攒；启动时清一次七天前的，之后每 6 小时一次 */
function purgeGuests() {
  try {
    const cutoff = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
    const { rows: removed, files } = purgeGuestAccounts(cutoff);
    if (removed.length) console.log(`[dread] 清理游客账号 ${removed.length} 个`);
    // 游客的图也要跟着删，否则磁盘上会一直堆着没人引用的文件
    const goneFiles = removeImageFiles(files);
    if (goneFiles) console.log(`[dread] 清理游客配图 ${goneFiles} 张`);
    // 用量按天累计，留 30 天便于排查，再老的就清掉
    const usageCutoff = new Date(Date.now() - USAGE_KEEP_DAYS * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const purgedUsage = purgeUsageBefore(usageCutoff);
    if (purgedUsage) console.log(`[dread] 清理用量记录 ${purgedUsage} 行`);
  } catch (err) {
    console.error(`[dread] 清理游客失败: ${errorText(err).slice(0, 120)}`);
  }
}

server.listen(CFG.port, CFG.host, () => {
  purgeGuests();
  setInterval(purgeGuests, 6 * 3600 * 1000).unref();
  resumePendingImages();
  setInterval(sweepStalePendingImages, 2 * 60 * 1000).unref();
  console.log(
    `[dread] 监听 ${CFG.host}:${CFG.port} | public=${PUBLIC_DIR} | ` +
      `model=${CFG.model} configured=${CFG.configured} ` +
      `maxTokens=${CFG.maxTokens > 0 ? CFG.maxTokens : 'upstream-default'} ` +
      `retries=${CFG.retries} dailyCap=${CFG.dailyCap} | ` +
      `image=${IMAGE.enabled ? `${IMAGE.model}(timeout=${IMAGE.timeoutMs}ms,max=${IMAGE.maxImages})` : 'off'} | ` +
      `day=${beijingDayKey()} used=${dailyUsed()}`
  );
  if (!CFG.configured) {
    console.warn('[dread] 未配置 LLM_KEY / LLM_BASE_URL —— 前端会显示「演示模式」，生成按钮回退到预设样例。');
  }
});

// 导出句柄：集成测试要能优雅关闭，否则 Windows 上 process.exit 会和未关闭的
// 监听句柄抢跑，触发 libuv 断言。生产运行由进程信号关闭，不受影响。
export { server };

/**
 * 优雅关停。
 *
 * 为什么必须有：一次生成要 1-5 分钟，如果部署时 systemctl restart 直接杀进程，
 * 正在生成的那位用户会收到 502（实测踩到过：nginx 报
 * 「upstream prematurely closed connection」，用户看到的就是"生成失败"）。
 *
 * 这里的顺序是：停止接受新连接 → 等手上的请求做完 → 退出。
 * 配套 systemd 需要给足够长的 TimeoutStopSec，否则还是会被 SIGKILL。
 */
let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[dread] 收到 ${signal}，停止接受新连接，等待进行中的请求与当前配图完成…`);

  const serverClosed = new Promise((resolve) => server.close(resolve));
  const imageSettled = stopImageQueue();

  Promise.all([serverClosed, imageSettled]).then(() => {
    console.log('[dread] 已关停');
    process.exit(0);
  });

  // 兜底：比 systemd 的 TimeoutStopSec 略短，避免被 SIGKILL
  const graceMs = Math.max(5000, CFG.upstreamTimeoutMs + 10000);
  setTimeout(() => {
    console.error('[dread] 等待超时，强制退出');
    process.exit(1);
  }, graceMs).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
