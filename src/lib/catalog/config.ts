/**
 * Catalog 两套配置（CATALOG_DESIGN.md §3.7）
 * - 元数据配置：CATALOG_DB_TYPE = sqlite | postgres | mysql | none
 * - 缓存配置：CATALOG_CACHE_TYPE = redis | kvrocks | upstash | none
 * 任一未配置/为 none 时，对应能力关闭；两者都关闭则整个目录功能关闭。
 */

import path from 'path';

export type CatalogDbType = 'sqlite' | 'postgres' | 'mysql' | 'none';
export type CatalogCacheType = 'redis' | 'kvrocks' | 'upstash' | 'none';

/** 默认 TTL：7 天（§11.3 定稿） */
export const DEFAULT_CATALOG_TTL_SECONDS = 604800;
/** 单个缓存值上限：256KB（§3.5） */
export const CATALOG_MAX_VALUE_BYTES = 256 * 1024;
/** 归一化算法版本，写入 profile.norm_version / catalog_meta */
export const NORM_VERSION = 1;

function envFlag(name: string, def: boolean): boolean {
  const v = process.env[name]?.trim().toLowerCase();
  if (!v) return def;
  return !['0', 'false', 'no', 'off'].includes(v);
}

function envInt(name: string, def: number): number {
  const v = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(v) && v > 0 ? v : def;
}

function normalizeDbType(raw: string | undefined, cacheType: CatalogCacheType): CatalogDbType {
  const v = raw?.trim().toLowerCase();
  if (v === 'postgres' || v === 'postgresql') return 'postgres';
  if (v === 'mysql') return 'mysql';
  if (v === 'none') return 'none';
  if (v === 'sqlite') return 'sqlite';
  // 未显式配置：KV 可用时默认 SQLite（自托管，§11.3 决策 1）；纯 KV 部署（upstash/无 KV）默认关闭
  if (cacheType === 'redis' || cacheType === 'kvrocks') return 'sqlite';
  return 'none';
}

function normalizeCacheType(raw: string | undefined): CatalogCacheType {
  const v = raw?.trim().toLowerCase();
  if (v === 'redis') return 'redis';
  if (v === 'kvrocks') return 'kvrocks';
  if (v === 'upstash') return 'upstash';
  if (v === 'none') return 'none';
  if (v) return 'none';
  // 未显式配置：沿用主存储中的 KV 后端（同步读取环境变量，避免依赖异步 getConfig）
  const storage = (
    process.env.NEXT_PUBLIC_STORAGE_TYPE ??
    process.env.STORAGE_TYPE ??
    ''
  ).trim().toLowerCase();
  if (storage === 'redis' || storage === 'kvrocks' || storage === 'upstash') {
    return storage as CatalogCacheType;
  }
  return 'none';
}

export interface CatalogConfig {
  enabled: boolean;
  dbType: CatalogDbType;
  dbPath: string;
  cacheType: CatalogCacheType;
  /** redis/kvrocks 连接串 */
  cacheUrl: string;
  upstashUrl?: string;
  upstashToken?: string;
  ttlSeconds: number;
  /** 用户播放/收藏记录是否切换到本地 cluster_id（§4.2 灰度开关） */
  userRecordsLocalId: boolean;
  /** 同步不设上限（§11.3 决策 3） */
  syncNoLimit: boolean;
  maxValueBytes: number;
}

let cached: CatalogConfig | null = null;

export function getCatalogConfig(): CatalogConfig {
  if (cached) return cached;

  const cacheType = normalizeCacheType(process.env.CATALOG_CACHE_TYPE);
  const dbType = normalizeDbType(process.env.CATALOG_DB_TYPE, cacheType);

  const cacheUrl =
    process.env.CATALOG_CACHE_URL ||
    (cacheType === 'kvrocks'
      ? process.env.KVROCKS_URL || ''
      : cacheType === 'redis'
        ? process.env.REDIS_URL || ''
        : '');

  const upstashUrl =
    process.env.CATALOG_CACHE_URL || process.env.UPSTASH_REDIS_REST_URL || '';
  const upstashToken =
    process.env.CATALOG_CACHE_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';

  const cacheUsable =
    cacheType === 'none' ? false : cacheType === 'upstash' ? !!(upstashUrl && upstashToken) : !!cacheUrl;

  const dbPath =
    process.env.CATALOG_DB_PATH ||
    path.join(process.env.INIT_CWD || process.cwd(), 'data', 'catalog.db');

  const dbUsable = dbType !== 'none';
  const enabledFlag = envFlag('CATALOG_ENABLED', true);

  const enabled = enabledFlag && dbUsable && cacheUsable;

  cached = {
    enabled,
    dbType: dbUsable ? dbType : 'none',
    dbPath: dbPath.endsWith('.db') ? dbPath : `${dbPath}/catalog.db`,
    cacheType: cacheUsable ? cacheType : 'none',
    cacheUrl,
    upstashUrl,
    upstashToken,
    ttlSeconds: envInt('CATALOG_CACHE_TTL_SECONDS', DEFAULT_CATALOG_TTL_SECONDS),
    userRecordsLocalId: envFlag('CATALOG_USER_RECORDS_LOCAL_ID', false),
    syncNoLimit: envFlag('CATALOG_SYNC_NO_LIMIT', true),
    maxValueBytes: CATALOG_MAX_VALUE_BYTES
  };
  return cached;
}

/** 测试/热重载用：清空配置缓存 */
export function resetCatalogConfigCache(): void {
  cached = null;
}
