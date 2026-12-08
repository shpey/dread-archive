/**
 * multi-instance.mjs —— 多实例部署下的行为。
 *
 * 服务是单实例跑的，但"额度"和"限流"用的是不是同一套存储，
 * 决定了将来多实例部署时会不会出问题。这里跑两个进程共享同一个库，
 * 直接看结果。
 *
 * 跑法：node test/multi-instance.mjs
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const APP_A = 18931;
const APP_B = 18932;
const MOCK = 18933;
const DATA_DIR = mkdtempSync(join(tmpdir(), 'dread-multi-'));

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

async function waitFor(label, fn, timeoutMs = 20000) {
  const started = Date.now();
  for (;;) {
    try {
      if (await fn()) return true;
    } catch {
      /* 继续等 */
    }
    if (Date.now() - started > timeoutMs) throw new Error(`等待超时：${label}`);
    await sleep(200);
  }
}

const children = [];
function startServer(port) {
  const child = spawn(process.execPath, [join('server', 'server.mjs')], {
    // stderr 保留：实例起不来时能看到原因，而不是只有一句"等待超时"
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR,
      LLM_BASE_URL: `http://127.0.0.1:${MOCK}/v1`,
      LLM_KEY: 'k',
      LLM_MODEL: 'mock',
      RETRIES: '0',
      DAILY_CAP: '1',
    },
  });
  children.push(child);
  return child;
}

function cleanup() {
  for (const child of children) {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }
  try {
    rmSync(DATA_DIR, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

const mock = spawn(process.execPath, [join('test', 'mock-upstream.mjs'), String(MOCK), '0'], { stdio: 'ignore' });
children.push(mock);
startServer(APP_A);
startServer(APP_B);

const body = {
  dimension: '现实层',
  difficulty: '微恐',
  place: '钟楼废墟',
  fear: '时间与因果',
  task: '寻找遗失的钥匙',
  type: '恐怖探索',
  size: '中型副本',
  style: '中式恐怖',
};

try {
  await waitFor('A 就绪', async () => (await fetch(`http://127.0.0.1:${APP_A}/api/health`)).ok);
  await waitFor('B 就绪', async () => (await fetch(`http://127.0.0.1:${APP_B}/api/health`)).ok);

  console.log('== 每日额度跨实例共享 ==');
  {
    const a = await fetch(`http://127.0.0.1:${APP_A}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
      .then((r) => r.json())
      .catch((err) => ({ ok: false, message: String(err) }));

    const b = await fetch(`http://127.0.0.1:${APP_B}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
      .then((r) => r.json())
      .catch((err) => ({ ok: false, message: String(err) }));

    check('A 实例拿到额度', a.ok === true, JSON.stringify(a).slice(0, 80));
    check('B 实例看不到剩余额度', b.ok === false && b.kind === 'quota', JSON.stringify(b).slice(0, 80));

    const health = await (await fetch(`http://127.0.0.1:${APP_B}/api/health`)).json();
    check('B 实例读到的用量也是 1', health.dailyUsed === 1, String(health.dailyUsed));
  }

  console.log('== 副本数据跨实例可见 ==');
  {
    let cookie = '';
    const reg = await fetch(`http://127.0.0.1:${APP_A}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'multi' + (Date.now() % 100000), password: 'multi-pass-123' }),
    });
    const set = reg.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];

    const record = {
      title: '多实例副本',
      intro: 'x'.repeat(80),
      place: '钟楼废墟',
      dimension: '现实层',
      difficulty: '微恐',
      fear: '时间与因果',
      task: '寻找遗失的钥匙',
      mechanism: 'm'.repeat(50),
      truth: 'y'.repeat(40),
      rules: ['a', 'b', 'c'],
      entities: [{ name: 'e', form: 'f' }],
      keyChoices: [
        { choice: 'a', consequence: 'b' },
        { choice: 'c', consequence: 'd' },
      ],
      endings: [
        { title: '好', condition: 'c', text: 'x' },
        { title: '坏', condition: 'c', text: 'y' },
      ],
      reward: 'r',
      cost: 'c',
      type: '恐怖探索',
      size: '中型副本',
      style: '中式恐怖',
      id: 'CASE-1',
    };
    await fetch(`http://127.0.0.1:${APP_A}/api/cases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ record }),
    });

    const fromB = await (
      await fetch(`http://127.0.0.1:${APP_B}/api/cases`, { headers: { Cookie: cookie } })
    ).json();
    check('B 实例能读到 A 实例写的副本', (fromB.cases || []).length === 1, String((fromB.cases || []).length));
  }
} finally {
  cleanup();
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail === 0 ? 0 : 1;
