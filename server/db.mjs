/**
 * db.mjs —— SQLite 数据层（零依赖，用 Node 22 内置的 node:sqlite）。
 *
 * 为什么要数据库：需求是「用户隔离 + 数据隔离」，那就必须有服务端持久化。
 * 选 node:sqlite 而不是 Postgres 的理由：单机、单进程、用户量是几十级，
 * 一个文件就是全部状态，备份就是 cp，不需要额外依赖和连接池。
 *
 * 隔离原则（改动前先读）：
 *   1. 凡是要落到用户身上的查询，SQL 里**必须**带 user_id 条件。
 *      不允许出现"先按 id 查出来再在 JS 里判断归属"——那种写法漏一次就是越权。
 *   2. case 的对外展示编号（CASE-603）可能撞车，所以主键用服务端生成的 UUID。
 *   3. 图像按 case 归属，读取时要连 case 的 user_id 一起校验。
 */

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

let db = null;

const SCHEMA = `

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  email         TEXT UNIQUE,
  password_hash TEXT,                       -- linux.do 登录的用户可以为空
  display_name  TEXT,
  avatar_url    TEXT,
  linuxdo_sub   TEXT UNIQUE,                -- linux.do 的稳定用户标识
  created_at    TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,              -- 只存哈希，库泄露也拿不到可用会话
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip         TEXT,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_exp  ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS oauth_states (
  state      TEXT PRIMARY KEY,              -- 防 CSRF 的一次性 state
  code_verifier TEXT NOT NULL,              -- PKCE
  redirect_to TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cases (
  case_key   TEXT PRIMARY KEY,              -- 服务端 UUID，隔离用
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  record     TEXT NOT NULL,                 -- 前端渲染用的完整 JSON
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cases_user ON cases(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS images (
  case_key   TEXT NOT NULL REFERENCES cases(case_key) ON DELETE CASCADE,
  target     TEXT NOT NULL,                 -- scene / entity-0 / entity-1 / prop ...
  kind       TEXT NOT NULL,                 -- 场景 / 怪物 / 道具
  label      TEXT,
  prompt     TEXT,
  file       TEXT,                          -- 相对 data/images 的路径
  mime       TEXT,
  status     TEXT NOT NULL,                 -- pending / ready / failed
  error      TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (case_key, target)
);

/* 每日用量。
   之前额度存在进程内存里，重启就归零 —— 部署一次额度就重置。
   落库后按天累计，重启不影响。
   day 用北京时间日期（beijingDayKey），口径与服务端一致。 */
CREATE TABLE IF NOT EXISTS usage_daily (
  day        TEXT NOT NULL,
  scope      TEXT NOT NULL,                 -- 'generate'（站级） | 'image'（按人）
  actor      TEXT NOT NULL,                 -- 'site' 或 userId
  used       INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (day, scope, actor)
);

/* 分享链接。
   token 本身就是凭证（32 字节 base64url），拿到就能只读访问这份副本。
   级联删除：副本被删或用户注销，链接立刻失效，不留悬空分享。 */
CREATE TABLE IF NOT EXISTS shares (
  token      TEXT PRIMARY KEY,
  case_key   TEXT NOT NULL REFERENCES cases(case_key) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  expires_at TEXT,                       -- 为空表示永久有效
  views      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_shares_case ON shares(case_key);

/* V3.0 跨周目动态世界记忆：按用户 × 副本（或样例编号）隔离保存 NPC 记忆、态度与势力好感度。 */
/* v4「它知道你」：开局问卷的答案。只有正式账号、且玩家选了「保存到账号」才会有这一行。
   存的是清洗后的短文本；不进导出、不进分享、不发给模型。 */
CREATE TABLE IF NOT EXISTS profiles (
  user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  answers    TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS world_states (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope_key  TEXT NOT NULL,
  state_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, scope_key)
);

/* 对局记录。
   存的是"选择序列 + 结算结果"：引擎是确定性的，有序列就能原样回放。
   case_key 可空 —— 游客或者在本地样例上试玩时没有服务端副本。 */
CREATE TABLE IF NOT EXISTS plays (
  id           TEXT PRIMARY KEY,
  case_key     TEXT REFERENCES cases(case_key) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  record_id    TEXT,                      -- CASE-XXX 展示编号
  title        TEXT,
  difficulty   TEXT,
  choices      TEXT NOT NULL,             -- JSON 数组：observe / follow / force
  turns        INTEGER NOT NULL,
  clue         INTEGER NOT NULL,
  sanity       INTEGER NOT NULL,
  time_left    INTEGER NOT NULL,
  ending_kind  TEXT NOT NULL,             -- best / normal / bad / lost
  ending_title TEXT,
  -- 每日副本：全站同一天玩同一份副本时记这一天；普通对局为 NULL
  challenge_day TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plays_user ON plays(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_plays_case ON plays(case_key, created_at DESC);
`;

/** 打开（或创建）数据库。调用一次即可，重复调用返回同一实例。 */
export function openDb(file) {
  if (db) return db;
  mkdirSync(dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  // busy_timeout 必须最先设：之前写在 SCHEMA 里 journal_mode 之后，
  // 两个实例同时打开新库时，后一个在切 WAL / 建表 / 加列时会直接 SQLITE_BUSY 或
  // "duplicate column name" 崩掉（CI 上 multi-instance 偶发失败就是这个）
  db.exec('PRAGMA busy_timeout = 5000');
  // 切 WAL 时若另一个进程正在切，SQLite 可能绕过 busy_timeout 直接返回 SQLITE_BUSY
  // （Node 24 的 CI 上出现过 "database is locked"），所以这里自己重试
  for (let attempt = 0; ; attempt++) {
    try {
      db.exec('PRAGMA journal_mode = WAL');
      break;
    } catch (err) {
      const busy = err && (err.errcode === 5 || err.errcode === 6 || /locked|busy/i.test(String(err.message)));
      if (!busy || attempt >= 50) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  db.exec('PRAGMA foreign_keys = ON');
  // 建表与迁移放进一个 IMMEDIATE 事务：多个进程同时启动时串行执行，
  // 后来的那个看到的已经是迁移完的表结构
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(SCHEMA);
    migrate(db);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return db;
}

/**
 * 增量迁移。
 *
 * SQLite 的 ALTER TABLE 没有 "ADD COLUMN IF NOT EXISTS"，
 * 所以按 PRAGMA table_info 逐个检查再改。
 * 已存在的库升级时只会走这里，不碰 CREATE TABLE IF NOT EXISTS。
 */
function ensureColumn(d, table, column, definition) {
  const columns = d.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (columns.includes(column)) return false;
  // SQLite 语法要求列名在前：ADD COLUMN <name> <type>
  d.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  console.log(`[db] 迁移：${table} 增加 ${column}`);
  return true;
}

function migrate(d) {
  // 副本编辑需要记录最后修改时间（原表只有 created_at）
  ensureColumn(d, 'cases', 'updated_at', 'TEXT');
  // 每日副本要按天归档对局
  ensureColumn(d, 'plays', 'challenge_day', 'TEXT');
  /**
   * 系列：续作要能挂到前作上。
   *
   * 存父副本的 case_key——不是系列名。系列是一棵树，父子关系比"给个名字"
   * 更准：改名不会断链，也能直接查出"这一支的所有续作"。
   */
  ensureColumn(d, 'cases', 'parent_key', 'TEXT');
  /**
   * 系列名只写在根节点上。
   *
   * 不给系列单独建表：系列的存在本来就由 parent_key 表达，
   * 名字是根的属性，查的时候沿 parent 找到根取一次就行。
   */
  ensureColumn(d, 'cases', 'series_name', 'TEXT');
  // 分享链接有效期：老数据为空 = 永久，行为不变
  ensureColumn(d, 'shares', 'expires_at', 'TEXT');
  // 忘了密码时的自救通道：存的也是 scrypt 哈希，用一次就清掉
  ensureColumn(d, 'users', 'recovery_hash', 'TEXT');
  // v4：对局里「它」的回放数据（槽位名 + 开局记忆 + 每回合采纳的模型意图）；老记录为空 = 没有对手
  ensureColumn(d, 'plays', 'adversary', 'TEXT');
  // 索引必须等列补好再建：老库上先建索引会报 "no such column"
  d.exec('CREATE INDEX IF NOT EXISTS idx_plays_day ON plays(challenge_day, created_at DESC)');
  d.exec('CREATE INDEX IF NOT EXISTS idx_cases_parent ON cases(parent_key)');
}

export function getDb() {
  if (!db) throw new Error('数据库尚未初始化，先调用 openDb()');
  return db;
}

/* ─────────────────────────────────────────── 通用小工具 ─────────────── */

export const nowIso = () => new Date().toISOString();

/** 生成 UUID（node:crypto 自带，不用第三方） */
export function uuid() {
  return crypto.randomUUID();
}

/* ─────────────────────────────────────────── 用户 ───────────────────── */

export function createUser({ username, email = null, passwordHash = null, displayName = null, linuxdoSub = null, avatarUrl = null }) {
  const d = getDb();
  const id = uuid();
  const ts = nowIso();
  d.prepare(
    `INSERT INTO users (id, username, email, password_hash, display_name, avatar_url, linuxdo_sub, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, username, email, passwordHash, displayName, avatarUrl, linuxdoSub, ts);
  return findUserById(id);
}

export function findUserById(id) {
  return getDb().prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
}

export function findUserByUsername(username) {
  return getDb().prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username) || null;
}

export function findUserByEmail(email) {
  if (!email) return null;
  return getDb().prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(email) || null;
}

export function findUserByLinuxdoSub(sub) {
  if (!sub) return null;
  return getDb().prepare('SELECT * FROM users WHERE linuxdo_sub = ?').get(sub) || null;
}

export function touchLogin(userId) {
  getDb().prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowIso(), userId);
}

/** 改密码：只更新哈希 */
export function updateUserPassword(userId, passwordHash) {
  return getDb().prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, userId).changes > 0;
}

/** 存恢复码哈希（和密码一样走 scrypt，不存原文） */
export function setUserRecovery(userId, recoveryHash) {
  return getDb().prepare('UPDATE users SET recovery_hash = ? WHERE id = ?').run(recoveryHash, userId).changes > 0;
}

/** 清掉恢复码：一次性，用过就作废 */
export function clearUserRecovery(userId) {
  return getDb().prepare('UPDATE users SET recovery_hash = NULL WHERE id = ?').run(userId).changes > 0;
}

/**
 * 绑定 linux.do 账号到已有用户。
 * 只允许绑到还空着的行，避免两个账号抢同一个 sub。
 */
export function bindLinuxdo(userId, { sub, avatarUrl, displayName }) {
  const d = getDb();
  const taken = findUserByLinuxdoSub(sub);
  if (taken && taken.id !== userId) return null;
  d.prepare(
    `UPDATE users SET linuxdo_sub = ?,
       avatar_url = COALESCE(?, avatar_url),
       display_name = COALESCE(display_name, ?)
     WHERE id = ? AND (linuxdo_sub IS NULL OR linuxdo_sub = ?)`
  ).run(sub, avatarUrl || null, displayName || null, userId, sub);
  return findUserById(userId);
}

/* ─────────────────────────────────────────── 会话 ───────────────────── */

export function createSession({ tokenHash, userId, expiresAt, ip = null, userAgent = null }) {
  getDb()
    .prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?)')
    .run(tokenHash, userId, nowIso(), expiresAt, ip, userAgent ? String(userAgent).slice(0, 200) : null);
}

export function findSession(tokenHash) {
  return (
    getDb()
      .prepare(
        `SELECT s.token_hash, s.expires_at, u.id AS user_id, u.username, u.display_name, u.avatar_url, u.email
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`
      )
      .get(tokenHash) || null
  );
}

export function deleteSession(tokenHash) {
  getDb().prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

/**
 * 删掉某个用户的全部会话，可选保留当前这一条。
 * 改密码时用：其他设备上的登录必须失效，但自己这台别被踢下线。
 */
export function deleteSessionsForUser(userId, exceptTokenHash = null) {
  const d = getDb();
  if (exceptTokenHash) {
    return d.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, exceptTokenHash).changes;
  }
  return d.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId).changes;
}

export function purgeExpiredSessions() {
  getDb().prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso());
}

/* ─────────────────────────────────────────── OAuth state ────────────── */

export function saveOauthState({ state, codeVerifier, redirectTo = null }) {
  getDb()
    .prepare('INSERT INTO oauth_states (state, code_verifier, redirect_to, created_at) VALUES (?, ?, ?, ?)')
    .run(state, codeVerifier, redirectTo, nowIso());
}

/** 取出并立刻删除：state 是一次性的 */
export function takeOauthState(state) {
  const d = getDb();
  const row = d.prepare('SELECT * FROM oauth_states WHERE state = ?').get(state);
  if (!row) return null;
  d.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);
  // 超过 10 分钟的 state 一律作废
  if (Date.now() - Date.parse(row.created_at) > 10 * 60 * 1000) return null;
  return row;
}

export function purgeOldOauthStates() {
  const cutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  getDb().prepare('DELETE FROM oauth_states WHERE created_at < ?').run(cutoff);
}

/* ─────────────────────────────────────────── 副本 ───────────────────── */

export function insertCase({ caseKey, userId, record, parentKey = null }) {
  getDb()
    .prepare('INSERT INTO cases (case_key, user_id, record, created_at, parent_key) VALUES (?, ?, ?, ?, ?)')
    .run(caseKey, userId, JSON.stringify(record), nowIso(), parentKey || null);
}

/**
 * 系列总览：把有续作的副本按根节点归组。
 *
 * 战绩册要看的是"我有几个系列、各几部"，不是每份副本一行。
 * 孤副本不算系列（只有一部的不叫系列），由调用方自己决定要不要显示。
 */
export function seriesOverview(userId) {
  const rows = getDb()
    .prepare(
      `SELECT c.case_key, c.parent_key, c.record, c.created_at, c.series_name,
              EXISTS(SELECT 1 FROM images i
                      WHERE i.case_key = c.case_key AND i.target = 'scene' AND i.status = 'ready') AS has_scene
         FROM cases c
        WHERE c.user_id = ?
        ORDER BY c.created_at ASC`
    )
    .all(userId);

  const byKey = new Map();
  for (const row of rows) {
    let record = {};
    try {
      record = JSON.parse(row.record);
    } catch {
      record = {};
    }
    byKey.set(row.case_key, {
      caseKey: row.case_key,
      parentKey: row.parent_key || null,
      seriesName: row.series_name || null,
      hasScene: Boolean(row.has_scene),
      title: record.title || '未命名',
      place: record.place || '',
      createdAt: row.created_at,
    });
  }

  // 找每条的根（沿 parent 往上走，最多 50 层防环）
  const rootOf = (key) => {
    let current = byKey.get(key);
    let guard = 0;
    while (current?.parentKey && byKey.has(current.parentKey) && guard < 50) {
      current = byKey.get(current.parentKey);
      guard += 1;
    }
    return current?.caseKey || key;
  };

  const groups = new Map();
  for (const item of byKey.values()) {
    const root = rootOf(item.caseKey);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(item);
  }

  /** 从根到自己的层级：同一秒内建的多部也能排对 */
  const depthOf = (key) => {
    let current = byKey.get(key);
    let depth = 0;
    let guard = 0;
    while (current?.parentKey && byKey.has(current.parentKey) && guard < 50) {
      current = byKey.get(current.parentKey);
      depth += 1;
      guard += 1;
    }
    return depth;
  };

  const out = [];
  for (const [root, items] of groups) {
    if (items.length < 2) continue; // 单部不叫系列
    const rootItem = byKey.get(root) || items[0];
    // 按层级排，而不是按创建时间：批量建的多部 created_at 可能撞在同一毫秒
    const ordered = [...items].sort((a, b) => depthOf(a.caseKey) - depthOf(b.caseKey) || (a.createdAt < b.createdAt ? -1 : 1));
    out.push({
      rootKey: root,
      // 系列名优先用用户起的名字，没起就用首部标题
      name: rootItem.seriesName || rootItem.title,
      title: rootItem.title,
      place: rootItem.place,
      count: ordered.length,
      // 封面用首部的场景图：一套作品该有一张统一的图
      coverUrl: rootItem.hasScene ? `/media/${root}/scene` : null,
      titles: ordered.map((i) => i.title),
      lastAt: ordered.map((i) => i.createdAt).sort().pop(),
    });
  }
  return out.sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
}

/**
 * 给系列改名。
 *
 * 传入链上任意一部都行——先找到根，名字永远写在根上。
 * 名字只影响展示，不改 parent_key，链接关系不受影响。
 */
export function renameSeries(userId, caseKey, name) {
  const db = getDb();
  // 找根：沿 parent 往上
  let current = db
    .prepare('SELECT case_key, parent_key FROM cases WHERE case_key = ? AND user_id = ?')
    .get(caseKey, userId);
  if (!current) return null;
  let guard = 0;
  while (current.parent_key && guard < 50) {
    const parent = db
      .prepare('SELECT case_key, parent_key FROM cases WHERE case_key = ? AND user_id = ?')
      .get(current.parent_key, userId);
    if (!parent) break;
    current = parent;
    guard += 1;
  }
  const clean = String(name ?? '').trim().slice(0, 40);
  db.prepare('UPDATE cases SET series_name = ? WHERE case_key = ? AND user_id = ?').run(
    clean || null,
    current.case_key,
    userId
  );
  return { rootKey: current.case_key, name: clean || null };
}

/**
 * 查一条副本所属的整条系列链。
 *
 * 从当前这条往上找到根，再往下把同根的所有续作取出来——
 * 系列是一棵树，玩家看到的是"这一支"，不是"所有同名副本"。
 * 所有权在 SQL 里卡死（user_id = ?），别人的系列拿不到。
 */
export function seriesOf(userId, caseKey, { withRecords = false } = {}) {
  const db = getDb();
  const byKey = new Map();
  const rows = db
    .prepare(
      `WITH RECURSIVE chain(case_key, parent_key, depth) AS (
         SELECT case_key, parent_key, 0 FROM cases WHERE case_key = ? AND user_id = ?
         UNION
         SELECT c.case_key, c.parent_key, chain.depth + 1
           FROM cases c JOIN chain ON c.case_key = chain.parent_key
          WHERE c.user_id = ?
       )
       SELECT case_key FROM chain`
    )
    .all(caseKey, userId, userId);
  for (const row of rows) byKey.set(row.case_key, true);

  // 找出这批里的根（parent 不在集合内或为空）
  const keys = [...byKey.keys()];
  const placeholders = keys.map(() => '?').join(',');
  const detail = keys.length
    ? db
        .prepare(`SELECT case_key, parent_key, record, created_at FROM cases WHERE user_id = ? AND case_key IN (${placeholders})`)
        .all(userId, ...keys)
    : [];
  if (!detail.length) return [];

  const info = new Map(
    detail.map((row) => {
      let record = {};
      try {
        record = JSON.parse(row.record);
      } catch {
        record = {};
      }
      return [row.case_key, { caseKey: row.case_key, parentKey: row.parent_key, seriesName: row.series_name || null, title: record.title || '未命名', createdAt: row.created_at }];
    })
  );
  const rootKey = [...info.values()].find((v) => !v.parentKey || !info.has(v.parentKey))?.caseKey;

  // 从根往下展开整棵树（只限这名用户的副本）
  const descendants = db
    .prepare(
      `WITH RECURSIVE tree(case_key, depth) AS (
         SELECT ? , 0
         UNION
         SELECT c.case_key, tree.depth + 1 FROM cases c JOIN tree ON c.parent_key = tree.case_key WHERE c.user_id = ?
       )
       SELECT c.case_key, c.parent_key, c.record, c.created_at, c.series_name
         FROM cases c JOIN tree ON c.case_key = tree.case_key
        WHERE c.user_id = ?
        ORDER BY tree.depth ASC, c.created_at ASC`
    )
    .all(rootKey, userId, userId);

  // 系列名在根上：找到根那一行取一次，整条链都用同一个名字
  const rootRow = descendants.find((row) => row.case_key === rootKey);
  const seriesName = rootRow?.series_name || null;

  return descendants.map((row) => {
    let record = {};
    try {
      record = JSON.parse(row.record);
    } catch {
      record = {};
    }
    const item = {
      caseKey: row.case_key,
      parentKey: row.parent_key,
      title: record.title || '未命名',
      place: record.place || '',
      difficulty: record.difficulty || '',
      createdAt: row.created_at,
      seriesName,
    };
    // 导出全套时才带完整内容：时间线只要标题，多传几 KB 没必要
    if (withRecords) item.record = record;
    return item;
  });
}

export function listCases(userId, limit = 50) {
  return getDb()
    .prepare(
      `SELECT c.case_key, c.record, c.created_at, c.updated_at,
              (SELECT 1 FROM images i
                WHERE i.case_key = c.case_key AND i.target = 'scene' AND i.status = 'ready') AS has_scene
         FROM cases c
        WHERE c.user_id = ?
        ORDER BY c.created_at DESC
        LIMIT ?`
    )
    .all(userId, limit)
    .map((row) => ({
      ...JSON.parse(row.record),
      caseKey: row.case_key,
      savedAt: row.created_at,
      editedAt: row.updated_at,
      // 档案库的封面优先用生成出来的场景图，别再千篇一律用预设素材
      sceneUrl: row.has_scene ? `/media/${row.case_key}/scene` : null,
    }));
}

/** 关键：带 user_id 条件，别人的 case 查不出来 */
export function findCaseForUser(caseKey, userId) {
  const row = getDb()
    .prepare('SELECT case_key, record, created_at, updated_at FROM cases WHERE case_key = ? AND user_id = ?')
    .get(caseKey, userId);
  if (!row) return null;
  return { ...JSON.parse(row.record), caseKey: row.case_key, savedAt: row.created_at, editedAt: row.updated_at };
}

/** 保存编辑后的副本内容。同样带 user_id，改不到别人的。 */
export function updateCaseForUser(caseKey, userId, record) {
  return (
    getDb()
      .prepare('UPDATE cases SET record = ?, updated_at = ? WHERE case_key = ? AND user_id = ?')
      .run(JSON.stringify(record), nowIso(), caseKey, userId).changes > 0
  );
}

/**
 * 导入一份导出文件。
 *
 * 关键点：
 *   - 副本 key 全部重新生成，用 keyMap 把导出的 parentKey 映射到新 key，
 *     否则导入进来的系列会指向旧的（别人的/不存在的）key
 *   - 整个导入包在一个事务里：中途出错就回滚，不留半份数据
 *   - 每日挑战的对局跳过——那是全站同一天的记录，导进来会污染当日榜单
 */
export function importUserData(userId, payload) {
  const db = getDb();
  if (!payload || typeof payload !== 'object') return { ok: false, kind: 'badinput' };

  const cases = Array.isArray(payload.cases) ? payload.cases.slice(0, 300) : [];
  const plays = Array.isArray(payload.plays) ? payload.plays.slice(0, 2000) : [];
  const keyMap = new Map();
  let casesImported = 0;
  let playsImported = 0;
  let skipped = 0;
  let duplicates = 0;

  /**
   * 去重：按「档案编号 + 标题」判断这份副本是不是已经在账号里。
   *
   * 备份文件会被反复导入（换设备、误操作、定期恢复），每次都新建一份的话，
   * 副本列表会越导越多，而且内容完全重复。命中已有副本时复用它的 key，
   * 这样后面的对局和系列关系还能正确挂上去。
   */
  /** 对局去重：用「副本 + 结局 + 步数 + 线索 + 选择序列」当指纹，重复导入不会翻倍 */
  const existingPlays = new Set(
    db
      .prepare('SELECT case_key, ending_title, turns, clue, choices FROM plays WHERE user_id = ?')
      .all(userId)
      .map((r) => `${r.case_key || ''}|${r.ending_title || ''}|${r.turns}|${r.clue}|${r.choices}`)
  );

  const existingBySig = new Map();
  for (const row of db.prepare('SELECT case_key, record FROM cases WHERE user_id = ?').all(userId)) {
    let rec = null;
    try {
      rec = JSON.parse(row.record);
    } catch {
      rec = null;
    }
    if (!rec?.id || !rec?.title) continue;
    existingBySig.set(`${rec.id}|${rec.title}`, row.case_key);
  }

  db.exec('BEGIN');
  try {
    for (const item of cases) {
      const record = item?.record;
      if (!record || typeof record !== 'object' || !record.title) {
        skipped += 1;
        continue;
      }
      // 已经在账号里的（同档案编号 + 同标题）不再新建，只记录映射，
      // 让后续的 parentKey 和 plays 还能指到它
      const sig = record.id ? `${record.id}|${record.title}` : null;
      const existingKey = sig ? existingBySig.get(sig) : null;
      if (existingKey) {
        keyMap.set(String(item.caseKey || existingKey), existingKey);
        duplicates += 1;
        continue;
      }
      const newKey = uuid();
      keyMap.set(String(item.caseKey || newKey), newKey);
      // 没有展示编号的（手写 / 别的工具导出的）补一个，否则档案库卡片没有编号可显示。
      // 编号撞了也没关系：档案库按 caseKey 区分云端副本，编号只是展示用
      const stored = record.id ? record : { ...record, id: `CASE-${String(100 + crypto.getRandomValues(new Uint32Array(1))[0] % 900)}` };
      insertCase({ caseKey: newKey, userId, record: stored, parentKey: null });
      casesImported += 1;
    }

    // 第二遍补父链与系列名：此时所有新 key 都已生成
    for (const item of cases) {
      const newKey = keyMap.get(String(item.caseKey));
      if (!newKey) continue;
      const parent = item.parentKey ? keyMap.get(String(item.parentKey)) : null;
      if (parent) {
        db.prepare('UPDATE cases SET parent_key = ? WHERE case_key = ? AND user_id = ?').run(parent, newKey, userId);
      }
      if (item.seriesName) {
        db.prepare('UPDATE cases SET series_name = ? WHERE case_key = ? AND user_id = ?').run(
          String(item.seriesName).slice(0, 40),
          newKey,
          userId
        );
      }
    }

    for (const play of plays) {
      if (!play || !play.endingKind) {
        skipped += 1;
        continue;
      }
      // 每日挑战不导：那是全站共享的那一天，导进来会让当天榜单重复计数
      if (play.challengeDay) {
        skipped += 1;
        continue;
      }
      const mappedCase = play.caseKey ? keyMap.get(String(play.caseKey)) : null;
      if (play.caseKey && !mappedCase) {
        skipped += 1;
        continue;
      }
      const fingerprint = `${mappedCase || ''}|${play.endingTitle || ''}|${Number(play.turns) || 0}|${Number(play.clue) || 0}|${JSON.stringify(Array.isArray(play.choices) ? play.choices : [])}`;
      if (existingPlays.has(fingerprint)) {
        duplicates += 1;
        continue;
      }
      existingPlays.add(fingerprint);
      insertPlay({
        userId,
        caseKey: mappedCase || null,
        recordId: play.recordId,
        title: play.title,
        difficulty: play.difficulty,
        choices: Array.isArray(play.choices) ? play.choices : [],
        turns: Number(play.turns) || 0,
        clue: Number(play.clue) || 0,
        sanity: Number(play.sanity) || 0,
        timeLeft: Number(play.timeLeft) || 0,
        endingKind: play.endingKind,
        endingTitle: play.endingTitle,
      });
      playsImported += 1;
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { ok: true, casesImported, playsImported, skipped, duplicates };
}

/**
 * 删除一份副本。
 *
 * 两件事必须在删行之前做完，否则数据就烂了：
 *   1. 把它的子副本接到它的父节点上 —— 否则删掉系列中间那部，
 *      后面的续作会变成孤儿，整条系列直接散架（实测：删中间那部之后
 *      系列从 3 部变成 0 个系列）。
 *   2. 收集它的配图文件路径 —— 删行之后 images 级联没了，就不知道该删哪些文件，
 *      磁盘上会一直堆着没人引用的图。
 *
 * 返回 { removed, files }；调用方负责把 files 从磁盘上删掉。
 */
export function deleteCaseForUser(caseKey, userId) {
  const db = getDb();
  const row = db
    .prepare('SELECT parent_key FROM cases WHERE case_key = ? AND user_id = ?')
    .get(caseKey, userId);
  if (!row) return { removed: false, files: [] };

  const files = db
    .prepare("SELECT file FROM images WHERE case_key = ? AND file IS NOT NULL AND file <> ''")
    .all(caseKey)
    .map((item) => item.file);

  // 子副本上移一层，系列不断链
  db.prepare('UPDATE cases SET parent_key = ? WHERE parent_key = ? AND user_id = ?').run(
    row.parent_key || null,
    caseKey,
    userId
  );

  const r = db.prepare('DELETE FROM cases WHERE case_key = ? AND user_id = ?').run(caseKey, userId);
  return { removed: r.changes > 0, files };
}

/* ─────────────────────────────────────────── 图像 ───────────────────── */

export function upsertImage({ caseKey, target, kind, label, prompt, file, mime, status, error = null }) {
  getDb()
    .prepare(
      `INSERT INTO images (case_key, target, kind, label, prompt, file, mime, status, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(case_key, target) DO UPDATE SET
         kind=excluded.kind, label=excluded.label, prompt=excluded.prompt,
         file=excluded.file, mime=excluded.mime, status=excluded.status, error=excluded.error`
    )
    .run(caseKey, target, kind, label, prompt, file, mime, status, error, nowIso());
}

export function listImages(caseKey) {
  return getDb()
    .prepare('SELECT target, kind, label, status, mime, error FROM images WHERE case_key = ? ORDER BY created_at')
    .all(caseKey);
}

export function findImage(caseKey, target) {
  return getDb().prepare('SELECT * FROM images WHERE case_key = ? AND target = ?').get(caseKey, target) || null;
}

/** 列出所有停在 pending 状态的配图任务（用于服务重启后自动续画或清理） */
export function listPendingImages() {
  return getDb()
    .prepare(
      `SELECT i.case_key, i.target, i.kind, i.label, i.prompt, i.created_at,
              c.user_id, c.record, u.username
         FROM images i
         JOIN cases c ON c.case_key = i.case_key
         JOIN users u ON u.id = c.user_id
        WHERE i.status = 'pending'
        ORDER BY i.created_at ASC`
    )
    .all();
}

/* ─────────────────────────────────────────── 每日用量 ───────────────── */

export function readDailyUsage({ day, scope, actor }) {
  const row = getDb()
    .prepare('SELECT used FROM usage_daily WHERE day = ? AND scope = ? AND actor = ?')
    .get(day, scope, actor);
  return row ? row.used : 0;
}

/**
 * 占用一次额度。
 *
 * 单进程单线程写，所以"先读后写"不存在竞态；不额外加事务。
 * limit <= 0 视为不限量（但仍计数，方便统计）。
 * 返回 { ok, used, remaining }，调用方据此决定拒绝还是放行。
 */
export function takeDailyUsage({ day, scope, actor, limit = 0 }) {
  const d = getDb();
  const used = readDailyUsage({ day, scope, actor });
  if (limit > 0 && used >= limit) {
    return { ok: false, used, remaining: 0 };
  }
  const next = used + 1;
  d.prepare(
    `INSERT INTO usage_daily (day, scope, actor, used, updated_at)
     VALUES (?, ?, ?, 1, ?)
     ON CONFLICT(day, scope, actor)
     DO UPDATE SET used = used + 1, updated_at = excluded.updated_at`
  ).run(day, scope, actor, nowIso());
  return { ok: true, used: next, remaining: limit > 0 ? Math.max(0, limit - next) : null };
}

/** 清掉早于某天的用量行（按天累计，留一点历史便于排查） */
export function purgeUsageBefore(day) {
  return getDb().prepare('DELETE FROM usage_daily WHERE day < ?').run(day).changes;
}

/** 游客被清理时，它的用量行也一起删，否则表会无限长 */
export function purgeUsageForActor(actor) {
  return getDb().prepare('DELETE FROM usage_daily WHERE actor = ?').run(actor).changes;
}

/* ─────────────────────────────────────────── 分享 ───────────────────── */

/** 取该副本当前有效的分享（没有就返回 null） */
export function findActiveShare(caseKey) {
  const row =
    getDb()
      .prepare(
        'SELECT * FROM shares WHERE case_key = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC LIMIT 1'
      )
      .get(caseKey, nowIso()) || null;
  if (!row) return null;
  // 显式映射：前端和路由拿到的字段名要稳定，不能跟着数据库列名走
  return {
    token: row.token,
    caseKey: row.case_key,
    userId: row.user_id,
    createdAt: row.created_at,
    revokedAt: row.revoked_at || null,
    expiresAt: row.expires_at || null,
    views: row.views,
  };
}

/**
 * 建分享链接。
 *
 * days = 0 / 不传 → 永久有效（expires_at 为空），老数据行为不变。
 * 有效天数走 UTC 时间戳，比较时也按 UTC，避免跨时区算错一天。
 */
export function createShare({ token, caseKey, userId, days = 0 }) {
  const expiresAt = Number(days) > 0 ? new Date(Date.now() + Number(days) * 24 * 3600 * 1000).toISOString() : null;
  getDb()
    .prepare('INSERT INTO shares (token, case_key, user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(token, caseKey, userId, nowIso(), expiresAt);
  return findActiveShare(caseKey);
}

/** 撤销该副本的所有有效分享 */
export function revokeShares(caseKey, userId) {
  const r = getDb()
    .prepare('UPDATE shares SET revoked_at = ? WHERE case_key = ? AND user_id = ? AND revoked_at IS NULL')
    .run(nowIso(), caseKey, userId);
  return r.changes > 0;
}

/**
 * 按 token 取分享内容。
 * 只返回"有效且副本还在"的，撤销/删除一律 null —— 调用方据此回 404。
 */
export function findSharePayload(token) {
  const row = getDb()
    .prepare(
      `SELECT s.token, s.case_key, s.views, s.created_at AS shared_at, s.expires_at,
              c.record, u.username, u.display_name
         FROM shares s
         JOIN cases c ON c.case_key = s.case_key
         JOIN users u ON u.id = s.user_id
        WHERE s.token = ? AND s.revoked_at IS NULL`
    )
    .get(token);
  if (!row) return null;
  // 过期按"不存在"处理：调用方只需要知道这个链接现在不能用。
  // 具体是撤销还是过期，对访问者没有区别，也不该泄露"曾经存在"。
  if (row.expires_at && row.expires_at <= nowIso()) return null;
  return {
    token: row.token,
    caseKey: row.case_key,
    views: row.views,
    sharedAt: row.shared_at,
    expiresAt: row.expires_at || null,
    record: JSON.parse(row.record),
    ownerName: row.display_name || row.username,
  };
}

export function incrementShareViews(token) {
  getDb().prepare('UPDATE shares SET views = views + 1 WHERE token = ?').run(token);
}

/* ─────────────────────────────────────────── 对局记录 ───────────────── */

function parseAdversary(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/* ── v4 个人问卷 ── */

export function getProfile(userId) {
  const row = getDb().prepare('SELECT answers, updated_at FROM profiles WHERE user_id = ?').get(userId);
  if (!row) return null;
  try {
    return { answers: JSON.parse(row.answers), updatedAt: row.updated_at };
  } catch {
    return null;
  }
}

export function saveProfile(userId, answers) {
  getDb()
    .prepare(
      `INSERT INTO profiles (user_id, answers, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET answers = excluded.answers, updated_at = excluded.updated_at`
    )
    .run(userId, JSON.stringify(answers), nowIso());
}

export function deleteProfile(userId) {
  return Number(getDb().prepare('DELETE FROM profiles WHERE user_id = ?').run(userId).changes || 0) > 0;
}

export function insertPlay(play) {
  const id = uuid();
  getDb()
    .prepare(
      `INSERT INTO plays (id, case_key, challenge_day, user_id, record_id, title, difficulty, choices, turns, clue, sanity, time_left, ending_kind, ending_title, adversary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      play.caseKey || null,
      play.challengeDay || null,
      play.userId,
      play.recordId || null,
      play.title || null,
      play.difficulty || null,
      JSON.stringify(play.choices || []),
      play.turns,
      play.clue,
      play.sanity,
      play.timeLeft,
      play.endingKind,
      play.endingTitle || null,
      play.adversary ? JSON.stringify(play.adversary) : null,
      nowIso()
    );
  return id;
}

/** 某人的对局记录；给了 caseKey 就只看这一份副本的 */
export function listPlays(userId, { caseKey = null, limit = 30 } = {}) {
  const d = getDb();
  const rows = caseKey
    ? d
        .prepare('SELECT * FROM plays WHERE user_id = ? AND case_key = ? ORDER BY created_at DESC LIMIT ?')
        .all(userId, caseKey, limit)
    : d.prepare('SELECT * FROM plays WHERE user_id = ? ORDER BY created_at DESC LIMIT ?').all(userId, limit);

  return rows.map((row) => ({
    id: row.id,
    caseKey: row.case_key,
    recordId: row.record_id,
    title: row.title,
    difficulty: row.difficulty,
    choices: JSON.parse(row.choices),
    adversary: parseAdversary(row.adversary),
    turns: row.turns,
    clue: row.clue,
    sanity: row.sanity,
    timeLeft: row.time_left,
    endingKind: row.ending_kind,
    endingTitle: row.ending_title,
    createdAt: row.created_at,
  }));
}

/**
 * 战绩汇总。
 *
 * 只统计"这一份副本、这个人"的记录：跨副本混在一起没有意义
 * （不同难度、不同线索上限，分母都不一样）。
 */
export function playStats(userId, caseKey) {  const rows = getDb()
    .prepare('SELECT ending_kind, clue, turns FROM plays WHERE user_id = ? AND case_key = ?')
    .all(userId, caseKey);

  const byKind = { best: 0, normal: 0, bad: 0, lost: 0 };
  let clueSum = 0;
  for (const row of rows) {
    if (byKind[row.ending_kind] !== undefined) byKind[row.ending_kind] += 1;
    clueSum += row.clue;
  }
  const total = rows.length;
  return {
    total,
    byKind,
    // 通关率 = 非失败局 / 总局数（best + normal 是"活着出来"）
    clearRate: total ? Math.round(((byKind.best + byKind.normal) / total) * 100) : 0,
    avgClue: total ? Math.round((clueSum / total) * 10) / 10 : 0,
  };
}

/**
 * 这份副本被玩过多少次、被多少人玩过。
 *
 * 跨用户聚合，用来在副本/分享页显示"热度"——纯社交证明，
 * 不含任何具体是谁玩的信息。
 */
export function casePopularity(caseKey) {
  if (!caseKey) return { plays: 0, players: 0, clearRate: 0, bestRate: 0 };
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS plays,
              COUNT(DISTINCT user_id) AS players,
              SUM(CASE WHEN ending_kind IN ('best','normal') THEN 1 ELSE 0 END) AS clears,
              SUM(CASE WHEN ending_kind = 'best' THEN 1 ELSE 0 END) AS bests
         FROM plays WHERE case_key = ?`
    )
    .get(caseKey);
  const plays = row.plays || 0;
  return {
    plays,
    players: row.players || 0,
    // 全站通关率 / 拿到最好结局的比例 —— 纯聚合，不含任何个人数据
    clearRate: plays ? Math.round(((row.clears || 0) / plays) * 100) : 0,
    bestRate: plays ? Math.round(((row.bests || 0) / plays) * 100) : 0,
  };
}

/**
 * 这个人在本副本里已经见过哪些结局。
 *
 * 用结局标题去重：引擎是确定性的，"见过"就等于解锁。
 * 结局总数由前端按 record.endings.length 算，这里只返回见到的。
 */
export function unlockedEndings(userId, caseKey) {
  if (!caseKey) return [];
  return getDb()
    .prepare('SELECT DISTINCT ending_title FROM plays WHERE user_id = ? AND case_key = ? AND ending_title IS NOT NULL')
    .all(userId, caseKey)
    .map((row) => row.ending_title);
}

/**
 * 挑出"最好的一局"。
 *
 * 排序口径：结局档次 > 线索 > 步数少（同样的线索，走得短说明更利落）。
 * 引擎是确定性的，所以这个排序纯靠结算数据就够，不需要额外打分。
 */
const ENDING_RANK = { best: 3, normal: 2, bad: 1, lost: 0 };

function pickBest(rows) {
  let best = null;
  for (const row of rows) {
    if (!best) {
      best = row;
      continue;
    }
    const a = ENDING_RANK[row.ending_kind] ?? 0;
    const b = ENDING_RANK[best.ending_kind] ?? 0;
    if (a > b || (a === b && row.clue > best.clue) || (a === b && row.clue === best.clue && row.turns < best.turns)) {
      best = row;
    }
  }
  if (!best) return null;
  return {
    endingKind: best.ending_kind,
    endingTitle: best.ending_title,
    clue: best.clue,
    turns: best.turns,
    createdAt: best.created_at,
  };
}

export function bestPlayForCase(userId, caseKey) {
  if (!caseKey) return null;
  return pickBest(getDb().prepare('SELECT * FROM plays WHERE user_id = ? AND case_key = ?').all(userId, caseKey));
}

export function bestPlayForDay(userId, day) {
  if (!day) return null;
  return pickBest(getDb().prepare('SELECT * FROM plays WHERE user_id = ? AND challenge_day = ?').all(userId, day));
}

/* ─────────────────────────────────────────── 每日副本 ───────────────── */

/** 某人某一天的所有挑战记录 */
export function listPlaysByDay(userId, day, limit = 30) {
  return getDb()
    .prepare('SELECT * FROM plays WHERE user_id = ? AND challenge_day = ? ORDER BY created_at DESC LIMIT ?')
    .all(userId, day, limit)
    .map((row) => ({
      id: row.id,
      caseKey: row.case_key,
      challengeDay: row.challenge_day,
      recordId: row.record_id,
      title: row.title,
      difficulty: row.difficulty,
      choices: JSON.parse(row.choices),
      adversary: parseAdversary(row.adversary),
      turns: row.turns,
      clue: row.clue,
      sanity: row.sanity,
      timeLeft: row.time_left,
      endingKind: row.ending_kind,
      endingTitle: row.ending_title,
      createdAt: row.created_at,
    }));
}

/**
 * 全站某一天的战绩。
 *
 * 这是"每日副本"的全部社交感来源：同一份副本、同一天，
 * 大家的通关率和最好结局比例放在一起比。
 */
export function dailyStats(day) {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS plays,
              COUNT(DISTINCT user_id) AS players,
              SUM(CASE WHEN ending_kind IN ('best','normal') THEN 1 ELSE 0 END) AS clears,
              SUM(CASE WHEN ending_kind = 'best' THEN 1 ELSE 0 END) AS bests,
              AVG(clue) AS avg_clue
         FROM plays WHERE challenge_day = ?`
    )
    .get(day);
  const plays = row.plays || 0;
  return {
    day,
    plays,
    players: row.players || 0,
    clearRate: plays ? Math.round(((row.clears || 0) / plays) * 100) : 0,
    bestRate: plays ? Math.round(((row.bests || 0) / plays) * 100) : 0,
    avgClue: plays ? Math.round((row.avg_clue || 0) * 10) / 10 : 0,
  };
}

/* ─────────────────────────────────────────── 战绩册 ─────────────────── */

/**
 * 我玩过的副本清单。
 *
 * 只汇总 "有 case_key" 的对局：每日挑战和本地样例没有实体副本，
 * 它们在另一个口径里统计。按最近游玩倒序。
 */
export function playSummary(userId, limit = 50) {
  const rows = getDb()
    .prepare(
      `SELECT p.case_key AS caseKey,
              COUNT(*) AS plays,
              COUNT(DISTINCT p.ending_title) AS endingsSeen,
              SUM(CASE WHEN p.ending_kind IN ('best','normal') THEN 1 ELSE 0 END) AS clears,
              MAX(p.created_at) AS lastAt,
              c.record AS record,
      c.parent_key AS parentKey
         FROM plays p
         JOIN cases c ON c.case_key = p.case_key
        WHERE p.user_id = ? AND p.case_key IS NOT NULL
        GROUP BY p.case_key
        ORDER BY lastAt DESC
        LIMIT ?`
    )
    .all(userId, limit);

  return rows.map((row) => {
    let record = {};
    try {
      record = JSON.parse(row.record);
    } catch {
      record = {};
    }
    return {
      caseKey: row.caseKey,
      parentKey: row.parentKey || null,
      title: record.title || "未命名副本",
      difficulty: record.difficulty || "微恐",
      place: record.place || "",
      endingsTotal: Array.isArray(record.endings) ? record.endings.length : 0,
      endingsSeen: row.endingsSeen || 0,
      plays: row.plays || 0,
      clearRate: row.plays ? Math.round(((row.clears || 0) / row.plays) * 100) : 0,
      lastAt: row.lastAt,
    };
  });
}

/** 每日挑战的累计（给自己看的"我参与了多少天"） */
export function dailySummary(userId) {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS plays,
              COUNT(DISTINCT challenge_day) AS days,
              MAX(challenge_day) AS lastDay
         FROM plays WHERE user_id = ? AND challenge_day IS NOT NULL`
    )
    .get(userId);
  return { plays: row.plays || 0, days: row.days || 0, lastDay: row.lastDay || null };
}

/**
 * 账号总览：这个人在这站留下了什么。
 *
 * 全是聚合数字，不返回任何一份副本内容——账号页只需要"我有多少"，
 * 不需要把内容再拉一遍。
 */
export function accountOverview(userId) {
  const db = getDb();
  const cases = db.prepare('SELECT COUNT(*) AS n FROM cases WHERE user_id = ?').get(userId)?.n || 0;
  const plays =
    db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN ending_kind IN ('best','normal') THEN 1 ELSE 0 END) AS clears,
                MAX(created_at) AS lastAt
           FROM plays WHERE user_id = ?`
      )
      .get(userId) || {};
  // 收集到的结局：按「副本 + 结局标题」去重
  const endings =
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM (
           SELECT DISTINCT case_key, ending_title FROM plays
            WHERE user_id = ? AND ending_title IS NOT NULL AND ending_title <> ''
         )`
      )
      .get(userId)?.n || 0;
  // 配图：只算真正画出来的
  const images =
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM images i
           JOIN cases c ON c.case_key = i.case_key
          WHERE c.user_id = ? AND i.status = 'ready'`
      )
      .get(userId)?.n || 0;

  return {
    cases,
    series: seriesOverview(userId).length,
    plays: plays.total || 0,
    clears: plays.clears || 0,
    endings,
    images,
    lastPlayAt: plays.lastAt || null,
  };
}

/**
 * 导出某个人的全部数据。
 *
 * 只给"属于他的东西"：账号信息（不含密码哈希、不含会话）、副本、对局、配图元信息。
 * 分享链接只给 token 和它的归属，方便他确认哪些还开着。
 */
export function exportUserData(userId) {
  const db = getDb();
  const user = db
    .prepare('SELECT id, username, email, display_name, avatar_url, created_at FROM users WHERE id = ?')
    .get(userId);
  if (!user) return null;

  const cases = db
    .prepare('SELECT case_key, parent_key, record, created_at, updated_at, series_name FROM cases WHERE user_id = ? ORDER BY created_at ASC')
    .all(userId)
    .map((row) => {
      let record = null;
      try {
        record = JSON.parse(row.record);
      } catch {
        record = null;
      }
      return {
        caseKey: row.case_key,
        parentKey: row.parent_key,
        seriesName: row.series_name,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        record,
      };
    });

  const plays = db
    .prepare('SELECT * FROM plays WHERE user_id = ? ORDER BY created_at ASC')
    .all(userId)
    .map((row) => ({
      // 导出格式用 camelCase：这是给人和别的程序读的，不该把库里的列名直接漏出去
      caseKey: row.case_key,
      recordId: row.record_id,
      title: row.title,
      difficulty: row.difficulty,
      choices: safeJson(row.choices),
      turns: row.turns,
      clue: row.clue,
      sanity: row.sanity,
      timeLeft: row.time_left,
      endingKind: row.ending_kind,
      endingTitle: row.ending_title,
      challengeDay: row.challenge_day,
      createdAt: row.created_at,
    }));

  const images = db
    .prepare(
      `SELECT i.case_key, i.target, i.kind, i.label, i.status, i.file, i.mime, i.created_at
         FROM images i JOIN cases c ON c.case_key = i.case_key
        WHERE c.user_id = ? ORDER BY i.created_at ASC`
    )
    .all(userId);

  const shares = db
    .prepare(
      `SELECT s.token, s.case_key, s.created_at
         FROM shares s JOIN cases c ON c.case_key = s.case_key
        WHERE c.user_id = ? ORDER BY s.created_at ASC`
    )
    .all(userId)
    .map((row) => ({ token: row.token, caseKey: row.case_key, createdAt: row.created_at }));

  return {
    exportedAt: nowIso(),
    format: 'dread-archive/v1',
    user: {
      username: user.username,
      email: user.email,
      displayName: user.display_name,
      avatarUrl: user.avatar_url,
      createdAt: user.created_at,
    },
    counts: { cases: cases.length, plays: plays.length, images: images.length, shares: shares.length },
    cases,
    plays,
    images,
    shares,
  };
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * 注销账号。
 *
 * 子表都是 ON DELETE CASCADE（且 PRAGMA foreign_keys 已开），删 users 一行就够。
 * 配图文件不在库里，要单独清理；先收集路径再删行，否则查不到该删哪些。
 */
export function deleteUserAccount(userId) {
  const db = getDb();
  const files = db
    .prepare(
      `SELECT i.file FROM images i JOIN cases c ON c.case_key = i.case_key
        WHERE c.user_id = ? AND i.file IS NOT NULL`
    )
    .all(userId)
    .map((row) => row.file);
  const info = db.prepare('SELECT username FROM users WHERE id = ?').get(userId);
  if (!info) return null;
  db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  return { username: info.username, files };
}

/* ─────────────────────────────────────────── 游客清理 ───────────────── */

/**
 * 清理久未活动的游客账号。
 *
 * 未登录用户也能生成副本和配图（否则核心体验被登录卡住），
 * 代价是会积累游客行与图片文件。这里按创建时间清掉旧的，
 * 级联删除它们的副本与图像记录（图片文件由调用方一并删）。
 */
export function purgeGuestAccounts(beforeIso) {
  const d = getDb();
  const rows = d
    // 游客账号一定没有密码也没绑 linux.do；多加这两个条件，即使历史上有人注册了
    // guest_ 开头的真实账号，也不会被当成游客连数据一起删掉
    .prepare(
      `SELECT id, username FROM users
        WHERE username LIKE 'guest\\_%' ESCAPE '\\'
          AND password_hash IS NULL AND linuxdo_sub IS NULL
          AND created_at < ?`
    )
    .all(beforeIso);
  const files = [];
  for (const row of rows) {
    // 先收图，再删人：删完 users 就级联不到 images 了
    const owned = d
      .prepare(
        `SELECT i.file FROM images i JOIN cases c ON c.case_key = i.case_key
          WHERE c.user_id = ? AND i.file IS NOT NULL AND i.file <> ''`
      )
      .all(row.id);
    for (const item of owned) files.push(item.file);
    d.prepare('DELETE FROM users WHERE id = ?').run(row.id);
    // 用量表没有外键，得手动清，否则会留下永远对不上账号的行
    d.prepare('DELETE FROM usage_daily WHERE actor = ?').run(row.id);
  }
  return { rows, files };
}

/**
 * 游客转正：把当前浏览器游客账号下的副本、分享与对局记录过户到正式账号。
 *
 * images 表只挂 case_key，图片文件按 data/images/<caseKey>/ 存放，
 * 所以更新 cases / shares / plays 的 user_id 即可无损带走全部配图与分享。
 */
export function adoptGuestData(guestUserId, targetUserId) {
  if (!guestUserId || !targetUserId || guestUserId === targetUserId) {
    return { cases: 0, shares: 0, plays: 0 };
  }
  const d = getDb();
  const guest = d.prepare('SELECT id, username FROM users WHERE id = ?').get(guestUserId);
  if (!guest || !String(guest.username || '').startsWith('guest_')) {
    return { cases: 0, shares: 0, plays: 0 };
  }
  const target = d.prepare('SELECT id FROM users WHERE id = ?').get(targetUserId);
  if (!target) return { cases: 0, shares: 0, plays: 0 };

  d.exec('BEGIN');
  try {
    const cases = d.prepare('UPDATE cases SET user_id = ? WHERE user_id = ?').run(targetUserId, guestUserId).changes;
    const shares = d.prepare('UPDATE shares SET user_id = ? WHERE user_id = ?').run(targetUserId, guestUserId).changes;
    const plays = d.prepare('UPDATE plays SET user_id = ? WHERE user_id = ?').run(targetUserId, guestUserId).changes;
    d.prepare('UPDATE OR IGNORE world_states SET user_id = ? WHERE user_id = ?').run(targetUserId, guestUserId);
    d.prepare('DELETE FROM users WHERE id = ?').run(guestUserId);
    d.exec('COMMIT');
    return { cases, shares, plays };
  } catch (err) {
    try {
      d.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
}

/* ─────────────────────────────────────── V3.0 跨周目世界记忆 ───────── */

export function getWorldState(userId, scopeKey) {
  if (!userId || !scopeKey) return null;
  const row = getDb()
    .prepare('SELECT state_json, updated_at FROM world_states WHERE user_id = ? AND scope_key = ?')
    .get(userId, String(scopeKey).slice(0, 80));
  if (!row) return null;
  try {
    return { ...JSON.parse(row.state_json), updatedAt: row.updated_at };
  } catch {
    return null;
  }
}

export const WORLD_STATE_MAX_CHARS = 16_000;

export function saveWorldState(userId, scopeKey, state) {
  if (!userId || !scopeKey || !state || typeof state !== 'object') return false;
  const now = new Date().toISOString();
  // 之前直接 slice 截断：超长时存进去的是半截 JSON，读出来变成 null，状态静默丢失。
  // 现在超长就拒绝，由调用方告诉客户端。
  const payload = JSON.stringify(state);
  if (payload.length > WORLD_STATE_MAX_CHARS) return false;
  getDb()
    .prepare(
      `INSERT INTO world_states (user_id, scope_key, state_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, scope_key) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`
    )
    .run(userId, String(scopeKey).slice(0, 80), payload, now);
  return true;
}

export function resetWorldState(userId, scopeKey) {
  if (!userId || !scopeKey) return 0;
  return getDb()
    .prepare('DELETE FROM world_states WHERE user_id = ? AND scope_key = ?')
    .run(userId, String(scopeKey).slice(0, 80)).changes;
}













