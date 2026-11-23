/* eslint-disable no-console */
/**
 * Catalog 元数据的 SQLite 实现。
 * 延用 src/lib/sqlite.db.ts 的既有模式：延迟 require('node:sqlite')、
 * 构建阶段使用 :memory:、WAL、进程退出时关闭连接。
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { CATALOG_DDL_SQLITE } from './ddl.sqlite';
import type { CandidateQuery, IMCatalogStoreApi } from './index';
import {
  AUTO_MERGE_SCORE,
  DEDUP_RULES_VERSION,
  DEDUP_WEIGHTS,
  REVIEW_SCORE_FLOOR,
} from '../dedup-rules';
import { parseEpisodeCountFromRemarks, pickEpisodeCount } from '../episode-count';
import { kindFromTypeName } from '../kinds';
import {
  FACET_NORM_VERSION,
  mediaMetaOverlap,
  normalizeMediaMeta,
} from '../media-normalize';
import { normalizeTitle, normVersion } from '../normalize';
import { normPersonName, normTagName } from '../people';
import type {
  CatalogExternalId,
  CatalogMember,
  CatalogProfile,
  CatalogReviewItem,
  CatalogSearchHit,
  CatalogSourceState,
  CatalogStats,
  IngestCandidate,
  IngestResult,
  NormalizedTitle,
  ProfileFilterQuery,
  ResolveDecision,
  UserMediaRecord,
} from '../types';
import { metaRank } from '../types';

interface DatabaseSyncLike {
  prepare(sql: string): {
    run(...params: any[]): any;
    get(...params: any[]): any;
    all(...params: any[]): any[];
  };
  exec(sql: string): void;
}

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** 36 进制小写字母+数字的短 ID（避免 nanoid 的 ESM-only 问题） */
function nanoid(len = 12): string {
  const bytes = randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++)
    out += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
  return out;
}

function newId(prefix: string): string {
  return `${prefix}_${nanoid()}`;
}

// L2-L5 判定的置信阈值与打分权重见 dedup-rules.ts（后台规则展示同源）

/** searchProfiles 内部行形状 */
interface ProfileSearchRow {
  cluster_id: string;
  canonical_title: string;
  norm_title: string;
  season_token: string;
  year: number;
  kind: string;
  type_name: string | null;
  poster: string | null;
  primary_ext_type: string | null;
  primary_ext_id: string | null;
  region: string | null;
  language: string | null;
  summary: string | null;
  remarks: string | null;
  /** 评分不落在 profiles（大表冗余，§18）：检索时从 catalog_external_ids 子查询取回 */
  douban_score: number | null;
  douban_votes: number | null;
  tmdb_score: number | null;
  tmdb_votes: number | null;
  meta_source: string | null;
  meta_rank: number;
  member_count: number;
  hit_count: number;
  state: string;
  updated_at?: number;
  /** 展示用集数与人物行（§33）：人物由 SELECT 里的子查询附带，可能为空 */
  episode_count?: number;
  people?: string | null;
}

/** 外部 ID 匹配失败后，多久之内不再重复尝试（§23：避免长跑反复空转） */
const MATCH_RETRY_COOLDOWN_MS = 30 * 24 * 3600 * 1000; // 30 天

/** 关键词检索的候选档案上限（§30）：控制后续 IN (...) 参数个数与回表成本 */
const KEYWORD_CLUSTER_BUDGET = 400;

/** 候选解析缓存有效期（§30）：只用于合并同一关键词的并发/连续请求，不宜过长 */
const KEYWORD_CACHE_TTL_MS = 15_000;

/**
 * 前缀命中达到该数量后跳过中缀兜底（§30）。
 * 前台检索面板每页 24 条，前缀能填满一页时无需再付出 ~2s 的中缀扫描。
 */
const KEYWORD_PREFIX_ENOUGH = 24;

/** 检索/facet 覆盖索引迁移的版本号，改动索引清单时递增 */
const SEARCH_INDEX_VERSION = 2;

/** 生成 `AND kind IN (?,?)` 片段；kinds 为空时返回空片段（见 CATALOG_DECISIONS §23） */
function kindFilterSql(kinds?: string[]): { sql: string; params: unknown[] } {
  const list = Array.isArray(kinds)
    ? kinds.filter((k) => typeof k === 'string' && k)
    : [];
  if (!list.length) return { sql: '', params: [] };
  return {
    sql: ` AND kind IN (${list.map(() => '?').join(',')})`,
    params: list,
  };
}

/**
 * 两处检索 SELECT 共用的档案列清单（t 为表名或别名前缀）。
 * 评分/投票数只在 catalog_external_ids 存储，这里以标量子查询附带（CATALOG_DECISIONS §18）。
 */ const profileHitColumns = (t: string) => `
  ${t}.cluster_id, ${t}.canonical_title, ${t}.norm_title, ${t}.season_token, ${t}.year, ${t}.kind,
  ${t}.type_name, ${t}.poster, ${t}.episode_count, ${t}.primary_ext_type, ${t}.primary_ext_id,
  ${t}.region, ${t}.language, ${t}.summary, ${t}.remarks,
  -- 卡片人物行（§33）：导演优先，其次主演，最多 4 个名字；同名多角色只保留优先级最高的一次
  (SELECT GROUP_CONCAT(nm, ', ') FROM (
      SELECT pe.name AS nm, MIN(CASE cp.role WHEN 'director' THEN 0 ELSE 1 END) AS pr
      FROM catalog_cluster_people cp
      JOIN catalog_people pe ON pe.person_id = cp.person_id
      WHERE cp.cluster_id = ${t}.cluster_id
      GROUP BY pe.name
      ORDER BY pr, pe.name
      LIMIT 4
  )) AS people,
  (SELECT e.rating FROM catalog_external_ids e
    WHERE e.cluster_id = ${t}.cluster_id AND e.id_type = 'douban' AND e.rating IS NOT NULL
    LIMIT 1) AS douban_score,
  (SELECT e.vote_count FROM catalog_external_ids e
    WHERE e.cluster_id = ${t}.cluster_id AND e.id_type = 'douban' AND e.vote_count IS NOT NULL
    LIMIT 1) AS douban_votes,
  (SELECT e.rating FROM catalog_external_ids e
    WHERE e.cluster_id = ${t}.cluster_id AND e.id_type = 'tmdb' AND e.rating IS NOT NULL
    LIMIT 1) AS tmdb_score,
  (SELECT e.vote_count FROM catalog_external_ids e
    WHERE e.cluster_id = ${t}.cluster_id AND e.id_type = 'tmdb' AND e.vote_count IS NOT NULL
    LIMIT 1) AS tmdb_votes,
  ${t}.meta_source, ${t}.meta_rank, ${t}.member_count, ${t}.hit_count, ${t}.state, ${t}.updated_at`;

/** 把档案行 + 成员行组装为 CatalogSearchHit */
function toSearchHit(
  p: ProfileSearchRow,
  members: CatalogSearchHit['members'],
): CatalogSearchHit {
  return {
    clusterId: p.cluster_id,
    title: p.canonical_title,
    seasonToken: p.season_token,
    year: p.year,
    kind: p.kind,
    typeName: p.type_name,
    poster: p.poster,
    primaryExtType: p.primary_ext_type,
    primaryExtId: p.primary_ext_id,
    region: p.region ?? null,
    language: p.language ?? null,
    summary: p.summary ?? null,
    remarks: p.remarks ?? null,
    doubanScore: p.douban_score ?? null,
    doubanVotes: p.douban_votes ?? null,
    tmdbScore: p.tmdb_score ?? null,
    tmdbVotes: p.tmdb_votes ?? null,
    updatedAt: p.updated_at ?? null,
    metaSource: p.meta_source,
    metaRank: p.meta_rank,
    episodeCount: p.episode_count ?? 0,
    people: p.people ?? null,
    memberCount: p.member_count,
    hitCount: p.hit_count,
    state: p.state,
    members,
  };
}

export class SqliteCatalogStore implements IMCatalogStoreApi {
  readonly dialect = 'sqlite';

  /** 记录「当前调用链」已在事务中的层数（见 runInTransaction） */
  private static readonly txDepthStore = new AsyncLocalStorage<number>();

  private db: DatabaseSyncLike;
  private dbPath: string;
  /** SAVEPOINT 名称的序号，避免同一调用链里嵌套重名 */
  private txSeq = 0;
  /** 顶层事务的互斥队列：一个连接上同一时刻只能有一个事务 */
  private txQueue: Promise<void> = Promise.resolve();
  /** 关键词 → 候选 cluster_id 的短 TTL 缓存（检索面板会同时请求 search 与 facets） */
  private readonly keywordClusterCache = new Map<
    string,
    { ids: string[]; expireAt: number }
  >();

  constructor(dbPath: string) {
    // node:sqlite 延迟到运行时加载：
    // 1) 避免 EdgeOne Pages(Node20) 在模块加载期崩溃（沿用 sqlite.db.ts 的思路）；
    // 2) 用 createRequire 生成的 require 绕过 Turbopack 的静态分析——
    //    直接 require('node:sqlite') 会被编译成无法在 dev 运行时解析的外部引用。
    const runtimeRequire = createRequire(
      path.resolve(process.cwd(), 'noop.js'),
    );
    const { DatabaseSync } = runtimeRequire('node:sqlite') as {
      DatabaseSync: new (p: string) => DatabaseSyncLike;
    };

    const isBuild = process.env.IS_BUILD_PHASE === 'true';
    if (isBuild) {
      this.db = new DatabaseSync(':memory:');
      this.dbPath = ':memory:';
      this.initTables();
      return;
    }

    const dbDir = path.dirname(dbPath);
    if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.dbPath = dbPath;
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    // WAL 下 NORMAL 只牺牲「断电」这一种场景的持久性（进程崩溃仍安全），
    // 同步写入量大时能省掉大部分 fsync（CATALOG_DECISIONS §27）
    this.db.exec('PRAGMA synchronous = NORMAL');
    // 批量写入期间前台的零星写入（如详情计数）等待而不是报 SQLITE_BUSY
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.initTables();
    // 没有统计信息时优化器会给 `cluster_id IN (…) AND state='active'` 选错索引
    // （走 idx_cp_browse 全量扫描 78k 行 ≈ 96ms/条），ANALYZE 后走主键索引 ≈ 0.5ms。
    // 只在缺统计时跑一次（建库约 0.4s），后续增量写入不会让统计失效到需要重跑。
    this.ensurePlannerStats();

    // 多实例（测试/多库）场景先抬高上限，避免 MaxListeners 警告
    if (typeof process.setMaxListeners === 'function') {
      process.setMaxListeners(process.getMaxListeners() + 1);
    }
    process.once('exit', () => {
      try {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch {
        /* 退出阶段的 checkpoint 失败可忽略 */
      }
    });
  }

  private initTables(): void {
    for (const stmt of CATALOG_DDL_SQLITE) this.db.exec(stmt);
    // 轻量列迁移（幂等）：merge_log 撤销标记
    try {
      this.db.exec(
        `ALTER TABLE catalog_merge_log ADD COLUMN undone INTEGER NOT NULL DEFAULT 0`,
      );
    } catch {
      /* 列已存在 */
    }
    this.normalizeStoredFacetsOnce();
    // 轻量列迁移（幂等）：元数据取信优先级（CATALOG_DESIGN.md §4.6）
    for (const ddl of [
      `ALTER TABLE catalog_profiles ADD COLUMN meta_source TEXT NOT NULL DEFAULT 'cms'`,
      `ALTER TABLE catalog_profiles ADD COLUMN meta_rank INTEGER NOT NULL DEFAULT 1`,
      // 展示用集数（§33）：列表接口拿不到 vod_play_url，由备注/分集组数推导后落列
      `ALTER TABLE catalog_profiles ADD COLUMN episode_count INTEGER NOT NULL DEFAULT 0`,
    ]) {
      try {
        this.db.exec(ddl);
      } catch {
        /* 列已存在 */
      }
    }
    // 轻量列迁移（幂等）：地区/语言/简介/备注 + 外部 ID 评分（见 CATALOG_DECISIONS §17/§18）
    for (const ddl of [
      `ALTER TABLE catalog_profiles ADD COLUMN region TEXT`,
      `ALTER TABLE catalog_profiles ADD COLUMN language TEXT`,
      `ALTER TABLE catalog_profiles ADD COLUMN summary TEXT`,
      `ALTER TABLE catalog_profiles ADD COLUMN remarks TEXT`,
      `ALTER TABLE catalog_profiles ADD COLUMN match_attempted_at INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE catalog_profiles ADD COLUMN meta_attempted_at INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE catalog_external_ids ADD COLUMN rating REAL`,
      `ALTER TABLE catalog_external_ids ADD COLUMN vote_count INTEGER`,
    ]) {
      try {
        this.db.exec(ddl);
      } catch {
        /* 列已存在 */
      }
    }
    // 轻量列回退（幂等，§18）：members 不再冗余地区/语言/简介；
    // profiles 不再冗余评分（评分只存 catalog_external_ids，检索时 JOIN 取回）
    for (const ddl of [
      `ALTER TABLE catalog_members DROP COLUMN region`,
      `ALTER TABLE catalog_members DROP COLUMN language`,
      `ALTER TABLE catalog_members DROP COLUMN summary`,
      // members 精简（§33）：first_seen_at 只有写入没有任何读取；
      // raw_year 与 profiles.year 同源（都来自归一化结果），换源面板改用档案年份
      `ALTER TABLE catalog_members DROP COLUMN first_seen_at`,
      `ALTER TABLE catalog_members DROP COLUMN raw_year`,
      `ALTER TABLE catalog_profiles DROP COLUMN douban_score`,
      `ALTER TABLE catalog_profiles DROP COLUMN douban_votes`,
      `ALTER TABLE catalog_profiles DROP COLUMN tmdb_score`,
      `ALTER TABLE catalog_profiles DROP COLUMN tmdb_votes`,
    ]) {
      try {
        this.db.exec(ddl);
      } catch {
        /* 列不存在（已回退或从未创建） */
      }
    }
    // 索引迁移（幂等）：按年份检索（CATALOG_DECISIONS §15）
    try {
      this.db.exec(
        `CREATE INDEX IF NOT EXISTS idx_cp_year ON catalog_profiles(year, state)`,
      );
    } catch {
      /* 索引已存在 */
    }
    // 索引迁移（幂等）：按热度/评分排序浏览（影视资源 Tab 空条件全库分页）
    try {
      this.db.exec(
        `CREATE INDEX IF NOT EXISTS idx_cp_browse ON catalog_profiles(state, hit_count DESC, member_count DESC, updated_at DESC)`,
      );
    } catch {
      /* 索引已存在 */
    }
    // 索引迁移（幂等）：检索/facet 覆盖索引（CATALOG_DECISIONS §30）。
    // 中缀 LIKE 与 facet 聚合此前无任何可用索引，只能全表扫描（91k 行 ≈ 3.5~10s/查询），
    // 且 node:sqlite 查询同步独占事件循环，会把同进程的其它 API 请求一起拖住。
    // 覆盖索引让 LIKE '%x%' 退化为索引全扫（≈10ms），facet 聚合走 (state,kind,X) 索引（≈10ms）。
    // 用 catalog_meta 里的版本号驱动：只有全部 DDL 都成功才盖版本戳，
    // 因此启动时被写锁打断（SQLITE_BUSY）的索引会在下次启动补齐。
    let idxVer = '';
    try {
      const row = this.db
        .prepare(
          "SELECT value FROM catalog_meta WHERE key='search_index_version'",
        )
        .get() as { value: string } | undefined;
      idxVer = row ? String(row.value) : '';
    } catch {
      /* 元信息表尚未就绪 */
    }
    if (idxVer !== String(SEARCH_INDEX_VERSION)) {
      let allOk = true;
      for (const ddl of [
        `CREATE INDEX IF NOT EXISTS idx_cp_normtitle_cov ON catalog_profiles(norm_title, season_token, cluster_id)`,
        `CREATE INDEX IF NOT EXISTS idx_cp_title_cov ON catalog_profiles(canonical_title, cluster_id)`,
        `CREATE INDEX IF NOT EXISTS idx_cp_people_name_cov ON catalog_people(norm_name, person_id)`,
        `CREATE INDEX IF NOT EXISTS idx_cp_fx_type ON catalog_profiles(state, kind, type_name)`,
        `CREATE INDEX IF NOT EXISTS idx_cp_fx_year ON catalog_profiles(state, kind, year)`,
        `CREATE INDEX IF NOT EXISTS idx_cp_fx_region ON catalog_profiles(state, kind, region)`,
        `CREATE INDEX IF NOT EXISTS idx_cp_fx_lang ON catalog_profiles(state, kind, language)`,
        `CREATE INDEX IF NOT EXISTS idx_cti_kv_cov ON catalog_title_index(key_value, cluster_id)`,
        `CREATE INDEX IF NOT EXISTS idx_ca_alias_cov ON catalog_aliases(alias_norm, cluster_id)`,
      ]) {
        try {
          this.db.exec(ddl);
        } catch {
          allOk = false;
        }
      }
      if (allOk) {
        this.setMeta('search_index_version', String(SEARCH_INDEX_VERSION));
        // 新索引没有统计信息时优化器不会选用它们，必须补一次 ANALYZE
        this.setMeta('needs_analyze', '1');
      }
    }
    const now = Date.now();
    this.setMeta('schema_version', '2');
    this.setMeta('norm_version', String(normVersion()));
    this.setMeta('built_at', String(now));
  }

  /**
   * 查询计划统计：`catalog_profiles` 上同时存在 `(state, …)` 类索引与主键索引，
   * 没有 sqlite_stat1 时优化器无法判断 `cluster_id IN (…) AND state='active'`
   * 该走哪个，会退化成按 state 全量扫描（78k 行 ≈ 96ms/条），判重成本随档案数线性增长。
   * ANALYZE 之后走主键索引（≈0.5ms）。只在统计缺失时执行一次（约 0.4s）。
   */
  private ensurePlannerStats(): void {
    try {
      const has = this.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='sqlite_stat1'",
        )
        .get() as { name: string } | undefined;
      // 新建检索索引后必须重跑一次，否则优化器不知道新索引的区分度（§30）
      const needRow = this.db
        .prepare("SELECT value FROM catalog_meta WHERE key='needs_analyze'")
        .get() as { value: string } | undefined;
      const needRefresh = needRow?.value === '1';
      if (has && !needRefresh) return;
      this.db.exec('ANALYZE');
      this.setMeta('needs_analyze', '0');
    } catch {
      /* 统计失败只影响查询计划，不影响正确性 */
    }
  }

  /**
   * 一次性迁移：把历史写入的地区/语言原值改写为规范值（CATALOG_DECISIONS §21）。
   * 归一规则扩展后重跑即可覆盖旧数据，因此用 catalog_meta 记录已应用的迁移版本。
   */
  private normalizeStoredFacetsOnce(): void {
    const META_KEY = 'facet_norm_version';
    const target = String(FACET_NORM_VERSION);
    let done = '';
    try {
      const row = this.db
        .prepare('SELECT value FROM catalog_meta WHERE key = ?')
        .get(META_KEY) as { value: string } | undefined;
      done = row ? String(row.value) : '';
    } catch {
      return;
    }
    if (done === target) return;
    const update = this.db.prepare(
      'UPDATE catalog_profiles SET region = ? WHERE cluster_id = ?',
    );
    const updateLang = this.db.prepare(
      'UPDATE catalog_profiles SET language = ? WHERE cluster_id = ?',
    );
    let changed = 0;
    for (const kind of ['region', 'language'] as const) {
      const rows = this.db
        .prepare(
          `SELECT cluster_id, ${kind} AS v FROM catalog_profiles WHERE ${kind} IS NOT NULL AND ${kind} <> ''`,
        )
        .all() as Array<{ cluster_id: string; v: string }>;
      const stmt = kind === 'region' ? update : updateLang;
      for (const r of rows) {
        const canon = normalizeMediaMeta(r.v, kind);
        if (!canon || canon === r.v) continue;
        stmt.run(canon, r.cluster_id);
        changed++;
      }
    }
    this.db
      .prepare(
        'INSERT INTO catalog_meta (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(META_KEY, target);
    if (changed > 0) {
      console.log(
        `[catalog] 地区/语言归一化迁移完成，更新 ${changed} 个档案（v${target}）`,
      );
    }
  }

  /* ---------------- 档案 / 成员 ---------------- */

  async getProfile(clusterId: string): Promise<CatalogProfile | null> {
    const row = this.db
      .prepare('SELECT * FROM catalog_profiles WHERE cluster_id = ?')
      .get(clusterId);
    return (row as CatalogProfile) ?? null;
  }

  async findProfileByExtId(
    type: string,
    value: string,
  ): Promise<CatalogProfile | null> {
    const row = this.db
      .prepare(
        `SELECT p.* FROM catalog_profiles p
         JOIN catalog_external_ids e ON e.cluster_id = p.cluster_id
         WHERE e.id_type = ? AND e.id_value = ? AND p.state = 'active'
         LIMIT 1`,
      )
      .get(type, value);
    return (row as CatalogProfile) ?? null;
  }

  async findCandidates(q: CandidateQuery): Promise<CatalogProfile[]> {
    const limit = q.limit ?? 20;
    const ids = new Set<string>();

    const collect = (sql: string, ...params: any[]) => {
      for (const r of this.db.prepare(sql).all(...params)) {
        ids.add((r as { cluster_id: string }).cluster_id);
        if (ids.size >= limit * 3) break;
      }
    };

    if (q.normTitle) {
      collect(
        "SELECT cluster_id FROM catalog_title_index WHERE key_type = 'norm' AND key_value = ?",
        q.normTitle,
      );
    }
    if (q.alias) {
      collect(
        "SELECT cluster_id FROM catalog_title_index WHERE key_type = 'alias' AND key_value = ?",
        q.alias,
      );
    }
    if (q.prefix3) {
      collect(
        "SELECT cluster_id FROM catalog_title_index WHERE key_type = 'prefix3' AND key_value = ?",
        q.prefix3,
      );
    }

    const list = [...ids].slice(0, limit);
    if (list.length === 0) return [];
    const placeholders = list.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT * FROM catalog_profiles WHERE state = 'active' AND cluster_id IN (${placeholders})`,
      )
      .all(...list);
    const profiles = rows as CatalogProfile[];
    if (!q.seasonToken) return profiles;
    // 季标记明确时优先返回同季/无标记的档案
    return profiles.filter(
      (p) => !p.season_token || p.season_token === q.seasonToken,
    );
  }

  async upsertProfile(p: CatalogProfile): Promise<void> {
    // 元数据取信优先级（CATALOG_DESIGN.md §4.6）：豆瓣 > TMDB > CMS。
    // 只有 incoming 的 meta_rank >= 现存 rank 时，展示字段才允许覆盖；
    // 身份字段（norm_title/season_token 等）仍由归一化结果决定，不参与仲裁。
    const rank = Math.max(1, metaRank(p.meta_source), p.meta_rank ?? 0);
    const metaSource = rank >= 3 ? 'douban' : rank === 2 ? 'tmdb' : 'cms';
    this.db
      .prepare(
        `INSERT INTO catalog_profiles (
          cluster_id, canonical_title, norm_title, season_token, year, kind, type_name,
          poster, episode_count_max, episode_count, primary_ext_type, primary_ext_id,
          region, language, summary, remarks,
          meta_source, meta_rank, member_count,
          hit_count, norm_version, state, created_at, updated_at, last_confirmed_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(cluster_id) DO UPDATE SET
          canonical_title = CASE WHEN excluded.meta_rank >= catalog_profiles.meta_rank
                                 THEN excluded.canonical_title ELSE catalog_profiles.canonical_title END,
          norm_title = CASE WHEN excluded.meta_rank >= catalog_profiles.meta_rank
                            THEN excluded.norm_title ELSE catalog_profiles.norm_title END,
          season_token = excluded.season_token,
          year = CASE WHEN excluded.meta_rank >= catalog_profiles.meta_rank
                      THEN excluded.year ELSE catalog_profiles.year END,
          kind = CASE WHEN excluded.meta_rank >= catalog_profiles.meta_rank
                      THEN excluded.kind ELSE catalog_profiles.kind END,
          type_name = CASE WHEN excluded.meta_rank >= catalog_profiles.meta_rank
                           THEN COALESCE(excluded.type_name, catalog_profiles.type_name)
                           ELSE catalog_profiles.type_name END,
          poster = CASE WHEN excluded.meta_rank >= catalog_profiles.meta_rank
                        THEN COALESCE(excluded.poster, catalog_profiles.poster)
                        ELSE catalog_profiles.poster END,
          region = CASE WHEN excluded.meta_rank >= catalog_profiles.meta_rank
                        THEN COALESCE(excluded.region, catalog_profiles.region)
                        ELSE catalog_profiles.region END,
          language = CASE WHEN excluded.meta_rank >= catalog_profiles.meta_rank
                          THEN COALESCE(excluded.language, catalog_profiles.language)
                          ELSE catalog_profiles.language END,
          summary = CASE WHEN excluded.meta_rank >= catalog_profiles.meta_rank
                         THEN COALESCE(excluded.summary, catalog_profiles.summary)
                         ELSE catalog_profiles.summary END,
          remarks = COALESCE(excluded.remarks, catalog_profiles.remarks),
          episode_count_max = MAX(excluded.episode_count_max, catalog_profiles.episode_count_max),
          episode_count = MAX(excluded.episode_count, catalog_profiles.episode_count),
          primary_ext_type = COALESCE(excluded.primary_ext_type, catalog_profiles.primary_ext_type),
          primary_ext_id = COALESCE(excluded.primary_ext_id, catalog_profiles.primary_ext_id),
          meta_source = CASE WHEN excluded.meta_rank > catalog_profiles.meta_rank
                             THEN excluded.meta_source ELSE catalog_profiles.meta_source END,
          meta_rank = MAX(excluded.meta_rank, catalog_profiles.meta_rank),
          norm_version = excluded.norm_version,
          state = excluded.state,
          updated_at = excluded.updated_at`,
      )
      .run(
        p.cluster_id,
        p.canonical_title,
        p.norm_title,
        p.season_token ?? '',
        p.year ?? 0,
        p.kind ?? '',
        p.type_name ?? null,
        p.poster ?? null,
        p.episode_count_max ?? 0,
        p.episode_count ?? 0,
        p.primary_ext_type ?? null,
        p.primary_ext_id ?? null,
        p.region ?? null,
        p.language ?? null,
        p.summary ?? null,
        p.remarks ?? null,
        metaSource,
        rank,
        p.member_count ?? 0,
        p.hit_count ?? 0,
        p.norm_version ?? normVersion(),
        p.state ?? 'active',
        p.created_at,
        p.updated_at,
        p.last_confirmed_at ?? 0,
      );
  }

  /**
   * 外部元数据写入（豆瓣/TMDB），按可信度仲裁（§4.6）。
   * douban(rank 3) 可覆盖 tmdb(rank 2) 与 cms(rank 1)；tmdb 不覆盖 douban。
   * 只覆盖传入的非空字段，其余保持原值。
   */
  /**
   * 写入外部元数据（CATALOG_DECISIONS §21）。
   * 语义为"字段级合并"：调用方传入的只是本次拿到的字段，未传/为空的字段保持原值；
   * enrich 流程按 豆瓣 > TMDB > CMS 的优先级调用（meta_rank 门禁保证低优先级来源
   * 不覆盖高优先级来源已写入的值），因此 TMDB 只能在豆瓣没写过的档案上生效。
   */
  async applyEnrichedMeta(
    clusterId: string,
    meta: {
      canonicalTitle?: string;
      poster?: string;
      year?: number;
      typeName?: string;
      region?: string;
      language?: string;
      summary?: string;
      actors?: string[];
      directors?: string[];
      genres?: string[];
    },
    metaSource: 'douban' | 'tmdb',
    ts: number,
  ): Promise<boolean> {
    // 演职人员与标签不受 meta_rank 仲裁限制（来源优先级只影响冲突时的覆盖，见 linkPeopleAndTags）
    if (meta.actors?.length || meta.directors?.length || meta.genres?.length) {
      await this.linkPeopleAndTags(
        clusterId,
        { actors: meta.actors, directors: meta.directors },
        meta.genres ?? [],
        metaSource,
        ts,
      );
    }
    // 评分只写 catalog_external_ids（enrich 里经 addExtId 写回），profiles 不冗余（§18）
    if (meta.region)
      meta.region = normalizeMediaMeta(meta.region, 'region') ?? undefined;
    if (meta.language)
      meta.language =
        normalizeMediaMeta(meta.language, 'language') ?? undefined;
    const rank = metaRank(metaSource);
    const r = this.db
      .prepare(
        `UPDATE catalog_profiles SET
          canonical_title = COALESCE(?, canonical_title),
          poster = COALESCE(?, poster),
          year = COALESCE(NULLIF(?, 0), year),
          type_name = COALESCE(?, type_name),
          region = COALESCE(?, region),
          language = COALESCE(?, language),
          summary = COALESCE(?, summary),
          meta_source = ?,
          meta_rank = ?,
          updated_at = ?
         WHERE cluster_id = ? AND state = 'active' AND meta_rank <= ?`,
      )
      .run(
        meta.canonicalTitle || null,
        meta.poster || null,
        meta.year ?? 0,
        meta.typeName || null,
        meta.region || null,
        meta.language || null,
        meta.summary || null,
        metaSource,
        rank,
        ts,
        clusterId,
        rank,
      );
    return r.changes > 0;
  }

  /* ---------------- 人物 / 标签（CATALOG_DECISIONS §15） ---------------- */

  /**
   * 幂等写入档案的演职人员与标签。
   * 人物/标签按 norm 全局去重；关系表的 source 记录"最后一次写入的来源"，
   * 高优先级来源（douban>tmdb>cms）可覆盖低优先级，反之只补缺。
   */
  async linkPeopleAndTags(
    clusterId: string,
    people: { actors?: string[]; directors?: string[] },
    tags: string[],
    source: 'douban' | 'tmdb' | 'cms',
    ts: number,
  ): Promise<void> {
    const linkPerson = this.db.prepare(
      `INSERT INTO catalog_cluster_people (cluster_id, person_id, role, source)
       VALUES (?,?,?,?)
       ON CONFLICT(cluster_id, person_id, role) DO UPDATE SET
         source = CASE
           WHEN excluded.source = 'douban' THEN 'douban'
           WHEN excluded.source = 'tmdb' AND catalog_cluster_people.source = 'cms' THEN 'tmdb'
           ELSE catalog_cluster_people.source END`,
    );
    const upsertPerson = this.db.prepare(
      `INSERT INTO catalog_people (person_id, name, norm_name, created_at)
       VALUES (?,?,?,?) ON CONFLICT(norm_name) DO NOTHING`,
    );
    const findPerson = this.db.prepare(
      'SELECT person_id FROM catalog_people WHERE norm_name = ?',
    );
    const upsertTag = this.db.prepare(
      `INSERT INTO catalog_tags (tag_id, name, norm_tag, created_at)
       VALUES (?,?,?,?) ON CONFLICT(norm_tag) DO NOTHING`,
    );
    const findTag = this.db.prepare(
      'SELECT tag_id FROM catalog_tags WHERE norm_tag = ?',
    );
    const linkTag = this.db.prepare(
      `INSERT INTO catalog_cluster_tags (cluster_id, tag_id, source)
       VALUES (?,?,?)
       ON CONFLICT(cluster_id, tag_id) DO UPDATE SET
         source = CASE
           WHEN excluded.source = 'douban' THEN 'douban'
           WHEN excluded.source = 'tmdb' AND catalog_cluster_tags.source = 'cms' THEN 'tmdb'
           ELSE catalog_cluster_tags.source END`,
    );

    const bind = (names: string[] | undefined, role: 'actor' | 'director') => {
      for (const raw of names ?? []) {
        const name = String(raw).trim();
        if (!name || name.length > 64) continue;
        const normName = normPersonName(name);
        if (!normName) continue;
        upsertPerson.run(newId('pe'), name, normName, ts);
        const found = findPerson.get(normName) as
          | { person_id: string }
          | undefined;
        if (!found) continue;
        linkPerson.run(clusterId, found.person_id, role, source);
      }
    };
    bind(people.actors, 'actor');
    bind(people.directors, 'director');

    for (const raw of tags) {
      const name = String(raw).trim();
      if (!name || name.length > 32) continue;
      const normTag = normTagName(name);
      if (!normTag) continue;
      upsertTag.run(newId('tg'), name, normTag, ts);
      const found = findTag.get(normTag) as { tag_id: string } | undefined;
      if (!found) continue;
      linkTag.run(clusterId, found.tag_id, source);
    }
  }

  async findPersonId(normName: string): Promise<string | null> {
    const row = this.db
      .prepare('SELECT person_id FROM catalog_people WHERE norm_name = ?')
      .get(normName) as { person_id: string } | undefined;
    return row?.person_id ?? null;
  }

  async listClusterPeople(
    clusterId: string,
  ): Promise<Array<{ name: string; role: string }>> {
    const rows = this.db
      .prepare(
        `SELECT p.name, cp.role FROM catalog_cluster_people cp
         JOIN catalog_people p ON p.person_id = cp.person_id
         WHERE cp.cluster_id = ?
         ORDER BY CASE cp.role WHEN 'director' THEN 0 ELSE 1 END, cp.rowid
         LIMIT 60`,
      )
      .all(clusterId) as Array<{ name: string; role: string }>;
    return rows;
  }

  async listClusterTags(clusterId: string): Promise<string[]> {
    const rows = this.db
      .prepare(
        `SELECT t.name FROM catalog_cluster_tags ct
         JOIN catalog_tags t ON t.tag_id = ct.tag_id
         WHERE ct.cluster_id = ? LIMIT 40`,
      )
      .all(clusterId) as Array<{ name: string }>;
    return rows.map((r) => r.name);
  }

  /**
   * 重跑分类任务用：按 cluster_id 游标分批取档案及其"代表成员"的源（用于查该源的分类映射）。
   * 档案本身不记录 type_id，因此映射按分类名匹配为主（见 reclassify.ts）。
   */
  listProfilesForReclassify(
    after: string,
    limit: number,
  ): Array<{
    cluster_id: string;
    kind: string;
    type_name: string | null;
    type_id: string | null;
    source_key: string | null;
    meta_rank: number;
  }> {
    const cap = Math.max(1, Math.min(limit, 2000));
    const rows = this.db
      .prepare(
        `SELECT p.cluster_id, p.kind, p.type_name, p.meta_rank,
                (SELECT m.source_key FROM catalog_members m
                 WHERE m.cluster_id = p.cluster_id AND m.state = 'active'
                 ORDER BY m.has_ext_id DESC, m.hit_count DESC LIMIT 1) AS source_key
         FROM catalog_profiles p
         WHERE p.state = 'active' AND p.cluster_id > ?
         ORDER BY p.cluster_id LIMIT ?`,
      )
      .all(after, cap) as Array<{
      cluster_id: string;
      kind: string;
      type_name: string | null;
      meta_rank: number;
      source_key: string | null;
    }>;
    return rows.map((r) => ({ ...r, type_id: null }));
  }

  async setProfileKind(
    clusterId: string,
    kind: string,
    ts: number,
  ): Promise<void> {
    this.db
      .prepare(
        `UPDATE catalog_profiles SET kind = ?, updated_at = ?
         WHERE cluster_id = ? AND state = 'active' AND meta_rank < 2`,
      )
      .run(kind, ts, clusterId);
  }

  /** 列出缺少外部元数据的档案（默认只挑没有海报的，便于优先处理） */
  async listProfilesNeedingMeta(
    limit: number,
    onlyMissingPoster: boolean,
    kinds?: string[],
  ): Promise<CatalogProfile[]> {
    const cap = Math.max(1, Math.min(limit, 500));
    const where = onlyMissingPoster
      ? "AND (poster IS NULL OR poster = '')"
      : 'AND meta_rank < 3';
    const kindSql = kindFilterSql(kinds);
    // 已尝试过且仍未取信外部元数据的档案进入冷却，避免每轮都在无解档案上空转（§23）
    const triedSql = onlyMissingPoster
      ? ''
      : ` AND COALESCE(meta_attempted_at, 0) < ?`;
    const rows = this.db
      .prepare(
        `SELECT * FROM catalog_profiles
         WHERE state = 'active' ${where}${triedSql}${kindSql.sql}
         ORDER BY hit_count DESC, updated_at DESC LIMIT ?`,
      )
      .all(
        ...(triedSql ? [Date.now() - MATCH_RETRY_COOLDOWN_MS] : []),
        ...kindSql.params,
        cap,
      );
    return rows as CatalogProfile[];
  }

  async listProfilesWithoutExtId(
    idType: string,
    limit: number,
    kinds?: string[],
    skipTried?: boolean,
  ): Promise<CatalogProfile[]> {
    const cap = Math.max(1, Math.min(limit, 500));
    const kindSql = kindFilterSql(kinds);
    // 冷却期内不再重复尝试，避免每轮长跑都在同一批无解档案上空转（§23）
    const triedSql = skipTried ? `AND COALESCE(match_attempted_at, 0) < ?` : '';
    const rows = this.db
      .prepare(
        `SELECT * FROM catalog_profiles
         WHERE state = 'active'
           AND NOT EXISTS (
             SELECT 1 FROM catalog_external_ids e
             WHERE e.cluster_id = catalog_profiles.cluster_id AND e.id_type = ?
           )
           ${triedSql}${kindSql.sql}
         ORDER BY hit_count DESC, updated_at DESC LIMIT ?`,
      )
      .all(
        idType,
        ...(skipTried ? [Date.now() - MATCH_RETRY_COOLDOWN_MS] : []),
        ...kindSql.params,
        cap,
      );
    return rows as CatalogProfile[];
  }

  async markAttempt(
    clusterIds: string[],
    column: 'match' | 'meta',
    ts: number,
  ): Promise<void> {
    if (!clusterIds.length) return;
    const col = column === 'meta' ? 'meta_attempted_at' : 'match_attempted_at';
    const stmt = this.db.prepare(
      `UPDATE catalog_profiles SET ${col} = ? WHERE cluster_id = ?`,
    );
    for (const id of clusterIds) stmt.run(ts, id);
  }

  async promotePrimaryExt(
    clusterId: string,
    extType: string,
    extValue: string,
  ): Promise<void> {
    this.db
      .prepare(
        `UPDATE catalog_profiles SET primary_ext_type = ?, primary_ext_id = ?
         WHERE cluster_id = ? AND state = 'active'
           AND (primary_ext_id IS NULL
                OR (primary_ext_type <> 'douban' AND ? = 'douban'))`,
      )
      .run(extType, extValue, clusterId, extType);
  }

  async incrementProfileHit(clusterId: string, ts: number): Promise<void> {
    this.db
      .prepare(
        'UPDATE catalog_profiles SET hit_count = hit_count + 1, updated_at = ? WHERE cluster_id = ?',
      )
      .run(ts, clusterId);
  }

  async updateProfileStats(clusterId: string, ts: number): Promise<void> {
    this.db
      .prepare(
        `UPDATE catalog_profiles SET
          member_count = (SELECT COUNT(*) FROM catalog_members WHERE cluster_id = ? AND state = 'active'),
          episode_count_max = (SELECT IFNULL(MAX(episode_group_cnt), 0) FROM catalog_members WHERE cluster_id = ?),
          episode_count = MAX(episode_count, (SELECT IFNULL(MAX(episode_group_cnt), 0) FROM catalog_members WHERE cluster_id = ?)),
          updated_at = ?
         WHERE cluster_id = ?`,
      )
      .run(clusterId, clusterId, clusterId, ts, clusterId);
  }

  async getMember(
    sourceKey: string,
    vodId: string,
  ): Promise<CatalogMember | null> {
    const row = this.db
      .prepare(
        'SELECT * FROM catalog_members WHERE source_key = ? AND vod_id = ?',
      )
      .get(sourceKey, vodId);
    return (row as CatalogMember) ?? null;
  }

  async listMembers(clusterId: string): Promise<CatalogMember[]> {
    return this.db
      .prepare('SELECT * FROM catalog_members WHERE cluster_id = ?')
      .all(clusterId) as CatalogMember[];
  }

  async upsertMember(m: CatalogMember): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO catalog_members (
          source_key, vod_id, cluster_id, raw_title, remarks,
          episode_group_cnt, has_ext_id, last_seen_at, hit_count, miss_streak, state
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(source_key, vod_id) DO UPDATE SET
          cluster_id = excluded.cluster_id,
          raw_title = excluded.raw_title,
          remarks = COALESCE(excluded.remarks, catalog_members.remarks),
          episode_group_cnt = excluded.episode_group_cnt,
          has_ext_id = excluded.has_ext_id,
          last_seen_at = excluded.last_seen_at,
          hit_count = catalog_members.hit_count + 1,
          miss_streak = 0,
          state = 'active'`,
      )
      .run(
        m.source_key,
        m.vod_id,
        m.cluster_id,
        m.raw_title,
        m.remarks ?? null,
        m.episode_group_cnt ?? 0,
        m.has_ext_id ?? 0,
        m.last_seen_at,
        m.hit_count ?? 0,
        m.miss_streak ?? 0,
        m.state ?? 'active',
      );
  }

  /* ---------------- 外部 ID / 别名 / 标题索引 ---------------- */

  async getExtId(
    type: string,
    value: string,
  ): Promise<CatalogExternalId | null> {
    const row = this.db
      .prepare(
        'SELECT * FROM catalog_external_ids WHERE id_type = ? AND id_value = ?',
      )
      .get(type, value);
    return (row as CatalogExternalId) ?? null;
  }

  async addExtId(e: CatalogExternalId): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO catalog_external_ids (id_type, id_value, cluster_id, source_key, rating, vote_count, created_at)
         VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(id_type, id_value) DO UPDATE SET
           cluster_id = excluded.cluster_id,
           rating = COALESCE(excluded.rating, catalog_external_ids.rating),
           vote_count = COALESCE(excluded.vote_count, catalog_external_ids.vote_count)`,
      )
      .run(
        e.id_type,
        e.id_value,
        e.cluster_id,
        e.source_key ?? null,
        e.rating ?? null,
        e.vote_count ?? null,
        e.created_at,
      );
  }

  async listExtIds(clusterId: string): Promise<CatalogExternalId[]> {
    return this.db
      .prepare('SELECT * FROM catalog_external_ids WHERE cluster_id = ?')
      .all(clusterId) as CatalogExternalId[];
  }

  async addAlias(
    aliasNorm: string,
    clusterId: string,
    aliasType: string,
  ): Promise<void> {
    if (!aliasNorm) return;
    this.db
      .prepare(
        `INSERT INTO catalog_aliases (alias_norm, cluster_id, alias_type, created_at)
         VALUES (?,?,?,?) ON CONFLICT(alias_norm, cluster_id) DO NOTHING`,
      )
      .run(aliasNorm, clusterId, aliasType, Date.now());
    await this.addTitleIndex('alias', aliasNorm, clusterId);
  }

  async findClustersByAlias(aliasNorm: string): Promise<string[]> {
    return (
      this.db
        .prepare(
          "SELECT cluster_id FROM catalog_title_index WHERE key_type = 'alias' AND key_value = ?",
        )
        .all(aliasNorm) as Array<{ cluster_id: string }>
    ).map((r) => r.cluster_id);
  }

  async addTitleIndex(
    keyType: string,
    keyValue: string,
    clusterId: string,
  ): Promise<void> {
    if (!keyValue) return;
    this.db
      .prepare(
        `INSERT INTO catalog_title_index (key_type, key_value, cluster_id)
         VALUES (?,?,?) ON CONFLICT(key_type, key_value, cluster_id) DO NOTHING`,
      )
      .run(keyType, keyValue, clusterId);
  }

  async findClustersByKey(
    keyType: string,
    keyValue: string,
  ): Promise<string[]> {
    return (
      this.db
        .prepare(
          'SELECT cluster_id FROM catalog_title_index WHERE key_type = ? AND key_value = ?',
        )
        .all(keyType, keyValue) as Array<{ cluster_id: string }>
    ).map((r) => r.cluster_id);
  }

  /* ---------------- 判重 / 沉淀（§4 L0-L5） ---------------- */

  private extIdsOf(c: IngestCandidate): Array<{ type: string; value: string }> {
    const out: Array<{ type: string; value: string }> = [];
    const valid = (v: unknown): string | null => {
      if (v === undefined || v === null) return null;
      const s = `${v}`.trim();
      if (!s || s === '0' || !/^[\w.-]+$/.test(s)) return null;
      return s;
    };
    const douban = valid(c.doubanId);
    if (douban) out.push({ type: 'douban', value: douban });
    const tmdb = valid(c.tmdbId);
    if (tmdb) out.push({ type: 'tmdb', value: tmdb });
    return out;
  }

  /**
   * 判重打分（CATALOG_DECISIONS §21，规则版本 DEDUP_RULES_VERSION）。
   * 归一标题是全等前提，其余字段为加分/减分证据。评分（豆瓣评分）不再参与判重：
   * 它是元数据而非身份特征，同分不同片、同片不同分都很常见。
   * 地区 / 语言按归一后的规范值比较，一致加分、明确不一致减分。
   */
  private scoreCandidate(
    c: IngestCandidate,
    norm: NormalizedTitle,
    p: CatalogProfile,
  ): { score: number; evidence: string[] } {
    let score = 0;
    const evidence: string[] = [];

    const w = DEDUP_WEIGHTS;
    if (p.norm_title === norm.normTitle) {
      score += w.normTitle;
      evidence.push('normTitle');
    } else return { score: 0, evidence };

    if ((p.season_token || '') === norm.seasonToken) {
      score += w.seasonToken;
      evidence.push('seasonToken');
    } else if (p.season_token && norm.seasonToken) {
      return { score: 0, evidence: ['season-conflict'] }; // 季标记冲突
    }

    if (norm.year && p.year) {
      const diff = Math.abs(norm.year - p.year);
      if (diff === 0) {
        score += w.yearExact;
        evidence.push('year');
      } else if (diff === 1) {
        score += w.yearOffByOne;
        evidence.push('year±1');
      }
    } else {
      score += w.yearMissing; // 年份缺失只给中性分
      evidence.push('year-missing');
    }

    if (p.kind && norm.kindHint && p.kind === norm.kindHint) {
      score += w.kind;
      evidence.push('kind');
    }

    // 演职人员交集（CATALOG_DECISIONS §15）：同名演员/导演越多，越可能是同一部作品
    const overlap = this.personOverlap(c, p.cluster_id);
    if (overlap > 0) {
      score += Math.min(overlap * w.perPerson, w.peopleMax);
      evidence.push(`people:${overlap}`);
    }

    // 地区 / 语言一致性（归一后比较，§21）
    const region = mediaMetaOverlap(c.region, p.region, 'region');
    if (region.bothKnown) {
      if (region.overlap > 0) {
        score += w.regionMatch;
        evidence.push(`region:${region.overlap}`);
      } else {
        score += w.regionConflict;
        evidence.push('region-conflict');
      }
    }
    const language = mediaMetaOverlap(c.language, p.language, 'language');
    if (language.bothKnown) {
      if (language.overlap > 0) {
        score += w.languageMatch;
        evidence.push(`language:${language.overlap}`);
      } else {
        score += w.languageConflict;
        evidence.push('language-conflict');
      }
    }

    return { score: Math.min(Math.max(score, 0), 1), evidence };
  }

  /** 候选与档案共有的演员/导演数量（按 norm 名精确匹配） */
  private personOverlap(c: IngestCandidate, clusterId: string): number {
    const names = [...(c.actors ?? []), ...(c.directors ?? [])]
      .map((n) => normPersonName(n))
      .filter(Boolean);
    if (names.length === 0) return 0;
    const stmt = this.db.prepare(
      `SELECT 1 FROM catalog_cluster_people cp
       JOIN catalog_people pe ON pe.person_id = cp.person_id
       WHERE cp.cluster_id = ? AND pe.norm_name = ? LIMIT 1`,
    );
    let hit = 0;
    for (const n of names.slice(0, 30)) {
      if (stmt.get(clusterId, n)) hit++;
    }
    return hit;
  }

  private levelForScore(score: number): ResolveDecision['level'] {
    if (score >= AUTO_MERGE_SCORE) return 'L4_SCORED';
    return 'L5_NEW';
  }

  async resolve(c: IngestCandidate): Promise<ResolveDecision> {
    const now = Date.now();

    // L0 / L1：外部 ID
    for (const ext of this.extIdsOf(c)) {
      const byExt = await this.findProfileByExtId(ext.type, ext.value);
      if (byExt) {
        return {
          level: ext.type === 'douban' ? 'L0_EXT_DOUBAN' : 'L1_EXT_OTHER',
          clusterId: byExt.cluster_id,
          score: 1,
          matchedOn: `${ext.type}:${ext.value}`,
          needsReview: false,
        };
      }
    }

    const norm = normalizeTitle(c.title, c.year);
    if (!norm.ok) {
      return {
        level: 'L5_NEW',
        clusterId: '',
        score: 0,
        matchedOn: 'invalid-title',
        needsReview: false,
      };
    }

    // L2：normTitle + seasonToken + year + kind 全等
    const exact = this.db
      .prepare(
        `SELECT * FROM catalog_profiles
         WHERE state = 'active' AND norm_title = ? AND season_token = ? AND year = ?
         LIMIT 5`,
      )
      .all(norm.normTitle, norm.seasonToken, norm.year) as CatalogProfile[];
    for (const p of exact) {
      if (this.kindConflict(c, p)) continue;
      return {
        level: 'L2_EXACT',
        clusterId: p.cluster_id,
        score: 1,
        matchedOn: 'normTitle+seasonToken+year',
        needsReview: false,
      };
    }

    // L3：年份缺失或相差 1 年
    const fuzzy = await this.findCandidates({
      normTitle: norm.normTitle,
      alias: norm.aliases[0],
      prefix3: norm.prefix3,
      seasonToken: norm.seasonToken,
      limit: 20,
    });
    for (const p of fuzzy) {
      if (p.norm_title !== norm.normTitle) continue;
      if (this.kindConflict(c, p)) continue;
      if (this.seasonConflict(p.season_token, norm.seasonToken)) continue;
      const yearDiff = !p.year || !norm.year ? 0 : Math.abs(p.year - norm.year);
      if (yearDiff > 1) continue;
      return {
        level: 'L3_YEAR_FUZZY',
        clusterId: p.cluster_id,
        score: 0.9,
        matchedOn: `normTitle+yearDiff${yearDiff}`,
        needsReview: false,
      };
    }

    // L4：打分
    let best: { p: CatalogProfile; score: number; evidence: string[] } | null =
      null;
    for (const p of fuzzy) {
      if (this.kindConflict(c, p)) continue;
      if (this.episodeConflict(p, c)) continue;
      if (p.year && norm.year && Math.abs(p.year - norm.year) > 3) continue;
      const scored = this.scoreCandidate(
        c,
        { ...norm, kindHint: this.kindHint(c) } as NormalizedTitle,
        p,
      );
      if (!best || scored.score > best.score) {
        best = { p, score: scored.score, evidence: scored.evidence };
      }
    }
    if (best && best.score >= AUTO_MERGE_SCORE) {
      return {
        level: this.levelForScore(best.score),
        clusterId: best.p.cluster_id,
        score: best.score,
        matchedOn: 'scored',
        needsReview: false,
      };
    }
    if (best && best.score >= REVIEW_SCORE_FLOOR) {
      const reviewId = newId('rvw');
      this.enqueueReview({
        review_id: reviewId,
        kind: 'merge_candidate',
        left_cluster: best.p.cluster_id,
        right_cluster: null,
        score: best.score,
        evidence: JSON.stringify({
          ruleVersion: DEDUP_RULES_VERSION,
          signals: best.evidence,
          incoming: {
            source_key: c.sourceKey,
            vod_id: c.vodId,
            title: c.title,
            year: norm.year,
            norm_title: norm.normTitle,
            season_token: norm.seasonToken,
            kind: this.kindHint(c),
            region: normalizeMediaMeta(c.region, 'region'),
            language: normalizeMediaMeta(c.language, 'language'),
            actors: (c.actors ?? []).slice(0, 12),
            directors: (c.directors ?? []).slice(0, 6),
          },
          existing: {
            cluster_id: best.p.cluster_id,
            title: best.p.canonical_title,
            year: best.p.year,
            norm_title: best.p.norm_title,
            season_token: best.p.season_token,
            kind: best.p.kind,
            region: best.p.region,
            language: best.p.language,
          },
          score: best.score,
        }),
        status: 'pending',
        created_at: now,
      });
      // 仍先建新档案，人工审核通过后再由 merge 流程合并
      return {
        level: 'L5_NEW',
        clusterId: '',
        score: best.score,
        matchedOn: 'scored-review-queued',
        needsReview: true,
        reviewId,
      };
    }

    return {
      level: 'L5_NEW',
      clusterId: '',
      score: 0,
      matchedOn: 'no-match',
      needsReview: false,
    };
  }

  private kindHint(c: IngestCandidate): string {
    // 优先使用源分类→kind 的显式配置（同步时注入），否则关键词兜底
    const assigned = `${c.kind ?? ''}`.trim();
    if (assigned) return assigned;
    return kindFromTypeName(c.typeName);
  }

  private kindConflict(c: IngestCandidate, p: CatalogProfile): boolean {
    const hint = this.kindHint(c);
    return !!hint && !!p.kind && hint !== p.kind;
  }

  private seasonConflict(a?: string | null, b?: string | null): boolean {
    return !!a && !!b && a !== b;
  }

  private episodeConflict(p: CatalogProfile, c: IngestCandidate): boolean {
    const a = p.episode_count_max || 0;
    const b = c.episodeGroupCount || 0;
    if (!a || !b) return false;
    return Math.max(a, b) / Math.min(a, b) > 2;
  }

  /**
   * 把一批写入包进一个事务：同步逐条 ingest() 时，每条都要单独 fsync + WAL 帧提交，
   * 按页（≤30 条）批量提交可显著降低写放大（CATALOG_DECISIONS §27）。
   *
   * 一个连接上同一时刻只能有一个事务，而源间并发会有多个调用方同时申请：
   * - 顶层申请（当前调用链不在事务里）按 Promise 队列互斥，逐个进入；
   * - 同一调用链里的嵌套申请走 SAVEPOINT，不会等待、也不会提前提交。
   * 「当前调用链是否在事务里」用 AsyncLocalStorage 记录，不能用实例上的计数器 ——
   * 否则并发的一方会被误判成另一方的嵌套调用，被并进别人的事务。
   */
  async runInTransaction<T>(fn: () => Promise<T>): Promise<T> {
    const depth = SqliteCatalogStore.txDepthStore.getStore() ?? 0;
    if (depth > 0) return this.withSavepoint(depth, fn);

    const prev = this.txQueue;
    let release!: () => void;
    this.txQueue = new Promise<void>((r) => {
      release = r;
    });
    await prev;
    try {
      return await this.withBegin(fn);
    } finally {
      release();
    }
  }

  private async withSavepoint<T>(
    depth: number,
    fn: () => Promise<T>,
  ): Promise<T> {
    const sp = `sp_${depth}_${(this.txSeq = (this.txSeq + 1) % 1e6)}`;
    this.db.exec(`SAVEPOINT ${sp}`);
    try {
      const r = await SqliteCatalogStore.txDepthStore.run(depth + 1, fn);
      this.db.exec(`RELEASE ${sp}`);
      return r;
    } catch (err) {
      try {
        this.db.exec(`ROLLBACK TO ${sp}`);
        this.db.exec(`RELEASE ${sp}`);
      } catch {
        /* 回滚失败不掩盖原始错误 */
      }
      throw err;
    }
  }

  private async withBegin<T>(fn: () => Promise<T>): Promise<T> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = await SqliteCatalogStore.txDepthStore.run(1, fn);
      this.db.exec('COMMIT');
      return r;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* 回滚失败不掩盖原始错误 */
      }
      throw err;
    }
  }

  async ingest(c: IngestCandidate): Promise<IngestResult> {
    const now = Date.now();
    const decision = await this.resolve(c);
    const norm = normalizeTitle(c.title, c.year);
    // CMS 的地区/语言写法杂乱，入库前先归一（§21），保证检索筛选与判重比较一致
    const region = normalizeMediaMeta(c.region, 'region');
    const language = normalizeMediaMeta(c.language, 'language');

    let clusterId = decision.clusterId;
    let created = false;

    if (!clusterId) {
      if (!norm.ok) {
        return {
          clusterId: '',
          decision: { ...decision, level: 'L5_NEW' },
          created: false,
        };
      }
      clusterId = newId('pl');
      created = true;
      await this.upsertProfile({
        cluster_id: clusterId,
        canonical_title: c.title,
        norm_title: norm.normTitle,
        season_token: norm.seasonToken,
        year: norm.year,
        kind: this.kindHint(c),
        type_name: c.typeName ?? null,
        poster: c.poster ?? null,
        episode_count_max: c.episodeGroupCount ?? 0,
        episode_count: pickEpisodeCount([
          c.episodeGroupCount,
          parseEpisodeCountFromRemarks(c.remarks)
        ]),
        primary_ext_type: null,
        primary_ext_id: null,
        region,
        language,
        summary: c.summary ?? null,
        remarks: c.remarks ?? null,
        member_count: 0,
        hit_count: 0,
        norm_version: normVersion(),
        state: 'active',
        created_at: now,
        updated_at: now,
        last_confirmed_at: 0,
      });
      await this.addTitleIndex('norm', norm.normTitle, clusterId);
      await this.addTitleIndex('prefix3', norm.prefix3, clusterId);
      for (const a of norm.aliases) await this.addAlias(a, clusterId, 'digit');
    }

    await this.upsertMember({
      source_key: c.sourceKey,
      vod_id: c.vodId,
      cluster_id: clusterId,
      raw_title: c.title,
      remarks: c.remarks ?? null,
      episode_group_cnt: c.episodeGroupCount ?? 0,
      has_ext_id: this.extIdsOf(c).length > 0 ? 1 : 0,
      last_seen_at: now,
      hit_count: 0,
      miss_streak: 0,
      state: 'active',
    });

    // 已有档案：CMS 的地区/语言/简介只补空，不覆盖豆瓣/TMDB 已写入的值；
    // remarks 随最新采集数据更新。评分只存 catalog_external_ids（§18），
    // 已识别豆瓣 ID 的档案把 CMS 评分写入 external_ids.rating 供判重/展示复用。
    if (!created) {
      this.db
        .prepare(
          `UPDATE catalog_profiles SET
             region = COALESCE(region, ?),
             language = COALESCE(language, ?),
             summary = COALESCE(summary, ?),
             remarks = COALESCE(?, remarks),
             episode_count = MAX(episode_count, ?)
           WHERE cluster_id = ?`,
        )
        .run(
          region,
          language,
          c.summary ?? null,
          c.remarks ?? null,
          pickEpisodeCount([
            c.episodeGroupCount,
            parseEpisodeCountFromRemarks(c.remarks)
          ]),
          clusterId,
        );
    }
    // CMS 自带的豆瓣评分随外部 ID 一起写入（§23）：之前用单独的 UPDATE 补写，
    // 但它先于下面的 addExtId 执行，新档案的外部 ID 行还不存在 → 评分被静默丢弃。
    const cmsDoubanScore =
      c.doubanScore && c.doubanScore > 0 ? c.doubanScore : null;

    // CMS 侧的演员/导演（vod_actor/vod_director）也入库；不覆盖外部高优先级来源的标记
    if (c.actors?.length || c.directors?.length) {
      await this.linkPeopleAndTags(
        clusterId,
        { actors: c.actors, directors: c.directors },
        [],
        'cms',
        now,
      );
    }

    for (const ext of this.extIdsOf(c)) {
      await this.addExtId({
        id_type: ext.type as CatalogExternalId['id_type'],
        id_value: ext.value,
        cluster_id: clusterId,
        source_key: c.sourceKey,
        rating: ext.type === 'douban' ? cmsDoubanScore : null,
        created_at: now,
      });
      // 主外部 ID 也按可信度选择：douban > tmdb/其它（§4.6，充实元数据时优先取豆瓣）
      this.db
        .prepare(
          `UPDATE catalog_profiles SET primary_ext_type = ?, primary_ext_id = ?
           WHERE cluster_id = ?
             AND (primary_ext_id IS NULL
                  OR (primary_ext_type <> 'douban' AND ? = 'douban'))`,
        )
        .run(ext.type, ext.value, clusterId, ext.type);
    }

    // 审核候选的 right_cluster 此时才存在，回填供人工审核后 merge 使用
    if (created && decision.reviewId) {
      this.db
        .prepare(
          'UPDATE catalog_review_queue SET right_cluster = ? WHERE review_id = ?',
        )
        .run(clusterId, decision.reviewId);
    }

    if (created) {
      await this.updateProfileStats(clusterId, now);
    } else {
      await this.incrementProfileHit(clusterId, now);
      await this.updateProfileStats(clusterId, now);
    }

    return { clusterId, decision: { ...decision, clusterId }, created };
  }

  /* ---------------- 档案状态变更 ---------------- */

  async setProfileState(
    clusterId: string,
    state: string,
    ts: number,
  ): Promise<void> {
    this.db
      .prepare(
        'UPDATE catalog_profiles SET state = ?, updated_at = ? WHERE cluster_id = ?',
      )
      .run(state, ts, clusterId);
  }

  async moveMember(
    sourceKey: string,
    vodId: string,
    toClusterId: string,
    ts: number,
  ): Promise<void> {
    this.db
      .prepare(
        `UPDATE catalog_members SET cluster_id = ?, last_seen_at = ?, state = 'active', miss_streak = 0
         WHERE source_key = ? AND vod_id = ?`,
      )
      .run(toClusterId, ts, sourceKey, vodId);
  }

  async recomputeMemberCounts(clusterIds: string[], ts: number): Promise<void> {
    for (const id of clusterIds) await this.updateProfileStats(id, ts);
  }

  /* ---------------- 同步水位 ---------------- */

  async getSourceState(sourceKey: string): Promise<CatalogSourceState | null> {
    const row = this.db
      .prepare('SELECT * FROM catalog_source_state WHERE source_key = ?')
      .get(sourceKey);
    return (row as CatalogSourceState) ?? null;
  }

  async saveSourceState(s: CatalogSourceState): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO catalog_source_state (
          source_key, tier, cursor_page, cursor_type, supports_h_param, watermark_ms,
          profile_count, member_count, stale_count, last_run_at, last_status, last_error
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(source_key) DO UPDATE SET
          tier = excluded.tier,
          cursor_page = excluded.cursor_page,
          cursor_type = excluded.cursor_type,
          supports_h_param = COALESCE(excluded.supports_h_param, catalog_source_state.supports_h_param),
          watermark_ms = excluded.watermark_ms,
          profile_count = excluded.profile_count,
          member_count = excluded.member_count,
          stale_count = excluded.stale_count,
          last_run_at = excluded.last_run_at,
          last_status = excluded.last_status,
          last_error = excluded.last_error`,
      )
      .run(
        s.source_key,
        s.tier,
        s.cursor_page ?? 0,
        s.cursor_type ?? null,
        s.supports_h_param ?? null,
        s.watermark_ms ?? 0,
        s.profile_count ?? 0,
        s.member_count ?? 0,
        s.stale_count ?? 0,
        s.last_run_at ?? 0,
        s.last_status ?? null,
        s.last_error ?? null,
      );
  }

  /* ---------------- 审核队列 ---------------- */

  async enqueueReview(r: CatalogReviewItem): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO catalog_review_queue
          (review_id, kind, left_cluster, right_cluster, score, evidence, status, created_at)
         VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(review_id) DO NOTHING`,
      )
      .run(
        r.review_id,
        r.kind,
        r.left_cluster,
        r.right_cluster ?? null,
        r.score,
        r.evidence,
        r.status ?? 'pending',
        r.created_at,
      );
  }

  async listReviews(
    status: string,
    limit: number,
    offset: number,
  ): Promise<CatalogReviewItem[]> {
    return this.db
      .prepare(
        'SELECT * FROM catalog_review_queue WHERE status = ? ORDER BY score DESC, created_at DESC LIMIT ? OFFSET ?',
      )
      .all(status, limit, offset) as CatalogReviewItem[];
  }

  async countReviews(status: string): Promise<number> {
    const row = this.db
      .prepare(
        'SELECT COUNT(*) AS c FROM catalog_review_queue WHERE status = ?',
      )
      .get(status);
    return Number((row as { c: number })?.c ?? 0);
  }

  async getReview(reviewId: string): Promise<CatalogReviewItem | null> {
    const row = this.db
      .prepare('SELECT * FROM catalog_review_queue WHERE review_id = ?')
      .get(reviewId);
    return (row as CatalogReviewItem) ?? null;
  }

  async decideReview(
    reviewId: string,
    status: 'approved' | 'rejected',
    actor: string,
  ): Promise<CatalogReviewItem | null> {
    const now = Date.now();
    this.db
      .prepare(
        'UPDATE catalog_review_queue SET status = ?, decided_by = ?, decided_at = ? WHERE review_id = ?',
      )
      .run(status, actor, now, reviewId);
    return this.getReview(reviewId);
  }

  /* ---------------- 审计 ---------------- */

  async logMerge(entry: {
    logId: string;
    action: string;
    fromId: string;
    toId: string;
    score?: number | null;
    snapshot: string;
    actor: string;
    createdAt: number;
  }): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO catalog_merge_log (log_id, action, from_id, to_id, score, snapshot, actor, created_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(
        entry.logId,
        entry.action,
        entry.fromId,
        entry.toId,
        entry.score ?? null,
        entry.snapshot,
        entry.actor,
        entry.createdAt,
      );
  }

  async getMergeLog(logId: string): Promise<{
    log_id: string;
    action: string;
    from_id: string;
    to_id: string;
    score: number | null;
    snapshot: string;
    actor: string;
    created_at: number;
    undone: number;
  } | null> {
    const row = this.db
      .prepare('SELECT * FROM catalog_merge_log WHERE log_id = ?')
      .get(logId);
    return (row as any) ?? null;
  }

  async listMergeLogs(limit = 50): Promise<
    Array<{
      log_id: string;
      action: string;
      from_id: string;
      to_id: string;
      score: number | null;
      actor: string;
      created_at: number;
      undone: number;
    }>
  > {
    return this.db
      .prepare(
        'SELECT log_id, action, from_id, to_id, score, actor, created_at, undone FROM catalog_merge_log ORDER BY created_at DESC LIMIT ?',
      )
      .all(Math.max(1, Math.min(limit, 200))) as any[];
  }

  async markMergeLogUndone(
    logId: string,
    actor: string,
    ts: number,
  ): Promise<void> {
    this.db
      .prepare(
        'UPDATE catalog_merge_log SET undone = 1, actor = ? WHERE log_id = ?',
      )
      .run(`${actor}(undo@${ts})`, logId);
  }

  /* ---------------- 元信息 ---------------- */

  async getMeta(key: string): Promise<string | null> {
    const row = this.db
      .prepare('SELECT value FROM catalog_meta WHERE key = ?')
      .get(key);
    return row ? String((row as { value: string }).value) : null;
  }

  async setMeta(key: string, value: string): Promise<void> {
    this.db
      .prepare(
        'INSERT INTO catalog_meta (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value);
  }

  /**
   * 集数巡检（CATALOG_DECISIONS §33）：把可从更新备注读出的集数补齐到 profiles.episode_count。
   *
   * 两步：
   *  1) 纯 SQL：已有真实分集组数（episode_group_cnt）的档案直接取最大值；
   *  2) JS 解析备注："共80集"/"更新至20集" 等，取档案备注与各成员备注里的最大值。
   * 用 cluster_id 做游标（keyset 分页）而不是重复扫同一批，未命中的档案不会每次重排在前。
   */
  async auditEpisodeCounts(limit: number): Promise<{ scanned: number; updated: number }> {
    const cap = Math.max(1, Math.min(limit, 5000));
    const CURSOR_KEY = 'episode_audit_cursor';

    // 1) 真实分集组数直接回填（一次 UPDATE，无解析成本）
    const backfill = this.db
      .prepare(
        `UPDATE catalog_profiles SET episode_count =
           (SELECT IFNULL(MAX(episode_group_cnt), 0) FROM catalog_members m
             WHERE m.cluster_id = catalog_profiles.cluster_id AND m.state = 'active')
         WHERE state = 'active' AND episode_count = 0
           AND EXISTS (SELECT 1 FROM catalog_members m
                        WHERE m.cluster_id = catalog_profiles.cluster_id
                          AND m.state = 'active' AND m.episode_group_cnt > 0)`,
      )
      .run();
    let updated = Number(backfill?.changes ?? 0);
    // 2) 备注解析：按游标分批推进
    let cursor = '';
    try {
      const row = this.db
        .prepare('SELECT value FROM catalog_meta WHERE key = ?')
        .get(CURSOR_KEY) as { value: string } | undefined;
      cursor = row ? String(row.value) : '';
    } catch {
      cursor = '';
    }

    const rows = this.db
      .prepare(
        `SELECT p.cluster_id, p.remarks,
                (SELECT GROUP_CONCAT(x, '|') FROM (
                   SELECT remarks AS x FROM catalog_members
                   WHERE cluster_id = p.cluster_id AND state = 'active'
                     AND remarks IS NOT NULL AND remarks <> ''
                   LIMIT 5
                )) AS member_remarks
         FROM catalog_profiles p
         WHERE p.state = 'active' AND p.episode_count = 0 AND p.cluster_id > ?
           AND ((p.remarks IS NOT NULL AND p.remarks <> '')
                OR EXISTS (SELECT 1 FROM catalog_members m
                            WHERE m.cluster_id = p.cluster_id
                              AND m.state = 'active' AND m.remarks IS NOT NULL AND m.remarks <> ''))
         ORDER BY p.cluster_id
         LIMIT ?`,
      )
      .all(cursor, cap) as Array<{
      cluster_id: string;
      remarks: string | null;
      member_remarks: string | null;
    }>;

    const update = this.db.prepare(
      'UPDATE catalog_profiles SET episode_count = ? WHERE cluster_id = ?',
    );
    for (const r of rows) {
      const fromMembers = (r.member_remarks ?? '')
        .split('|')
        .map((s) => parseEpisodeCountFromRemarks(s));
      const best = pickEpisodeCount([
        parseEpisodeCountFromRemarks(r.remarks),
        ...fromMembers,
      ]);
      if (best > 0) {
        update.run(best, r.cluster_id);
        updated++;
      }
    }

    const last = rows.length ? rows[rows.length - 1].cluster_id : '';
    // 本批取满说明还有后续，推进游标；取不满说明扫完全库，重置以便下轮从头再来
    this.setMeta(CURSOR_KEY, rows.length === cap ? last : '');
    return { scanned: rows.length, updated };
  }

  /* ---------------- 成员衰减 ---------------- */

  async decayMembers(
    sourceKey: string,
    now: number,
    staleAfterMs: number,
    deadAfterMs: number,
  ): Promise<{ stale: number; dead: number }> {
    const staleCut = now - staleAfterMs;
    const deadCut = now - deadAfterMs;

    // active 且长期未见 → stale
    const r1 = this.db
      .prepare(
        `UPDATE catalog_members SET state = 'stale'
         WHERE source_key = ? AND state = 'active' AND last_seen_at < ?`,
      )
      .run(sourceKey, staleCut);
    // stale 且更久未见 → dead
    const r2 = this.db
      .prepare(
        `UPDATE catalog_members SET state = 'dead'
         WHERE source_key = ? AND state = 'stale' AND last_seen_at < ?`,
      )
      .run(sourceKey, deadCut);

    // 受影响 cluster 重算 active 计数
    const affected = this.db
      .prepare(
        `SELECT DISTINCT cluster_id FROM catalog_members WHERE source_key = ? AND state IN ('stale','dead')`,
      )
      .all(sourceKey) as Array<{ cluster_id: string }>;
    for (const a of affected) {
      this.updateProfileStatsSync(a.cluster_id, now);
    }
    return { stale: Number(r1.changes ?? 0), dead: Number(r2.changes ?? 0) };
  }

  private updateProfileStatsSync(clusterId: string, ts: number): void {
    this.db
      .prepare(
        `UPDATE catalog_profiles SET
          member_count = (SELECT COUNT(*) FROM catalog_members WHERE cluster_id = ? AND state = 'active'),
          updated_at = ?
         WHERE cluster_id = ?`,
      )
      .run(clusterId, ts, clusterId);
  }

  /* ---------------- 档案检索（只读） ---------------- */

  /**
   * 关键词 → cluster_id 候选集（CATALOG_DECISIONS §30）。
   * 拆成多条可走索引的小查询（前缀用范围写法，中缀 LIKE 依赖覆盖索引），
   * 而不是单条跨列大 OR —— 后者会让优化器放弃索引做全表扫描（实测 3.5~5.5s）。
   * 返回的 id 会被 searchProfiles / searchProfilesFiltered / listProfileFacets 共用。
   */
  private collectKeywordClusters(q: string): string[] {
    // 检索面板会同时请求 /api/catalog/search 与 /api/catalog/facets，
    // 同一关键词的候选解析做短 TTL 缓存，避免重复扫描（§30）。
    // 候选上限与调用方的分页大小无关，因此两个请求可以复用同一份结果。
    const cached = this.keywordClusterCache.get(q);
    if (cached && cached.expireAt > Date.now()) return cached.ids;
    const norm = normalizeTitle(q).normTitle;
    const like = `%${q.replace(/[%_]/g, (c) => `\\${c}`)}%`;
    const limit = KEYWORD_CLUSTER_BUDGET;
    const ids: Set<string> = new Set();
    const collect = (sql: string, ...params: unknown[]) => {
      if (ids.size >= limit) return;
      for (const r of this.db.prepare(sql).all(...params) as Array<{
        cluster_id: string;
      }>) {
        ids.add(r.cluster_id);
        if (ids.size >= limit) break;
      }
    };

    // 第 1 层：等值 + 前缀（范围写法走索引，实测 0~2ms）。前缀不加 state 条件，
    // 加上后优化器会改走 idx_cp_browse 扫全部 active 档案（≈13s）；state 由回表统一过滤。
    const upper = `${norm}\u{10FFFF}`;
    if (norm) {
      collect(
        `SELECT cluster_id FROM catalog_aliases WHERE alias_norm >= ? AND alias_norm < ? LIMIT ?`,
        norm,
        upper,
        limit,
      );
      collect(
        `SELECT cluster_id FROM catalog_title_index WHERE key_value >= ? AND key_value < ? LIMIT ?`,
        norm,
        upper,
        limit,
      );
      collect(
        `SELECT cluster_id FROM catalog_profiles
         WHERE norm_title >= ? AND norm_title < ?
         ORDER BY hit_count DESC LIMIT ?`,
        norm,
        upper,
        limit,
      );
      collect(
        `SELECT cp.cluster_id FROM catalog_cluster_people cp
         JOIN catalog_people pe ON pe.person_id = cp.person_id
         WHERE pe.norm_name = ? LIMIT ?`,
        norm,
        limit,
      );
    }
    // 第 2 层：中缀匹配。即使命中也要全量扫覆盖索引（91k 条 ≈ 400ms/条，合计 ≈2s），
    // 因此只在第 1 层结果不足时才跑——标题检索绝大多数是前缀命中，中缀主要兜住
    // "只记得中间几个字"和演员名这类情况（§30）。
    if (ids.size < KEYWORD_PREFIX_ENOUGH) {
      collect(
        `SELECT cluster_id FROM catalog_profiles WHERE norm_title LIKE ? ESCAPE '\\' LIMIT ?`,
        like,
        limit,
      );
      collect(
        `SELECT cluster_id FROM catalog_profiles WHERE canonical_title LIKE ? ESCAPE '\\' LIMIT ?`,
        like,
        limit,
      );
      collect(
        `SELECT cluster_id FROM catalog_title_index WHERE key_value LIKE ? ESCAPE '\\' LIMIT ?`,
        like,
        limit,
      );
      // 关键词同时匹配人物名（演员/导演）：输入"周星驰"可直接检索其参演作品
      collect(
        `SELECT cp.cluster_id FROM catalog_cluster_people cp
         JOIN catalog_people pe ON pe.person_id = cp.person_id
         WHERE pe.norm_name LIKE ? ESCAPE '\\' LIMIT ?`,
        like,
        limit,
      );
    }
    const result = [...ids];
    if (this.keywordClusterCache.size >= 128) this.keywordClusterCache.clear();
    this.keywordClusterCache.set(q, {
      ids: result,
      expireAt: Date.now() + KEYWORD_CACHE_TTL_MS,
    });
    return result;
  }

  searchProfiles(query: string, limit = 20, offset = 0): CatalogSearchHit[] {
    const q = query.trim();
    if (!q) return [];
    const cap = Math.max(1, Math.min(limit, 50));
    const from = Math.max(0, offset);
    const ids = this.collectKeywordClusters(q);
    if (ids.length === 0) return [];

    const placeholders = ids.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT ${profileHitColumns('catalog_profiles')}
         FROM catalog_profiles
         WHERE state = 'active' AND cluster_id IN (${placeholders})`,
      )
      .all(...ids) as ProfileSearchRow[];

    const hits = this.buildHits(rows);
    hits.sort(
      (a, b) => b.hitCount - a.hitCount || b.memberCount - a.memberCount,
    );
    // 关键词检索的候选集本身有上限（KEYWORD_CLUSTER_BUDGET），
    // 分页直接在内存里切片，保证「加载更多」能继续往后翻（§33）
    return hits.slice(from, from + cap);
  }

  /**
   * 按演员/导演/标签/年份/品类筛选档案（CATALOG_DECISIONS §15）。
   * 所有条件 AND 组合；人物/标签先按 norm 精确定位，未命中则 LIKE 兜底（只取唯一前缀匹配，避免误伤）。
   */
  searchProfilesFiltered(q: ProfileFilterQuery): CatalogSearchHit[] {
    const cap = Math.max(1, Math.min(q.limit ?? 24, 100));
    const offset = Math.max(0, q.offset ?? 0);
    const where: string[] = ["p.state = 'active'"];
    const whereParams: unknown[] = [];

    if (q.kind) {
      where.push('p.kind = ?');
      whereParams.push(q.kind);
    }
    if (q.typeName) {
      where.push('p.type_name = ?');
      whereParams.push(q.typeName);
    }
    if (q.region) {
      where.push('p.region = ?');
      whereParams.push(q.region);
    }
    if (q.language) {
      where.push('p.language = ?');
      whereParams.push(q.language);
    }
    if (q.year && q.year > 0) {
      where.push('p.year = ?');
      whereParams.push(q.year);
    }
    if (q.yearFrom && q.yearFrom > 0) {
      where.push('p.year >= ?');
      whereParams.push(q.yearFrom);
    }
    if (q.yearTo && q.yearTo > 0) {
      where.push('p.year <= ?');
      whereParams.push(q.yearTo);
    }

    const join: string[] = [];
    const joinParams: unknown[] = [];
    const personCond = (name: string, role: string | null): boolean => {
      const norm = normPersonName(name);
      if (!norm) return false;
      const exact = this.db
        .prepare(
          `SELECT cp.cluster_id FROM catalog_cluster_people cp
           JOIN catalog_people pe ON pe.person_id = cp.person_id
           WHERE pe.norm_name = ?${role ? ' AND cp.role = ?' : ''} LIMIT 1`,
        )
        .get(...(role ? [norm, role] : [norm])) as
        | { cluster_id: string }
        | undefined;
      if (exact) {
        join.push(
          `EXISTS (SELECT 1 FROM catalog_cluster_people cp
            JOIN catalog_people pe ON pe.person_id = cp.person_id
            WHERE cp.cluster_id = p.cluster_id AND pe.norm_name = ?${role ? ' AND cp.role = ?' : ''})`,
        );
        joinParams.push(...(role ? [norm, role] : [norm]));
        return true;
      }
      const like = `%${norm.replace(/[%_]/g, (c) => `\\${c}`)}%`;
      join.push(
        `EXISTS (SELECT 1 FROM catalog_cluster_people cp
          JOIN catalog_people pe ON pe.person_id = cp.person_id
          WHERE cp.cluster_id = p.cluster_id AND pe.norm_name LIKE ? ESCAPE '\\'${role ? ' AND cp.role = ?' : ''})`,
      );
      joinParams.push(...(role ? [like, role] : [like]));
      return true;
    };
    if (q.actor) personCond(q.actor, 'actor');
    if (q.director) personCond(q.director, 'director');

    if (q.tag) {
      const norm = normTagName(q.tag);
      if (norm) {
        const exact = this.db
          .prepare(
            `SELECT ct.cluster_id FROM catalog_cluster_tags ct
             JOIN catalog_tags t ON t.tag_id = ct.tag_id
             WHERE t.norm_tag = ? LIMIT 1`,
          )
          .get(norm) as { cluster_id: string } | undefined;
        if (exact) {
          join.push(
            `EXISTS (SELECT 1 FROM catalog_cluster_tags ct
              JOIN catalog_tags t ON t.tag_id = ct.tag_id
              WHERE ct.cluster_id = p.cluster_id AND t.norm_tag = ?)`,
          );
          joinParams.push(norm);
        } else {
          join.push(
            `EXISTS (SELECT 1 FROM catalog_cluster_tags ct
              JOIN catalog_tags t ON t.tag_id = ct.tag_id
              WHERE ct.cluster_id = p.cluster_id AND t.norm_tag LIKE ? ESCAPE '\\')`,
          );
          joinParams.push(`%${norm.replace(/[%_]/g, (c) => `\\${c}`)}%`);
        }
      }
    }

    const kw = (q.query ?? '').trim();
    if (kw) {
      // 关键词先解析成候选 cluster_id（走索引的小查询），再 IN 过滤；
      // 单条跨列大 OR 会让优化器放弃索引全表扫描（§30）
      const ids = this.collectKeywordClusters(kw);
      if (ids.length === 0) return [];
      where.push(`p.cluster_id IN (${ids.map(() => '?').join(',')})`);
      whereParams.push(...ids);
    }

    // 空条件即 browse 模式：按热度返回全库分页

    const sql = `SELECT ${profileHitColumns('p')}
                 FROM catalog_profiles p
                 WHERE ${[...where, ...join].join(' AND ')}
                 ORDER BY p.hit_count DESC, p.member_count DESC, p.updated_at DESC
                 LIMIT ? OFFSET ?`;
    const rows = this.db
      .prepare(sql)
      .all(...whereParams, ...joinParams, cap, offset) as ProfileSearchRow[];
    const hits = this.buildHits(rows);
    hits.sort(
      (a, b) => b.hitCount - a.hitCount || b.memberCount - a.memberCount,
    );
    return hits;
  }

  /**
   * 当前品类（可选关键词）上下文下的可点选筛选项：分类/年份/地区/语言（§19）。
   * 各 facet 独立按热度/计数排序，只统计 active 档案；空值不参与。
   */
  listProfileFacets(
    kind: string,
    query?: string,
  ): {
    typeNames: Array<{ name: string; count: number }>;
    years: Array<{ name: string; count: number }>;
    regions: Array<{ name: string; count: number }>;
    languages: Array<{ name: string; count: number }>;
  } {
    const where: string[] = ["p.state = 'active'"];
    const params: unknown[] = [];
    if (kind) {
      where.push('p.kind = ?');
      params.push(kind);
    }
    const kw = (query ?? '').trim();
    if (kw) {
      // 与检索共用关键词解析：避免 facet 聚合再做一次无索引的全表 LIKE 扫描（§30）
      const ids = this.collectKeywordClusters(kw);
      if (ids.length === 0) {
        return { typeNames: [], years: [], regions: [], languages: [] };
      }
      where.push(`p.cluster_id IN (${ids.map(() => '?').join(',')})`);
      params.push(...ids);
    }
    const base = `FROM catalog_profiles p WHERE ${where.join(' AND ')}`;

    const group = (
      expr: string,
      extra = '',
    ): Array<{ name: string; count: number }> =>
      this.db
        .prepare(
          `SELECT ${expr} AS name, COUNT(*) AS count ${base} ${extra} LIMIT 40`,
        )
        .all(...params) as Array<{ name: string; count: number }>;

    return {
      typeNames: group(
        'p.type_name',
        "AND p.type_name IS NOT NULL AND p.type_name <> '' GROUP BY p.type_name ORDER BY count DESC",
      ),
      years: group(
        'CAST(p.year AS TEXT)',
        'AND p.year IS NOT NULL AND p.year > 0 GROUP BY p.year ORDER BY p.year DESC',
      ),
      regions: group(
        'p.region',
        "AND p.region IS NOT NULL AND p.region <> '' GROUP BY p.region ORDER BY count DESC",
      ),
      languages: group(
        'p.language',
        "AND p.language IS NOT NULL AND p.language <> '' GROUP BY p.language ORDER BY count DESC",
      ),
    };
  }

  /**
   * 某个 kind 下各源侧分类名（type_name）的档案计数（§16 C3）。
   * 用于成人频道等频道页的分类标签行；type_name 为空的档案不计数。
   */
  listKindTypeNames(kind: string): Array<{ name: string; count: number }> {
    if (!kind) return [];
    const rows = this.db
      .prepare(
        `SELECT p.type_name AS name, COUNT(*) AS count
         FROM catalog_profiles p
         WHERE p.state = 'active' AND p.kind = ? AND p.type_name IS NOT NULL AND p.type_name <> ''
         GROUP BY p.type_name
         ORDER BY count DESC
         LIMIT 50`,
      )
      .all(kind) as Array<{ name: string; count: number }>;
    return rows;
  }

  private buildHits(rows: ProfileSearchRow[]): CatalogSearchHit[] {
    const memberStmt = this.db.prepare(
      `SELECT source_key, vod_id, raw_title, remarks FROM catalog_members
       WHERE cluster_id = ? AND state = 'active'
       ORDER BY has_ext_id DESC, hit_count DESC LIMIT 50`,
    );
    const hits: CatalogSearchHit[] = [];
    for (const p of rows) {
      const members = memberStmt.all(
        p.cluster_id,
      ) as CatalogSearchHit['members'];
      if (members.length === 0) continue;
      hits.push(toSearchHit(p, members));
    }
    return hits;
  }

  /** 人物名自动补全（按关联档案数排序） */
  listPersonSuggestions(
    prefix: string,
    limit = 10,
  ): Array<{ name: string; count: number }> {
    const p = normPersonName(prefix);
    if (!p) return [];
    const cap = Math.max(1, Math.min(limit, 30));
    const rows = this.db
      .prepare(
        `SELECT pe.name, COUNT(cp.cluster_id) AS count
         FROM catalog_people pe
         JOIN catalog_cluster_people cp ON cp.person_id = pe.person_id
         JOIN catalog_profiles p ON p.cluster_id = cp.cluster_id AND p.state = 'active'
         WHERE pe.norm_name LIKE ? ESCAPE '\\'
         GROUP BY pe.person_id ORDER BY count DESC, pe.name LIMIT ?`,
      )
      .all(`${p.replace(/[%_]/g, (c) => `\\${c}`)}%`, cap) as Array<{
      name: string;
      count: number;
    }>;
    return rows;
  }

  /** 标签自动补全（按关联档案数排序） */
  listTagSuggestions(
    prefix: string,
    limit = 10,
  ): Array<{ name: string; count: number }> {
    const p = normTagName(prefix);
    if (!p) return [];
    const cap = Math.max(1, Math.min(limit, 50));
    const rows = this.db
      .prepare(
        `SELECT t.name, COUNT(ct.cluster_id) AS count
         FROM catalog_tags t
         JOIN catalog_cluster_tags ct ON ct.tag_id = t.tag_id
         JOIN catalog_profiles p ON p.cluster_id = ct.cluster_id AND p.state = 'active'
         WHERE t.norm_tag LIKE ? ESCAPE '\\'
         GROUP BY t.tag_id ORDER BY count DESC, t.name LIMIT ?`,
      )
      .all(`${p.replace(/[%_]/g, (c) => `\\${c}`)}%`, cap) as Array<{
      name: string;
      count: number;
    }>;
    return rows;
  }

  /* ---------------- 用户记录 ---------------- */

  async upsertUserRecord(r: UserMediaRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO user_media_records (
          username, cluster_id, kind, active_source_key, active_vod_id, episode_index,
          play_time, total_time, title, cover, year, total_episodes, remarks, douban_id,
          type, origin, search_title, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(username, cluster_id, kind) DO UPDATE SET
          active_source_key = COALESCE(excluded.active_source_key, user_media_records.active_source_key),
          active_vod_id = COALESCE(excluded.active_vod_id, user_media_records.active_vod_id),
          episode_index = excluded.episode_index,
          play_time = excluded.play_time,
          total_time = excluded.total_time,
          title = excluded.title,
          cover = COALESCE(excluded.cover, user_media_records.cover),
          year = COALESCE(excluded.year, user_media_records.year),
          total_episodes = MAX(excluded.total_episodes, user_media_records.total_episodes),
          remarks = COALESCE(excluded.remarks, user_media_records.remarks),
          douban_id = COALESCE(excluded.douban_id, user_media_records.douban_id),
          type = COALESCE(excluded.type, user_media_records.type),
          origin = COALESCE(excluded.origin, user_media_records.origin),
          search_title = COALESCE(excluded.search_title, user_media_records.search_title),
          updated_at = excluded.updated_at`,
      )
      .run(
        r.username,
        r.cluster_id,
        r.kind,
        r.active_source_key ?? null,
        r.active_vod_id ?? null,
        r.episode_index ?? 0,
        r.play_time ?? 0,
        r.total_time ?? 0,
        r.title,
        r.cover ?? null,
        r.year ?? null,
        r.total_episodes ?? 0,
        r.remarks ?? null,
        r.douban_id ?? null,
        r.type ?? null,
        r.origin ?? null,
        r.search_title ?? null,
        r.created_at,
        r.updated_at,
      );
  }

  async listUserRecords(
    username: string,
    kind: string,
    limit: number,
  ): Promise<UserMediaRecord[]> {
    return this.db
      .prepare(
        'SELECT * FROM user_media_records WHERE username = ? AND kind = ? ORDER BY updated_at DESC LIMIT ?',
      )
      .all(username, kind, limit) as UserMediaRecord[];
  }

  async getUserRecord(
    username: string,
    clusterId: string,
    kind: string,
  ): Promise<UserMediaRecord | null> {
    const row = this.db
      .prepare(
        'SELECT * FROM user_media_records WHERE username = ? AND cluster_id = ? AND kind = ?',
      )
      .get(username, clusterId, kind);
    return (row as UserMediaRecord) ?? null;
  }

  async deleteUserRecord(
    username: string,
    clusterId: string,
    kind: string,
  ): Promise<void> {
    this.db
      .prepare(
        'DELETE FROM user_media_records WHERE username = ? AND cluster_id = ? AND kind = ?',
      )
      .run(username, clusterId, kind);
  }

  async mapRecordKey(
    oldKey: string,
    clusterId: string,
    resolved: boolean,
  ): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO catalog_record_map (old_key, cluster_id, resolved, created_at)
         VALUES (?,?,?,?) ON CONFLICT(old_key) DO UPDATE SET
           cluster_id = excluded.cluster_id, resolved = excluded.resolved`,
      )
      .run(oldKey, clusterId, resolved ? 1 : 0, Date.now());
  }

  async lookupRecordKey(
    oldKey: string,
  ): Promise<{ cluster_id: string; resolved: number } | null> {
    const row = this.db
      .prepare(
        'SELECT cluster_id, resolved FROM catalog_record_map WHERE old_key = ?',
      )
      .get(oldKey);
    return (row as { cluster_id: string; resolved: number }) ?? null;
  }

  /* ---------------- 统计 ---------------- */

  async stats(): Promise<CatalogStats> {
    const count = (sql: string) =>
      Number((this.db.prepare(sql).get() as { c: number })?.c ?? 0);
    const normMeta = await this.getMeta('norm_version');
    const built = await this.getMeta('built_at');
    return {
      enabled: true,
      dbType: this.dialect,
      cacheType: 'unknown',
      profiles: count(
        "SELECT COUNT(*) AS c FROM catalog_profiles WHERE state = 'active'",
      ),
      members: count(
        "SELECT COUNT(*) AS c FROM catalog_members WHERE state = 'active'",
      ),
      externalIds: count('SELECT COUNT(*) AS c FROM catalog_external_ids'),
      aliases: count('SELECT COUNT(*) AS c FROM catalog_aliases'),
      pendingReviews: count(
        "SELECT COUNT(*) AS c FROM catalog_review_queue WHERE status = 'pending'",
      ),
      people: count('SELECT COUNT(*) AS c FROM catalog_people'),
      tags: count('SELECT COUNT(*) AS c FROM catalog_tags'),
      sources: this.db
        .prepare('SELECT * FROM catalog_source_state')
        .all() as CatalogSourceState[],
      normVersion: normMeta ? Number.parseInt(normMeta, 10) : normVersion(),
      builtAt: built ? Number.parseInt(built, 10) : undefined,
    };
  }

  async close(): Promise<void> {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      /* ignore */
    }
  }

  /** 测试辅助：数据库文件路径 */
  get path(): string {
    return this.dbPath;
  }
}
