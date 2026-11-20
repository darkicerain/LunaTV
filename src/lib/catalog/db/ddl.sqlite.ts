/**
 * Catalog 元数据库 DDL（SQLite 方言）
 * 与 CATALOG_DESIGN.md §3.4 保持一致；跨方言迁移见该节的类型别名对照表。
 */

export const CATALOG_DDL_SQLITE: string[] = [
  // 1) 聚合档案（去重后的“一部作品”）
  `CREATE TABLE IF NOT EXISTS catalog_profiles (
  cluster_id        TEXT PRIMARY KEY,
  canonical_title   TEXT NOT NULL,
  norm_title        TEXT NOT NULL,
  season_token      TEXT NOT NULL DEFAULT '',
  year              INTEGER NOT NULL DEFAULT 0,
  kind              TEXT NOT NULL DEFAULT '',
  type_name         TEXT,
  poster            TEXT,
  episode_count_max INTEGER NOT NULL DEFAULT 0,
  primary_ext_type  TEXT,
  primary_ext_id    TEXT,
  region            TEXT,
  language          TEXT,
  summary           TEXT,
  remarks           TEXT,
  douban_score      REAL,
  douban_votes      INTEGER,
  tmdb_score        REAL,
  tmdb_votes        INTEGER,
  meta_source       TEXT NOT NULL DEFAULT 'cms',
  meta_rank         INTEGER NOT NULL DEFAULT 1,
  member_count      INTEGER NOT NULL DEFAULT 0,
  hit_count         INTEGER NOT NULL DEFAULT 0,
  norm_version      INTEGER NOT NULL DEFAULT 1,
  state             TEXT NOT NULL DEFAULT 'active',
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  last_confirmed_at INTEGER NOT NULL DEFAULT 0
)`,
  `CREATE INDEX IF NOT EXISTS idx_cp_normtitle ON catalog_profiles(norm_title, season_token)`,
  `CREATE INDEX IF NOT EXISTS idx_cp_extid ON catalog_profiles(primary_ext_type, primary_ext_id)`,
  `CREATE INDEX IF NOT EXISTS idx_cp_title ON catalog_profiles(canonical_title)`,
  `CREATE INDEX IF NOT EXISTS idx_cp_state ON catalog_profiles(state, updated_at)`,

  // 2) 跨源成员映射（判重的唯一约束）
  `CREATE TABLE IF NOT EXISTS catalog_members (
  source_key        TEXT NOT NULL,
  vod_id            TEXT NOT NULL,
  cluster_id        TEXT NOT NULL REFERENCES catalog_profiles(cluster_id) ON DELETE CASCADE,
  raw_title         TEXT NOT NULL,
  raw_year          INTEGER NOT NULL DEFAULT 0,
  remarks           TEXT,
  region            TEXT,
  language          TEXT,
  summary           TEXT,
  episode_group_cnt INTEGER NOT NULL DEFAULT 0,
  has_ext_id        INTEGER NOT NULL DEFAULT 0,
  first_seen_at     INTEGER NOT NULL,
  last_seen_at      INTEGER NOT NULL,
  hit_count         INTEGER NOT NULL DEFAULT 0,
  miss_streak       INTEGER NOT NULL DEFAULT 0,
  state             TEXT NOT NULL DEFAULT 'active',
  PRIMARY KEY (source_key, vod_id)
)`,
  `CREATE INDEX IF NOT EXISTS idx_cm_cluster ON catalog_members(cluster_id, state)`,
  `CREATE INDEX IF NOT EXISTS idx_cm_state ON catalog_members(state, last_seen_at)`,

  // 3) 外部 ID（L0/L1 判定依据）。source_key 仅记录"该 ID 从哪个源首次发现"（溯源用，
  //    可空、不参与约束/判重；判重约束是 (id_type,id_value) → cluster_id）。见 CATALOG_DECISIONS §12 M8。
  `CREATE TABLE IF NOT EXISTS catalog_external_ids (
  id_type    TEXT NOT NULL,
  id_value   TEXT NOT NULL,
  cluster_id TEXT NOT NULL REFERENCES catalog_profiles(cluster_id) ON DELETE CASCADE,
  source_key TEXT,
  rating     REAL,
  vote_count INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (id_type, id_value)
)`,
  `CREATE INDEX IF NOT EXISTS idx_cei_cluster ON catalog_external_ids(cluster_id)`,

  // 4) 别名（扩大召回，不直接参与仅标题相等的合并）
  `CREATE TABLE IF NOT EXISTS catalog_aliases (
  alias_norm  TEXT NOT NULL,
  cluster_id  TEXT NOT NULL REFERENCES catalog_profiles(cluster_id) ON DELETE CASCADE,
  alias_type  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (alias_norm, cluster_id)
)`,
  `CREATE INDEX IF NOT EXISTS idx_ca_cluster ON catalog_aliases(cluster_id)`,

  // 5) 标题索引（norm/alias/prefix3）
  `CREATE TABLE IF NOT EXISTS catalog_title_index (
  key_type   TEXT NOT NULL,
  key_value  TEXT NOT NULL,
  cluster_id TEXT NOT NULL REFERENCES catalog_profiles(cluster_id) ON DELETE CASCADE,
  PRIMARY KEY (key_type, key_value, cluster_id)
)`,
  `CREATE INDEX IF NOT EXISTS idx_cti_key ON catalog_title_index(key_type, key_value)`,

  // 6) 同步游标与水位
  `CREATE TABLE IF NOT EXISTS catalog_source_state (
  source_key        TEXT PRIMARY KEY,
  tier              TEXT NOT NULL,
  cursor_page       INTEGER NOT NULL DEFAULT 0,
  cursor_type       TEXT,
  supports_h_param  INTEGER,
  watermark_ms      INTEGER NOT NULL DEFAULT 0,
  profile_count     INTEGER NOT NULL DEFAULT 0,
  member_count      INTEGER NOT NULL DEFAULT 0,
  stale_count       INTEGER NOT NULL DEFAULT 0,
  last_run_at       INTEGER NOT NULL DEFAULT 0,
  last_status       TEXT,
  last_error        TEXT
)`,

  // 7) 人工审核队列
  `CREATE TABLE IF NOT EXISTS catalog_review_queue (
  review_id    TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,
  left_cluster TEXT NOT NULL,
  right_cluster TEXT,
  score        REAL NOT NULL,
  evidence     TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending',
  decided_by   TEXT,
  decided_at   INTEGER,
  created_at   INTEGER NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS idx_crq_status ON catalog_review_queue(status, created_at)`,

  // 8) 合并/拆分审计
  `CREATE TABLE IF NOT EXISTS catalog_merge_log (
  log_id     TEXT PRIMARY KEY,
  action     TEXT NOT NULL,
  from_id    TEXT NOT NULL,
  to_id      TEXT NOT NULL,
  score      REAL,
  snapshot   TEXT NOT NULL,
  actor      TEXT NOT NULL,
  created_at INTEGER NOT NULL
)`,

  // 9) 目录元信息
  `CREATE TABLE IF NOT EXISTS catalog_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
)`,

  // 10) 用户记录本地 ID 化（决策 5 的目标形态）
  `CREATE TABLE IF NOT EXISTS user_media_records (
  username        TEXT NOT NULL,
  cluster_id      TEXT NOT NULL,
  kind            TEXT NOT NULL,
  active_source_key TEXT,
  active_vod_id   TEXT,
  episode_index   INTEGER NOT NULL DEFAULT 0,
  play_time       INTEGER NOT NULL DEFAULT 0,
  total_time      INTEGER NOT NULL DEFAULT 0,
  title           TEXT NOT NULL,
  cover           TEXT,
  year            TEXT,
  total_episodes  INTEGER NOT NULL DEFAULT 0,
  remarks         TEXT,
  douban_id       TEXT,
  type            TEXT,
  origin          TEXT,
  search_title    TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  PRIMARY KEY (username, cluster_id, kind)
)`,
  `CREATE INDEX IF NOT EXISTS idx_umr_user_kind ON user_media_records(username, kind, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_umr_cluster ON user_media_records(cluster_id)`,

  // 11) 旧 key → 本地 ID 的迁移映射
  `CREATE TABLE IF NOT EXISTS catalog_record_map (
  old_key    TEXT PRIMARY KEY,
  cluster_id TEXT NOT NULL,
  resolved   INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
)`,

  // 12) 人物（演员/导演），按 norm_name 全局去重（决策 §15）
  `CREATE TABLE IF NOT EXISTS catalog_people (
  person_id  TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  norm_name  TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (norm_name)
)`,
  `CREATE INDEX IF NOT EXISTS idx_cp_people_name ON catalog_people(norm_name)`,

  // 13) 档案 ↔ 人物（role: actor|director，source: douban|tmdb|cms 优先级最高的写入方）
  `CREATE TABLE IF NOT EXISTS catalog_cluster_people (
  cluster_id TEXT NOT NULL REFERENCES catalog_profiles(cluster_id) ON DELETE CASCADE,
  person_id  TEXT NOT NULL REFERENCES catalog_people(person_id) ON DELETE CASCADE,
  role       TEXT NOT NULL,
  source     TEXT NOT NULL DEFAULT 'cms',
  PRIMARY KEY (cluster_id, person_id, role)
)`,
  `CREATE INDEX IF NOT EXISTS idx_ccp_person ON catalog_cluster_people(person_id, role)`,

  // 14) 标签（类型/题材），按 norm_tag 全局去重
  `CREATE TABLE IF NOT EXISTS catalog_tags (
  tag_id     TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  norm_tag   TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (norm_tag)
)`,
  `CREATE INDEX IF NOT EXISTS idx_ct_tag ON catalog_tags(norm_tag)`,

  // 15) 档案 ↔ 标签
  `CREATE TABLE IF NOT EXISTS catalog_cluster_tags (
  cluster_id TEXT NOT NULL REFERENCES catalog_profiles(cluster_id) ON DELETE CASCADE,
  tag_id     TEXT NOT NULL REFERENCES catalog_tags(tag_id) ON DELETE CASCADE,
  source     TEXT NOT NULL DEFAULT 'cms',
  PRIMARY KEY (cluster_id, tag_id)
)`,
  `CREATE INDEX IF NOT EXISTS idx_cct_tag ON catalog_cluster_tags(tag_id)`
];
