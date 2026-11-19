/**
 * KV → 关系数据库 元数据迁移脚本
 *
 * 用途：把旧单体模式（NEXT_PUBLIC_STORAGE_TYPE=redis|kvrocks）中混存的
 * 元数据（用户、播放记录、收藏、提醒、搜索历史、跳过配置、管理员配置、
 * 登录统计、Emby 配置、崩溃日志）搬到 SqliteStorage 表结构。
 *
 * 缓存类 key（cache:*、calendar:*、video:meta:*、invites:*）不搬运——
 * 缓存会自然重建。
 *
 * 用法（在项目根目录）：
 *   node scripts/migrate-kv-to-sqlite.mjs [--src redis://127.0.0.1:6666] [--dst data/lunatv.db] [--dry-run]
 *
 * 说明：
 * - V1 密码（u:{user}:pwd，scrypt `salt:hash` 或明文）原样写入 users.password_hash；
 * - V2 用户（u:{user}:info Hash，password 已是 SHA-256 hex）原样写入 users_v2，不重新哈希；
 * - skip Hash field `source+id` 拆成 source/id 两列（source 内不含 '+'，用首个 '+' 分割）；
 * - 搜索历史（redis list，lpush 序）按逆序写入 search_history，created_at 递减；
 * - kvrocks 的 dbsize 可能报 0，本脚本全部使用 SCAN。
 */

import { createClient } from 'redis';
import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';

const args = process.argv.slice(2);
function argVal(name, def) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
}
const DRY_RUN = args.includes('--dry-run');
const SRC_URL = argVal('--src', process.env.KVROCKS_URL || process.env.REDIS_URL || 'redis://127.0.0.1:6666');
const DST_PATH = argVal('--dst', process.env.METADATA_DB_PATH || path.join(process.cwd(), 'data', 'lunatv.db'));

let stats = {};
function bump(k, n = 1) {
  stats[k] = (stats[k] || 0) + n;
}

async function scanKeys(client, pattern) {
  const keys = new Set();
  let cursor = 0;
  do {
    const r = await client.scan(cursor, { MATCH: pattern, COUNT: 200 });
    cursor = r.cursor;
    for (const k of r.keys) keys.add(k);
  } while (cursor !== 0);
  return Array.from(keys);
}

function ensureString(v) {
  if (v === null || v === undefined) return null;
  if (Buffer.isBuffer(v)) return v.toString('utf8');
  return typeof v === 'string' ? v : String(v);
}

// ———— 与 SqliteStorage.initTables 保持一致的建表 SQL ————
const TABLES_SQL = `
CREATE TABLE IF NOT EXISTS users (
  username TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS users_v2 (
  username TEXT PRIMARY KEY,
  password TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  banned INTEGER NOT NULL DEFAULT 0,
  tags TEXT,
  enabled_apis TEXT,
  oidc_sub TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_v2_oidc_sub ON users_v2(oidc_sub);
CREATE TABLE IF NOT EXISTS play_records (
  username TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (username, key)
);
CREATE TABLE IF NOT EXISTS favorites (
  username TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (username, key)
);
CREATE TABLE IF NOT EXISTS reminders (
  username TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (username, key)
);
CREATE TABLE IF NOT EXISTS search_history (
  username TEXT NOT NULL,
  keyword TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (username, keyword)
);
CREATE TABLE IF NOT EXISTS skip_configs (
  username TEXT NOT NULL,
  source TEXT NOT NULL,
  id TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (username, source, id)
);
CREATE TABLE IF NOT EXISTS episode_skip_configs (
  username TEXT NOT NULL,
  source TEXT NOT NULL,
  id TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (username, source, id)
);
CREATE TABLE IF NOT EXISTS admin_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cache (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at INTEGER
);
CREATE TABLE IF NOT EXISTS login_stats (
  username TEXT PRIMARY KEY,
  login_count INTEGER NOT NULL DEFAULT 0,
  first_login_time INTEGER,
  last_login_time INTEGER,
  last_login_date INTEGER,
  last_login_ip TEXT,
  last_login_location TEXT,
  last_login_device TEXT,
  last_login_browser TEXT,
  last_login_os TEXT
);
CREATE TABLE IF NOT EXISTS emby_configs (
  username TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS crash_logs (
  timestamp TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`;

async function main() {
  console.log(`源 KV: ${SRC_URL}`);
  console.log(`目标 SQLite: ${DST_PATH}${DRY_RUN ? '  [dry-run]' : ''}`);

  const kv = createClient({ url: SRC_URL });
  kv.on('error', (e) => console.error('[redis] connection error:', e.message));
  await kv.connect();

  // 预扫：识别用户集合
  const pwdKeys = await scanKeys(kv, 'u:*:pwd');
  const infoKeys = await scanKeys(kv, 'u:*:info');
  const prKeys = await scanKeys(kv, 'u:*:pr');
  const favKeys = await scanKeys(kv, 'u:*:fav');
  const remKeys = await scanKeys(kv, 'u:*:reminders');
  const shKeys = await scanKeys(kv, 'u:*:sh');
  const skipKeys = await scanKeys(kv, 'u:*:skip');
  const epSkipKeys = await scanKeys(kv, 'u:*:episodeskip');
  const embyKeys = await scanKeys(kv, 'u:*:emby-config');
  const loginStatsKeys = await scanKeys(kv, 'user_login_stats:*');
  const crashKeys = await scanKeys(kv, 'crash-log:*');

  const users = new Set();
  for (const ks of [pwdKeys, infoKeys, prKeys, favKeys, remKeys, shKeys, skipKeys, epSkipKeys, embyKeys]) {
    for (const k of ks) {
      const m = k.match(/^u:(.+?):/);
      if (m) users.add(m[1]);
    }
  }
  for (const k of loginStatsKeys) users.add(k.replace(/^user_login_stats:/, ''));

  console.log(`发现用户 ${users.size} 个（pwd:${pwdKeys.length} info:${infoKeys.length} pr:${prKeys.length}）`);

  let dst = null;
  if (!DRY_RUN) {
    fs.mkdirSync(path.dirname(DST_PATH), { recursive: true });
    dst = new DatabaseSync(DST_PATH);
    dst.exec('PRAGMA journal_mode = WAL');
    dst.exec(TABLES_SQL);
  }

  const now = Date.now();

  // ———— V1 用户（u:{user}:pwd）————
  for (const key of pwdKeys) {
    const username = key.match(/^u:(.+?):pwd$/)[1];
    const pwd = ensureString(await kv.get(key));
    if (pwd === null) continue;
    if (dst) {
      dst.prepare(
        'INSERT OR REPLACE INTO users (username, password_hash, created_at) VALUES (?, ?, ?)'
      ).run(username, pwd, now);
    }
    bump('users(v1)');
  }

  // ———— V2 用户（u:{user}:info Hash + users:list zset）————
  const listKey = 'users:list';
  let createdAtFallback = now;
  for (const key of infoKeys) {
    const username = key.match(/^u:(.+?):info$/)[1];
    const h = await kv.hGetAll(key);
    if (!h || Object.keys(h).length === 0) continue;
    const password = ensureString(h.password) || '';
    let createdAt = Number(ensureString(h.created_at));
    if (!Number.isFinite(createdAt) || !createdAt) {
      const score = await kv.zScore(listKey, username);
      createdAt = Number.isFinite(score) && score ? score : createdAtFallback--;
    }
    const banned = ensureString(h.banned) === 'true' || ensureString(h.banned) === '1' ? 1 : 0;
    if (dst) {
      dst.prepare(
        `INSERT OR REPLACE INTO users_v2
         (username, password, role, banned, tags, enabled_apis, oidc_sub, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        username,
        password,
        ensureString(h.role) || 'user',
        banned,
        h.tags !== undefined && h.tags !== null ? ensureString(h.tags) : null,
        h.enabledApis !== undefined && h.enabledApis !== null ? ensureString(h.enabledApis) : null,
        h.oidcSub !== undefined && h.oidcSub !== null ? ensureString(h.oidcSub) : null,
        createdAt
      );
    }
    bump('users_v2');
  }

  // ———— Hash 类型元数据（play_records / favorites / reminders）————
  for (const [pattern, table] of [[prKeys, 'play_records'], [favKeys, 'favorites'], [remKeys, 'reminders']]) {
    for (const key of pattern) {
      const username = key.match(/^u:(.+?):/)[1];
      const h = await kv.hGetAll(key);
      for (const [field, raw] of Object.entries(h)) {
        if (dst) {
          dst.prepare(
            `INSERT OR REPLACE INTO ${table} (username, key, value) VALUES (?, ?, ?)`
          ).run(username, field, ensureString(raw));
        }
        bump(table);
      }
    }
  }

  // ———— 搜索历史（list，lpush 序 → created_at 递减）————
  for (const key of shKeys) {
    const username = key.match(/^u:(.+?):sh$/)[1];
    const list = await kv.lRange(key, 0, -1); // 最新在前
    let ts = now;
    for (const keyword of list) {
      const kw = ensureString(keyword);
      if (!kw) continue;
      if (dst) {
        dst.prepare(
          'INSERT OR REPLACE INTO search_history (username, keyword, created_at) VALUES (?, ?, ?)'
        ).run(username, kw, ts);
      }
      ts -= 1000;
      bump('search_history');
    }
  }

  // ———— 跳过配置（Hash field = source+id）————
  const splitSkip = (field) => {
    const i = field.indexOf('+');
    return i >= 0 ? [field.slice(0, i), field.slice(i + 1)] : [field, ''];
  };
  for (const [keys, table] of [[skipKeys, 'skip_configs'], [epSkipKeys, 'episode_skip_configs']]) {
    for (const key of keys) {
      const username = key.match(/^u:(.+?):/)[1];
      const h = await kv.hGetAll(key);
      for (const [field, raw] of Object.entries(h)) {
        const [source, id] = splitSkip(field);
        if (dst) {
          dst.prepare(
            `INSERT OR REPLACE INTO ${table} (username, source, id, value) VALUES (?, ?, ?, ?)`
          ).run(username, source, id, ensureString(raw));
        }
        bump(table);
      }
    }
  }

  // ———— 管理员配置 ————
  const adminCfg = ensureString(await kv.get('admin:config'));
  if (adminCfg) {
    if (dst) {
      dst.prepare('INSERT OR REPLACE INTO admin_config (id, value) VALUES (1, ?)').run(adminCfg);
    }
    bump('admin_config');
  }

  // ———— 登录统计 ————
  for (const key of loginStatsKeys) {
    const username = key.replace(/^user_login_stats:/, '');
    const raw = ensureString(await kv.get(key));
    if (!raw) continue;
    let s;
    try {
      s = JSON.parse(raw);
    } catch {
      continue;
    }
    if (dst) {
      dst.prepare(
        `INSERT OR REPLACE INTO login_stats
         (username, login_count, first_login_time, last_login_time, last_login_date,
          last_login_ip, last_login_location, last_login_device, last_login_browser, last_login_os)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        username,
        s.loginCount || 0,
        s.firstLoginTime || null,
        s.lastLoginTime || null,
        s.lastLoginDate || s.lastLoginTime || null,
        s.lastLoginIp ?? null,
        s.lastLoginLocation ?? null,
        s.lastLoginDevice ?? null,
        s.lastLoginBrowser ?? null,
        s.lastLoginOs ?? null
      );
    }
    bump('login_stats');
  }

  // ———— Emby 配置 ————
  for (const key of embyKeys) {
    const username = key.match(/^u:(.+?):emby-config$/)[1];
    const raw = ensureString(await kv.get(key));
    if (!raw) continue;
    if (dst) {
      dst.prepare('INSERT OR REPLACE INTO emby_configs (username, value) VALUES (?, ?)').run(username, raw);
    }
    bump('emby_configs');
  }

  // ———— 崩溃日志（crash-log:{timestamp}）————
  for (const key of crashKeys) {
    const ts = key.replace(/^crash-log:/, '');
    const raw = ensureString(await kv.get(key));
    if (!raw) continue;
    if (dst) {
      dst.prepare('INSERT OR REPLACE INTO crash_logs (timestamp, value, created_at) VALUES (?, ?, ?)').run(
        ts,
        raw,
        Number(ts) || now
      );
    }
    bump('crash_logs');
  }

  // ———— OIDC 映射补齐（oidc:sub:* → users_v2.oidc_sub，若 info 中没有）————
  const oidcKeys = await scanKeys(kv, 'oidc:sub:*');
  for (const key of oidcKeys) {
    const sub = key.replace(/^oidc:sub:/, '');
    const username = ensureString(await kv.get(key));
    if (!username || !dst) continue;
    const row = dst.prepare('SELECT oidc_sub FROM users_v2 WHERE username = ?').get(username);
    if (row && !row.oidc_sub) {
      dst.prepare('UPDATE users_v2 SET oidc_sub = ? WHERE username = ?').run(sub, username);
      bump('oidc_sub_backfill');
    }
  }

  console.log('\n迁移统计:');
  for (const [k, v] of Object.entries(stats)) console.log(`  ${k}: ${v}`);
  if (DRY_RUN) console.log('\n(dry-run：未写入 SQLite)');

  await kv.quit();
  if (dst) dst.close();
  console.log('完成。');
}

main().catch((e) => {
  console.error('迁移失败:', e);
  process.exit(1);
});
