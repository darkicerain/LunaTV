/**
 * Catalog 两套配置（CATALOG_DESIGN.md §3.7，2026-11 修订）
 * - 元数据配置：CATALOG_DB_TYPE = sqlite | postgres | mysql（默认 sqlite；无磁盘环境必须配云数据库，决策 1.1）
 * - 缓存配置：CATALOG_CACHE_TYPE = redis | kvrocks | upstash（必须显式配置 + CATALOG_CACHE_URL，决策 1.2）
 * 目录是项目的组成部分，不存在"整体不开启"（决策 9.1）：元数据可用即启用；
 * 缓存未配置时仅直链/详情缓存降级关闭。
 * 不再从 NEXT_PUBLIC_STORAGE_TYPE / KVROCKS_URL / REDIS_URL 推断（决策 1.2：与主存储彻底拆分）。
 */

import path from 'path';

export type CatalogDbType = 'sqlite' | 'postgres' | 'mysql';
export type CatalogCacheType = 'redis' | 'kvrocks' | 'upstash' | 'none';

/** 默认 TTL：7 天（§11.3 定稿） */
export const DEFAULT_CATALOG_TTL_SECONDS = 604800;
/** 归一化算法版本，写入 profile.norm_version / catalog_meta */
export const NORM_VERSION = 1;

/**
 * 判重规则版本（CATALOG_DECISIONS §21）：v2 去掉评分项，加入地区/语言一致性，
 * 并重排各信号权重。写入审核队列 evidence，便于后台对比规则变化前后的判定。
 */
export const DEDUP_RULES_VERSION = 2;

function envFlag(name: string, def: boolean): boolean {
  const v = process.env[name]?.trim().toLowerCase();
  if (!v) return def;
  return !['0', 'false', 'no', 'off'].includes(v);
}

function envInt(name: string, def: number): number {
  const v = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(v) && v > 0 ? v : def;
}

function normalizeDbType(raw: string | undefined): CatalogDbType {
  const v = raw?.trim().toLowerCase();
  if (v === 'postgres' || v === 'postgresql') return 'postgres';
  if (v === 'mysql') return 'mysql';
  // 默认自托管 SQLite（§11.3 决策 1）。无磁盘平台（Vercel 等）必须显式配置云数据库（决策 1.1）
  return 'sqlite';
}

function normalizeCacheType(raw: string | undefined): CatalogCacheType {
  // 必须显式配置（决策 1.2：与主存储拆分，不再继承 NEXT_PUBLIC_STORAGE_TYPE）
  const v = raw?.trim().toLowerCase();
  if (v === 'redis') return 'redis';
  if (v === 'kvrocks') return 'kvrocks';
  if (v === 'upstash') return 'upstash';
  return 'none';
}

export interface CatalogConfig {
  /** 元数据层可用即启用（决策 9.1，无总开关） */
  enabled: boolean;
  dbType: CatalogDbType;
  dbPath: string;
  /** postgres/mysql 连接串（CATALOG_DB_URL） */
  dbUrl: string;
  cacheType: CatalogCacheType;
  /** redis/kvrocks/upstash 连接串（CATALOG_CACHE_URL） */
  cacheUrl: string;
  upstashToken?: string;
  ttlSeconds: number;
  /** 用户播放/收藏记录是否切换到本地 cluster_id（§4.2 灰度开关） */
  userRecordsLocalId: boolean;
  /** 同步不设上限（§11.3 决策 3） */
  syncNoLimit: boolean;
}

let cached: CatalogConfig | null = null;

export function getCatalogConfig(): CatalogConfig {
  if (cached) return cached;

  const cacheType = normalizeCacheType(process.env.CATALOG_CACHE_TYPE);
  const dbType = normalizeDbType(process.env.CATALOG_DB_TYPE);

  const cacheUrl = process.env.CATALOG_CACHE_URL || '';
  const upstashToken = process.env.CATALOG_CACHE_TOKEN || '';
  const dbUrl = process.env.CATALOG_DB_URL || '';

  const cacheUsable =
    cacheType === 'none' ? false : cacheType === 'upstash' ? !!(cacheUrl && upstashToken) : !!cacheUrl;

  const dbPath =
    process.env.CATALOG_DB_PATH ||
    path.join(process.env.INIT_CWD || process.cwd(), 'data', 'catalog.db');

  const dbUsable = dbType === 'sqlite' ? true : !!dbUrl;

  cached = {
    enabled: dbUsable,
    dbType,
    dbPath: dbPath.endsWith('.db') ? dbPath : `${dbPath}/catalog.db`,
    dbUrl,
    cacheType: cacheUsable ? cacheType : 'none',
    cacheUrl,
    upstashToken,
    ttlSeconds: envInt('CATALOG_CACHE_TTL_SECONDS', DEFAULT_CATALOG_TTL_SECONDS),
    userRecordsLocalId: envFlag('CATALOG_USER_RECORDS_LOCAL_ID', false),
    syncNoLimit: envFlag('CATALOG_SYNC_NO_LIMIT', true)
  };
  return cached;
}

/** 测试/热重载用：清空配置缓存 */
export function resetCatalogConfigCache(): void {
  cached = null;
}
