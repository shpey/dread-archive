// @ts-check
/**
 * build.mjs —— 无第三方依赖的构建脚本，输出到 dist/。
 *
 * 前端源码是 src/app/*.js 下的 ES 模块（入口 src/app/main.js）。构建时按 main.js 的
 * import 顺序把它们拼成一个经典脚本 dist/app.js：
 *   - 去掉 import 语句与 export 关键字（所有顶层名字在拆分前同处一个作用域，天然不冲突）；
 *   - 先做静态校验：每个具名 import 必须是目标模块真实导出的名字，否则构建失败；
 *   - 产物与拆分前的单文件 app.js 加载方式一致（defer 经典脚本、一次请求）。
 *
 * 其余文件（样式、试玩引擎等动态 import 的 .mjs、静态资源）原样复制，带内容哈希防缓存。
 */

import { createHash } from 'node:crypto';
import { cpSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_DIR = path.join(projectRoot, 'src', 'app');

/** 运行时动态 import 的独立模块，必须一起发出去 */
const RUNTIME_MODULES = ['play-engine.mjs', 'play-config.mjs', 'adversary.mjs', 'personal.mjs', 'creator-export.mjs', 'case-auditor.mjs'];

const IMPORT_RE = /^import\s+(?:([\s\S]*?)\s+from\s+)?["']([^"']+)["'];?[ \t]*\r?\n/gm;
const EXPORT_DECL_RE = /^export\s+(?=(?:async\s+)?function\b|const\b|let\b|var\b|class\b)/gm;

/**
 * @param {string} source
 * @returns {{ specifier: string, names: string[] }[]}
 */
function parseImports(source) {
  const out = [];
  for (const m of source.matchAll(IMPORT_RE)) {
    const clause = (m[1] || '').trim();
    let names = [];
    if (clause) {
      const braces = /^\{([\s\S]*)\}$/.exec(clause);
      if (!braces) throw new Error(`只支持具名导入（import { a } from ...），遇到：import ${clause}`);
      names = braces[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (names.some((n) => /\sas\s/.test(n))) throw new Error(`打包不支持 import 重命名：${clause}`);
    }
    out.push({ specifier: m[2], names });
  }
  return out;
}

/** @param {string} source */
function exportedNames(source) {
  const names = new Set();
  const re = /^export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm;
  for (const m of source.matchAll(re)) names.add(m[1]);
  return names;
}

/**
 * 读入口的 import 顺序，校验后拼成单文件。导出供测试使用。
 * @param {string} appDir
 */
export function bundleApp(appDir = APP_DIR) {
  const entry = readFileSync(path.join(appDir, 'main.js'), 'utf8');
  const order = parseImports(entry).map((i) => i.specifier);
  if (!order.length) throw new Error('src/app/main.js 里没有任何 import');

  /** @type {Map<string, string>} */
  const sources = new Map();
  for (const spec of order) {
    if (!spec.startsWith('./')) throw new Error(`入口只能导入相对模块：${spec}`);
    sources.set(spec, readFileSync(path.join(appDir, spec), 'utf8'));
  }

  // 静态校验：具名导入必须存在；被导入的模块必须也在入口列表里（否则不会被打进包）
  const problems = [];
  for (const [spec, source] of sources) {
    for (const imp of parseImports(source)) {
      const target = sources.get(imp.specifier);
      if (!target) {
        problems.push(`${spec} 导入了未在 main.js 登记的模块 ${imp.specifier}`);
        continue;
      }
      const exported = exportedNames(target);
      for (const name of imp.names) {
        if (!exported.has(name)) problems.push(`${spec} 从 ${imp.specifier} 导入的 ${name} 不存在`);
      }
    }
    const leftover = source.replace(IMPORT_RE, '').replace(EXPORT_DECL_RE, '');
    if (/^export\b/m.test(leftover)) problems.push(`${spec} 含有打包不支持的 export 形式（只支持 export function/const/let/class）`);
    if (/^import\s/m.test(leftover)) problems.push(`${spec} 含有无法识别的 import 语句`);
  }
  if (problems.length) throw new Error(`前端模块校验失败：\n  - ${problems.join('\n  - ')}`);

  const parts = order.map((spec) => {
    const body = sources.get(spec).replace(IMPORT_RE, '').replace(EXPORT_DECL_RE, '');
    return `/* ── src/app/${spec.slice(2)} ── */\n${body.trim()}\n`;
  });
  return `/* 歧路档案 · 由 scripts/build.mjs 从 src/app/*.js 打包生成，请勿直接编辑 */\n${parts.join('\n')}`;
}

/** @param {string | Buffer} content */
const shortHash = (content) => createHash('sha256').update(content).digest('hex').slice(0, 8);

function build() {
  const dist = path.join(projectRoot, 'dist');
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });

  const appJs = bundleApp();
  const css = readFileSync(path.join(projectRoot, 'src/styles.css'));
  const cssHash = shortHash(css);
  const jsHash = shortHash(appJs);

  const indexSrc = readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
  const scriptTag = '<script type="module" src="/src/app/main.js"></script>';
  if (!indexSrc.includes(scriptTag)) throw new Error(`index.html 里找不到入口 ${scriptTag}`);
  const html = indexSrc
    .replace('href="/src/styles.css"', `href="/styles.css?v=${cssHash}"`)
    .replace(scriptTag, `<script src="/app.js?v=${jsHash}" defer></script>`);
  writeFileSync(path.join(dist, 'index.html'), html);
  writeFileSync(path.join(dist, 'app.js'), appJs);
  for (const file of RUNTIME_MODULES) {
    copyFileSync(path.join(projectRoot, 'src', file), path.join(dist, file));
  }
  writeFileSync(path.join(dist, 'styles.css'), css);
  copyFileSync(path.join(projectRoot, 'favicon.svg'), path.join(dist, 'favicon.svg'));
  cpSync(path.join(projectRoot, 'assets'), path.join(dist, 'assets'), { recursive: true });
  console.log(`Built static site into dist/ (css=${cssHash} js=${jsHash})`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  build();
}
