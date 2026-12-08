# 更新日志

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循语义化版本。

## [3.1.0] — 2026-12-08

不改玩法，只做结构、安全与工程化。

### 重构
- `server/server.mjs`（3088 行）拆成 `config.mjs`、`router.mjs`、`routes/`（10 个）、`lib/`（6 个）；
  入口剩约 140 行。
- 环境变量只在 `config.mjs` 读取；所有数值有上下限与默认值。
- 四套各写各的限流合并为一个 `SlidingWindowLimiter`（原来只有一套会清理过期 key）。
- 约 20 处重复的 Origin 校验、3 处图片删除、2 处图片输出合并；路由层统一兜底异常。
- `src/app.js`（5859 行）拆成 `src/app/` 下 33 个 ES 模块；共享可变状态集中到 `appState`。
- `scripts/build.mjs` 构建前静态校验具名导入导出，再按 `main.js` 顺序打包为单个 `dist/app.js`。

### 安全
- `X-Forwarded-For` 之前取最左项（客户端可伪造），能绕过所有按 IP 的限流；现在按 `TRUST_PROXY` 取最右 N 项。
- 登录 / 注册增加每 IP 限流（`AUTH_RATE_PER_IP`）。
- 局部重生成、AI 审查、NPC 交涉纳入全站每日额度（`ASSIST_DAILY_CAP`），不再能绕过 `DAILY_CAP` 无限调用模型。
- `guest_` 前缀保留给游客：禁止注册；游客清理只删除无密码、未绑定 linux.do 的账号（之前会误删真实账号及其数据）。
- linux.do 登录去掉「按邮箱自动绑定」（原实现从未生效，若生效则可借未验证邮箱抢占账号）；OAuth 用户名规整并保证唯一。
- 删除副本、登出增加 Origin 校验。
- `/s/<token>` 分享短链页补齐 CSP（内联脚本按 sha256 放行）、`X-Frame-Options`、`Referrer-Policy`。
- `/api/stats` 口令改为定长时间比较。
- 局部重生成拒绝原型链上的模块名（如 `constructor`）。

### 修复
- `readBody` 忽略调用方传入的 `maxBytes`：导入超过 16KB 的导出文件一律 413。
- 超过 16KB 的副本（V2 结构完整时很常见）保存 / 编辑 / 审查 / 交涉都会 413；上限改为 `RECORD_BODY_BYTES`（默认 256KB）。
- 对局白名单漏了 `useItem` / `investigate`，使用道具或追查真相的对局记不上；现在直接取引擎的行动表。
- 世界状态超长时被截断成半截 JSON，读回变成 `null`；现在超长返回 413，原状态不被覆盖。
- 非法百分号编码的 cookie / 路径会让接口 500；现在返回 4xx。
- 环境变量写成空值（`PORT=`、`DAILY_CAP=`）被当成 0；现在按未设置处理。
- `TEMPERATURE=0` 被替换成 0.85。
- 多个实例同时打开一个新数据库时，后启动的会因 `SQLITE_BUSY` / `duplicate column name` 崩溃（CI 上 multi-instance 偶发失败）：`busy_timeout` 提到最前，建表与迁移放进 `BEGIN IMMEDIATE` 事务。

### 性能
- 静态资源返回弱 ETag，`If-None-Match` 命中回 304；带构建哈希 `?v=` 的 `app.js` / `styles.css` 长期缓存（immutable），HTML 仍不缓存；支持 HEAD。

### 工程
- `test/run-all.mjs` 统一测试入口：先构建，补上遗漏的 v25 / v30 套件，按套件汇总。
- 新增 `npm run test:ci`、`test/security.mjs`（38 项）。
- 浏览器套件里过时的断言（文案、select 取值、删除计数）对齐当前界面：browser 138/7 → 144/1，browser-auth 卡死 → 90/0。
- GitHub Actions：Node 22 / 24 上跑 `npm run test:ci`。
- 浏览器套件支持 `CHROME_PATH`。
- `package.json` 版本号对齐为 3.1.0。

## [3.0.0] — 2026-12-07

动态世界时钟、NPC 记忆与阵营声望、SQLite 跨局持久化、神经符号 NPC 对话。详见 README。
