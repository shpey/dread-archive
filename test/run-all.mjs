#!/usr/bin/env node
/**
 * run-all.mjs —— 全量测试入口。
 *
 * 之前 `test:all` 是一长串 `&&`：
 *   - 没有先构建 dist/，share / multi-instance 在干净检出上必挂（短链要读 dist/index.html）；
 *   - 第一个失败就停，看不到其余套件的状态；
 *   - v25 / v30 两个套件根本不在列表里。
 *
 * 这里统一：先构建 → 逐个跑 → 汇总每个套件的结果与耗时 → 有失败就非零退出。
 *
 * 用法：
 *   node test/run-all.mjs               全部（浏览器套件找不到 Chrome 时自行跳过）
 *   node test/run-all.mjs --no-browser  跳过浏览器套件（CI 默认）
 *   node test/run-all.mjs selftest play 只跑指定套件
 */

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 不依赖外部服务的套件（上游都用本地 mock） */
export const CORE_SUITES = [
  'selftest',
  'auth',
  'integration',
  'stream',
  'image-retry',
  'usage',
  'backup',
  'share',
  'password',
  'cases-edit',
  'play',
  'plays',
  'concurrency',
  'multi-instance',
  'graceful',
  'v25',
  'v30',
  'security',
  'adversary',
  'v40',
];

/** 需要本机 Chrome / Chromium（可用 CHROME_PATH 指定） */
export const BROWSER_SUITES = ['browser', 'browser-auth'];

const args = process.argv.slice(2);
const noBrowser = args.includes('--no-browser');
const picked = args.filter((a) => !a.startsWith('--'));
const suites = picked.length ? picked : [...CORE_SUITES, ...(noBrowser ? [] : BROWSER_SUITES)];

const build = spawnSync(process.execPath, [join(ROOT, 'scripts', 'build.mjs')], { cwd: ROOT, stdio: 'inherit' });
if (build.status !== 0) {
  console.error('构建失败，测试中止');
  process.exit(1);
}

const results = [];
for (const name of suites) {
  const started = Date.now();
  console.log(`\n━━━━━━━━ ${name} ━━━━━━━━`);
  const run = spawnSync(process.execPath, [join(ROOT, 'test', `${name}.mjs`)], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
  process.stdout.write(run.stdout || '');
  process.stderr.write(run.stderr || '');
  const summary = /结果：(\d+) 通过 \/ (\d+) 失败/.exec(run.stdout || '');
  results.push({
    name,
    ok: run.status === 0,
    passed: summary ? Number(summary[1]) : null,
    failed: summary ? Number(summary[2]) : null,
    ms: Date.now() - started,
  });
}

console.log('\n━━━━━━━━ 汇总 ━━━━━━━━');
for (const r of results) {
  const counts = r.passed === null ? '' : ` ${r.passed} 通过 / ${r.failed} 失败`;
  console.log(`${r.ok ? '✓' : '✗'} ${r.name.padEnd(16)}${counts}  (${(r.ms / 1000).toFixed(1)}s)`);
}
const bad = results.filter((r) => !r.ok);
console.log(bad.length ? `\n${bad.length} 个套件失败：${bad.map((r) => r.name).join(', ')}` : '\n全部套件通过');
process.exit(bad.length ? 1 : 0);
