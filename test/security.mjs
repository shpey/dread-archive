/**
 * security.mjs —— v3.1 安全与健壮性修复的回归测试。
 *
 * 每一条都对应一个真实踩过的问题：
 *   - guest_ 前缀能被注册，游客清理会把真实账号连数据一起删
 *   - 登录 / 注册不限次数
 *   - 非法 cookie / 路径编码让接口 500
 *   - 对局白名单漏了 useItem / investigate
 *   - 超过 16KB 的副本存不上；世界状态被截成半截 JSON
 *   - X-Forwarded-For 最左项可伪造，绕过按 IP 限流
 *   - 登出、删除副本没有 Origin 校验
 *   - /s/ 短链页没有 CSP / X-Frame-Options
 *   - /api/stats 口令非定长比较
 *
 * 跑法：node test/security.mjs
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 18931;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = mkdtempSync(join(tmpdir(), 'dread-sec-'));
const AUTH_LIMIT = 8;

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ─────────────────────────────── 纯函数：clientIp ─────────────── */

console.log('== clientIp 不信任客户端自填的 X-Forwarded-For ==');
{
  const { clientIp } = await import('../server/lib/http.mjs');
  const req = (xff) => ({ headers: xff === undefined ? {} : { 'x-forwarded-for': xff }, socket: { remoteAddress: '10.0.0.9' } });
  check('一层代理取最右项', clientIp(req('6.6.6.6, 1.2.3.4'), 1) === '1.2.3.4', clientIp(req('6.6.6.6, 1.2.3.4'), 1));
  check('伪造最左项无效', clientIp(req('9.9.9.9, 1.2.3.4'), 1) === clientIp(req('8.8.8.8, 1.2.3.4'), 1));
  check('两层代理取倒数第二项', clientIp(req('6.6.6.6, 1.2.3.4, 172.16.0.1'), 2) === '1.2.3.4');
  check('TRUST_PROXY=0 只看对端地址', clientIp(req('1.2.3.4'), 0) === '10.0.0.9');
  check('没有 XFF 用对端地址', clientIp(req(undefined), 1) === '10.0.0.9');
}

console.log('== 多个进程同时打开新库不崩 ==');
{
  const { execFile } = await import('node:child_process');
  const raceDir = mkdtempSync(join(tmpdir(), 'dread-race-'));
  const file = join(raceDir, 'race.db');
  const script = `import(${JSON.stringify(new URL('../server/db.mjs', import.meta.url).href)}).then((m) => { m.openDb(${JSON.stringify(file)}); console.log('ok'); })`;
  const runs = await Promise.all(
    Array.from({ length: 6 }, () =>
      new Promise((resolve) => {
        execFile(process.execPath, ['--input-type=module', '-e', script], (err, stdout, stderr) =>
          resolve({ ok: !err && stdout.includes('ok'), stderr: String(stderr).slice(0, 200) })
        );
      })
    )
  );
  const failed = runs.filter((r) => !r.ok);
  check('6 个进程同时建库全部成功', failed.length === 0, failed.map((r) => r.stderr).join(' | '));
  rmSync(raceDir, { recursive: true, force: true });
}

/* ─────────────────────────────── 起服务 ───────────────────────── */

async function waitFor(label, fn, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await sleep(150);
  }
  throw new Error(`等待超时：${label}（${String(last).slice(0, 120)}）`);
}

const app = spawn(process.execPath, [join('server', 'server.mjs')], {
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    ...process.env,
    PORT: String(PORT),
    HOST: '127.0.0.1',
    DATA_DIR,
    LLM_BASE_URL: '',
    LLM_KEY: '',
    IMAGE_BASE_URL: '',
    IMAGE_KEY: '',
    DAILY_CAP: '100',
    RATE_PER_IP: '100',
    AUTH_RATE_PER_IP: String(AUTH_LIMIT),
    STATS_TOKEN: 'correct-horse-battery',
    TRUST_PROXY: '0',
  },
});

function client() {
  let cookie = '';
  return async (path, { method = 'GET', body = null, headers = {}, raw = false } = {}) => {
    const init = { method, headers: { Accept: 'application/json', ...headers }, redirect: 'manual' };
    if (cookie && !init.headers.Cookie) init.headers.Cookie = cookie;
    if (body !== null) {
      init.headers['Content-Type'] = 'application/json';
      init.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const res = await fetch(`${BASE}${path}`, init);
    const set = res.headers.get('set-cookie');
    if (set) {
      const first = set.split(';')[0];
      cookie = first.endsWith('=') ? '' : first;
    }
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, json, text: raw ? text : '', headers: res.headers };
  };
}

const record = (extra = {}) => ({
  title: '安全测试副本',
  intro: '钟楼的走廊每隔十三分钟就会恢复原样，只有被月光照到的那段楼梯例外。',
  place: '钟楼废墟',
  dimension: '现实层',
  difficulty: '微恐',
  fear: '时间与因果',
  task: '寻找遗失的钥匙',
  mechanism: '钟楼每十三分钟重置一次走廊布局。',
  rules: ['第一声钟响时先看值班簿', '沿有月光的楼梯下行', '不要走进亮着灯的钟室'],
  truth: '报时机关是老钟匠留下的。',
  entities: [{ name: '值夜人', form: '穿旧制服', behavior: '巡视', tell: '影子慢半拍' }],
  keyChoices: [{ choice: '先看值班簿', consequence: '拿到真实日期' }],
  endings: [{ title: '准点离场', condition: '钟响前下楼', text: '路灯刚好亮起。' }],
  image: '/assets/covers/clocktower.webp',
  id: 'CASE-SEC',
  source: 'model',
  ...extra,
});

try {
  await waitFor('应用就绪', async () => (await fetch(`${BASE}/api/health`)).ok, 20000);

  console.log('== guest_ 前缀保留给游客 ==');
  {
    const c = client();
    const res = await c('/api/auth/register', { method: 'POST', body: { username: 'guest_0123456789abcdef', password: 'whatever-pass-1' } });
    check('注册 guest_ 开头被拒', res.status === 400, String(res.status));
    const res2 = await c('/api/auth/register', { method: 'POST', body: { username: 'GUEST_upper', password: 'whatever-pass-1' } });
    check('大小写变体也被拒', res2.status === 400, String(res2.status));
  }

  const owner = client();
  const reg = await owner('/api/auth/register', { method: 'POST', body: { username: 'secowner', password: 'owner-pass-1' } });
  check('正常注册', reg.status === 200, String(reg.status));

  console.log('== 非法编码不再 500 ==');
  {
    const c = client();
    const me = await c('/api/auth/me', { headers: { Cookie: 'dread_session=%E0%A4%A; dread_guest=%ZZ' } });
    check('坏 cookie → 不是 500', me.status < 500, String(me.status));
    const bad = await owner('/api/cases/%E0%A4%A');
    check('坏路径编码 → 不是 500', bad.status < 500, String(bad.status));
    const badShared = await fetch(`${BASE}/api/shared/%E0%A4%A`);
    check('坏分享 token 编码 → 不是 500', badShared.status < 500, String(badShared.status));
  }

  console.log('== 大副本能保存 ==');
  let bigKey = '';
  {
    const bigRecord = record({ truth: '真相'.repeat(6000) }); // ≈ 36KB UTF-8
    const res = await owner('/api/cases', { method: 'POST', body: { record: bigRecord } });
    bigKey = res.json?.caseKey || '';
    check('超过 16KB 的副本保存成功', res.status === 200 && Boolean(bigKey), String(res.status));
    const huge = await owner('/api/cases', { method: 'POST', body: { record: record({ truth: 'x'.repeat(400 * 1024) }) } });
    check('超过上限仍然 413', huge.status === 413, String(huge.status));
  }

  console.log('== 世界状态超长被拒而不是截断 ==');
  {
    const ok = await owner('/api/world-state', { method: 'PUT', body: { scope: 'sec-scope', state: { clock: 3 } } });
    check('正常写入', ok.status === 200, String(ok.status));
    const tooBig = await owner('/api/world-state', { method: 'PUT', body: { scope: 'sec-scope', state: { blob: 'y'.repeat(15000), more: 'z'.repeat(2000) } } });
    check('超长返回 413', tooBig.status === 413, String(tooBig.status));
    const read = await owner('/api/world-state?scope=sec-scope');
    check('原状态没被半截 JSON 覆盖', read.json?.state?.clock === 3, JSON.stringify(read.json).slice(0, 120));
  }

  console.log('== 对局白名单与引擎一致 ==');
  {
    const res = await owner('/api/plays', {
      method: 'POST',
      body: { choices: ['observe', 'useItem', 'investigate', 'follow'], endingKind: 'best', turns: 4, clue: 3, sanity: 80, timeLeft: 10 },
    });
    check('useItem / investigate 能记录', res.status === 200, `${res.status} ${JSON.stringify(res.json).slice(0, 100)}`);
    const badAct = await owner('/api/plays', {
      method: 'POST',
      body: { choices: ['observe', '__proto__'], endingKind: 'best', turns: 2, clue: 0, sanity: 80, timeLeft: 10 },
    });
    check('未知行动仍被拒', badAct.status === 400, String(badAct.status));
  }

  console.log('== Origin 校验 ==');
  {
    const evil = { Origin: 'https://evil.example' };
    const del = await owner(`/api/cases/${bigKey}`, { method: 'DELETE', headers: evil });
    check('跨站删除副本被拒', del.status === 403, String(del.status));
    const still = await owner('/api/cases');
    check('副本还在', (still.json?.cases || []).some((c) => c.caseKey === bigKey));
    const out = await owner('/api/auth/logout', { method: 'POST', headers: evil });
    check('跨站登出被拒', out.status === 403, String(out.status));
    const me = await owner('/api/auth/me');
    check('仍是登录状态', me.json?.user?.username === 'secowner', JSON.stringify(me.json).slice(0, 100));
  }

  console.log('== 短链页安全头 ==');
  {
    const share = await owner(`/api/cases/${bigKey}/share`, { method: 'POST' });
    const token = share.json?.token || '';
    check('分享成功', Boolean(token), String(share.status));
    const page = await fetch(`${BASE}/s/${token}`, { redirect: 'manual' });
    if (page.status === 200) {
      const csp = page.headers.get('content-security-policy') || '';
      check('有 CSP', csp.includes("default-src 'self'"), csp);
      check('内联脚本按哈希放行', /script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/.test(csp), csp);
      check('禁止被嵌入', page.headers.get('x-frame-options') === 'DENY');
      const html = await page.text();
      const inline = html.match(/<script>([^<]*)<\/script>/)?.[1] || '';
      const { createHash } = await import('node:crypto');
      const hash = createHash('sha256').update(inline).digest('base64');
      check('哈希与页面脚本一致', csp.includes(`'sha256-${hash}'`));
    } else {
      check('短链页（无 dist 时 302）', page.status === 302, String(page.status));
    }
  }

  console.log('== 静态资源缓存 ==');
  {
    const index = await fetch(`${BASE}/`);
    const html = await index.text();
    check('HTML 不缓存', index.headers.get('cache-control') === 'no-store', index.headers.get('cache-control'));
    const appSrc = html.match(/src="(\/app\.js\?v=[^"]+)"/)?.[1];
    if (appSrc) {
      const js = await fetch(`${BASE}${appSrc}`);
      const etag = js.headers.get('etag');
      await js.arrayBuffer();
      check('带哈希的资源长期缓存', /immutable/.test(js.headers.get('cache-control') || ''), js.headers.get('cache-control'));
      check('有 ETag', Boolean(etag));
      const again = await fetch(`${BASE}${appSrc}`, { headers: { 'If-None-Match': etag } });
      check('ETag 命中返回 304', again.status === 304, String(again.status));
      const stale = await fetch(`${BASE}${appSrc}`, { headers: { 'If-None-Match': 'W/"0-0"' } });
      check('ETag 不符返回 200', stale.status === 200, String(stale.status));
      await stale.arrayBuffer();
      const bare = await fetch(`${BASE}/app.js`);
      await bare.arrayBuffer();
      check('不带哈希的资源每次协商', bare.headers.get('cache-control') === 'no-cache', bare.headers.get('cache-control'));
    } else {
      check('dist/index.html 引用了带哈希的 app.js', false, html.slice(0, 200));
    }
  }

  console.log('== /api/stats 口令 ==');
  {
    const wrong = await fetch(`${BASE}/api/stats`, { headers: { 'x-stats-token': 'correct-horse-batterx' } });
    check('错误口令 403', wrong.status === 403, String(wrong.status));
    const right = await fetch(`${BASE}/api/stats`, { headers: { 'x-stats-token': 'correct-horse-battery' } });
    check('正确口令 200', right.status === 200, String(right.status));
  }

  console.log('== 登录限流 ==');
  {
    const c = client();
    const statuses = [];
    // 已经用过：2 次 guest 注册 + 1 次正常注册；伪造 XFF 不能换桶（TRUST_PROXY=0）
    for (let i = 0; i < AUTH_LIMIT; i += 1) {
      const r = await c('/api/auth/login', {
        method: 'POST',
        body: { username: 'secowner', password: `wrong-${i}` },
        headers: { 'X-Forwarded-For': `203.0.113.${i}` },
      });
      statuses.push(r.status);
    }
    check('超过次数返回 429', statuses.includes(429), statuses.join(','));
    check('之前的失败是 401', statuses[0] === 401, String(statuses[0]));
  }
} catch (error) {
  fail += 1;
  console.log(`  ✗ 异常：${error?.stack || error}`);
} finally {
  app.kill('SIGTERM');
  await sleep(300);
  rmSync(DATA_DIR, { recursive: true, force: true });
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
