/* eslint-disable no-console */
/**
 * ICatalogStore：目录元数据访问抽象（CATALOG_DESIGN.md §3.7 / §8 P1）
 * 按 CATALOG_DB_TYPE 选择驱动实现；不支持 SQL 的环境返回 null（功能关闭）。
 */

import { SqliteCatalogStore } from './sqlite';
import { getCatalogConfig } from '../config';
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
  ProfileFilterQuery,
  ResolveDecision,
  UserMediaRecord
} from '../types';

export interface CandidateQuery {
  normTitle?: string;
  alias?: string;
  prefix3?: string;
  seasonToken?: string;
  limit?: number;
}

export interface IMCatalogStoreApi {
  readonly dialect: string;

  /* ---------- 档案 / 成员 ---------- */
  getProfile(clusterId: string): Promise<CatalogProfile | null>;
  findProfileByExtId(type: string, value: string): Promise<CatalogProfile | null>;
  findCandidates(q: CandidateQuery): Promise<CatalogProfile[]>;
  upsertProfile(p: CatalogProfile): Promise<void>;
  incrementProfileHit(clusterId: string, ts: number): Promise<void>;
  updateProfileStats(clusterId: string, ts: number): Promise<void>;
  /** 集数巡检（§33）：从备注/分集组数补齐 profiles.episode_count */
  auditEpisodeCounts(limit: number): Promise<{ scanned: number; updated: number }>;

  getMember(sourceKey: string, vodId: string): Promise<CatalogMember | null>;
  listMembers(clusterId: string): Promise<CatalogMember[]>;
  upsertMember(m: CatalogMember): Promise<void>;

  /* ---------- 外部 ID / 别名 / 标题索引 ---------- */
  getExtId(type: string, value: string): Promise<CatalogExternalId | null>;
  addExtId(e: CatalogExternalId): Promise<void>;
  listExtIds(clusterId: string): Promise<CatalogExternalId[]>;

  addAlias(aliasNorm: string, clusterId: string, aliasType: string): Promise<void>;
  findClustersByAlias(aliasNorm: string): Promise<string[]>;
  addTitleIndex(keyType: string, keyValue: string, clusterId: string): Promise<void>;
  findClustersByKey(keyType: string, keyValue: string): Promise<string[]>;

  /* ---------- 判重 / 沉淀（L0-L5，实现见驱动） ---------- */
  resolve(c: IngestCandidate): Promise<ResolveDecision>;
  ingest(c: IngestCandidate): Promise<IngestResult>;

  /**
   * 可选：把一批写入包进单个事务（同步按页批量提交用，CATALOG_DECISIONS §27）。
   * 驱动不支持时调用方按逐条 autocommit 处理。
   */
  runInTransaction?<T>(fn: () => Promise<T>): Promise<T>;

  /**
   * 写入外部元数据（豆瓣/TMDB）并按优先级仲裁：仅当来源可信度不低于现存来源时才覆盖。
   * 返回 true 表示已写入。见 CATALOG_DESIGN.md §4.6。
   */
  applyEnrichedMeta(
    clusterId: string,
    meta: {
      canonicalTitle?: string;
      poster?: string;
      year?: number;
      typeName?: string;
      actors?: string[];
      directors?: string[];
      genres?: string[];
    },
    metaSource: 'douban' | 'tmdb',
    ts: number
  ): Promise<boolean>;

  /* ---------- 人物 / 标签（CATALOG_DECISIONS §15） ---------- */
  /** 幂等写入档案的演职人员与标签；按 norm 去重，低优先级来源不覆盖高优先级 */
  linkPeopleAndTags(
    clusterId: string,
    people: { actors?: string[]; directors?: string[] },
    tags: string[],
    source: 'douban' | 'tmdb' | 'cms',
    ts: number
  ): Promise<void>;
  findPersonId(normName: string): Promise<string | null>;
  listClusterPeople(clusterId: string): Promise<Array<{ name: string; role: string }>>;
  listClusterTags(clusterId: string): Promise<string[]>;

  /* ---------- 重跑分类（reclassify.ts） ---------- */
  listProfilesForReclassify(
    after: string,
    limit: number
  ): Array<{
    cluster_id: string;
    kind: string;
    type_name: string | null;
    type_id: string | null;
    source_key: string | null;
    meta_rank: number;
  }>;
  setProfileKind(clusterId: string, kind: string, ts: number): Promise<void>;

  /** 列出缺少外部元数据的档案（供批量充实任务使用） */
  listProfilesNeedingMeta(
    limit: number,
    onlyMissingPoster: boolean,
    kinds?: string[]
  ): Promise<CatalogProfile[]>;

  /**
   * 列出没有指定类型外部 ID 的活跃档案（供豆瓣/TMDB 搜索匹配任务使用）。
   * kinds 在 SQL 层过滤品类，避免配额被 short/adult 档案挤占；
   * skipTried 为 true 时跳过已尝试过匹配的档案，使全量扫描能持续推进（§23）。
   */
  listProfilesWithoutExtId(
    idType: string,
    limit: number,
    kinds?: string[],
    skipTried?: boolean
  ): Promise<CatalogProfile[]>;

  /** 记录一次外部 ID 匹配 / 元数据充实的尝试时间，供对应查询在冷却期内跳过（§23） */
  markAttempt(clusterIds: string[], column: 'match' | 'meta', ts: number): Promise<void>;

  /** 升级档案的主外部 ID（douban 优先），见 CATALOG_DESIGN.md §4.6 */
  promotePrimaryExt(clusterId: string, extType: string, extValue: string): Promise<void>;

  /* ---------- 档案状态变更（合并/拆分用） ---------- */
  setProfileState(clusterId: string, state: string, ts: number): Promise<void>;
  moveMember(sourceKey: string, vodId: string, toClusterId: string, ts: number): Promise<void>;
  recomputeMemberCounts(clusterIds: string[], ts: number): Promise<void>;

  /* ---------- 同步水位 ---------- */
  getSourceState(sourceKey: string): Promise<CatalogSourceState | null>;
  saveSourceState(s: CatalogSourceState): Promise<void>;

  /* ---------- 审核队列 ---------- */
  enqueueReview(r: CatalogReviewItem): Promise<void>;
  listReviews(status: string, limit: number, offset: number): Promise<CatalogReviewItem[]>;
  countReviews(status: string): Promise<number>;
  getReview(reviewId: string): Promise<CatalogReviewItem | null>;
  decideReview(
    reviewId: string,
    status: 'approved' | 'rejected',
    actor: string
  ): Promise<CatalogReviewItem | null>;

  /* ---------- 审计 ---------- */
  getMergeLog(
    logId: string
  ): Promise<{
    log_id: string;
    action: string;
    from_id: string;
    to_id: string;
    score: number | null;
    snapshot: string;
    actor: string;
    created_at: number;
    undone: number;
  } | null>;
  listMergeLogs(limit?: number): Promise<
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
  >;
  markMergeLogUndone(logId: string, actor: string, ts: number): Promise<void>;

  logMerge(entry: {
    logId: string;
    action: string;
    fromId: string;
    toId: string;
    score?: number | null;
    snapshot: string;
    actor: string;
    createdAt: number;
  }): Promise<void>;

  /* ---------- 元信息 ---------- */
  getMeta(key: string): Promise<string | null>;
  setMeta(key: string, value: string): Promise<void>;

  /* ---------- 用户记录（本地 ID 形态） ---------- */
  upsertUserRecord(r: UserMediaRecord): Promise<void>;
  listUserRecords(username: string, kind: string, limit: number): Promise<UserMediaRecord[]>;
  getUserRecord(
    username: string,
    clusterId: string,
    kind: string
  ): Promise<UserMediaRecord | null>;
  deleteUserRecord(username: string, clusterId: string, kind: string): Promise<void>;

  mapRecordKey(oldKey: string, clusterId: string, resolved: boolean): Promise<void>;
  lookupRecordKey(oldKey: string): Promise<{ cluster_id: string; resolved: number } | null>;

  /* ---------- 档案检索（只读） ---------- */
  searchProfiles(query: string, limit?: number, offset?: number): CatalogSearchHit[];
  searchProfilesFiltered(q: ProfileFilterQuery): CatalogSearchHit[];
  /** 某个 kind 下各源侧分类（type_name）的档案计数（成人频道分类标签行，§16 C3） */
  listKindTypeNames(kind: string): Array<{ name: string; count: number }>;
  /** 当前品类/关键词上下文下的可点选筛选项：分类/年份/地区/语言（§19） */
  listProfileFacets(
    kind: string,
    query?: string
  ): {
    typeNames: Array<{ name: string; count: number }>;
    years: Array<{ name: string; count: number }>;
    regions: Array<{ name: string; count: number }>;
    languages: Array<{ name: string; count: number }>;
  };
  listPersonSuggestions(prefix: string, limit?: number): Array<{ name: string; count: number }>;
  listTagSuggestions(prefix: string, limit?: number): Array<{ name: string; count: number }>;

  /* ---------- 成员衰减（P4） ---------- */
  decayMembers(
    sourceKey: string,
    now: number,
    staleAfterMs: number,
    deadAfterMs: number
  ): Promise<{ stale: number; dead: number }>;

  /* ---------- 统计 ---------- */
  stats(): Promise<CatalogStats>;

  close(): Promise<void>;
}

let instance: IMCatalogStoreApi | null | undefined;

export function getCatalogStore(): IMCatalogStoreApi | null {
  if (instance !== undefined) return instance;
  const cfg = getCatalogConfig();
  if (!cfg.enabled) {
    instance = null;
    return instance;
  }
  if (cfg.dbType === 'sqlite') {
    instance = new SqliteCatalogStore(cfg.dbPath);
    return instance;
  }
  // postgres / mysql 驱动尚未实现（决策 1.1 要求无磁盘环境必须配云数据库；驱动落地见 CATALOG_DECISIONS 1.1）
  console.warn(
    `[catalog] CATALOG_DB_TYPE=${cfg.dbType} 尚无驱动实现，目录功能临时关闭`
  );
  instance = null;
  return instance;
}

/** 测试注入：让 merge.ts 等服务代码使用指定 store */
export function setCatalogStoreForTest(store: IMCatalogStoreApi | null): void {
  instance = store;
}

export function resetCatalogStoreForTest(): void {
  instance = undefined;
}
