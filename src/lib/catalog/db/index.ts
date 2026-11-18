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

  getMember(sourceKey: string, vodId: string): Promise<CatalogMember | null>;
  listMembers(clusterId: string): Promise<CatalogMember[]>;
  upsertMember(m: CatalogMember): Promise<void>;

  /* ---------- 外部 ID / 别名 / 标题索引 ---------- */
  getExtId(type: string, value: string): Promise<CatalogExternalId | null>;
  addExtId(e: CatalogExternalId): Promise<void>;

  addAlias(aliasNorm: string, clusterId: string, aliasType: string): Promise<void>;
  findClustersByAlias(aliasNorm: string): Promise<string[]>;
  addTitleIndex(keyType: string, keyValue: string, clusterId: string): Promise<void>;
  findClustersByKey(keyType: string, keyValue: string): Promise<string[]>;

  /* ---------- 判重 / 沉淀（L0-L5，实现见驱动） ---------- */
  resolve(c: IngestCandidate): Promise<ResolveDecision>;
  ingest(c: IngestCandidate): Promise<IngestResult>;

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
  searchProfiles(query: string, limit?: number): CatalogSearchHit[];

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
  if (!cfg.enabled || cfg.dbType === 'none') {
    instance = null;
    return instance;
  }
  if (cfg.dbType === 'sqlite') {
    instance = new SqliteCatalogStore(cfg.dbPath);
    return instance;
  }
  // postgres / mysql 驱动在 P4 之前不启用（见 IMPLEMENTATION_DECISIONS.md）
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
