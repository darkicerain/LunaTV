/* eslint-disable no-console */
/**
 * 主存储拆分配置（用户决策 2026-11：元数据存关系数据库，只有缓存数据存 KV 数据库）
 *
 * - 元数据：METADATA_DB_TYPE = sqlite | postgres | mysql（默认 sqlite）
 *   - sqlite 路径：METADATA_DB_PATH（默认 data/lunatv.db，与目录 data/catalog.db 分文件、同目录）
 *   - postgres/mysql 连接串：METADATA_DB_URL（驱动未实现前会报错，见 CATALOG_DECISIONS 1.1 同源约束）
 * - 缓存：CACHE_DB_TYPE = redis | kvrocks | upstash | none（默认 none）
 *   - 连接串：CACHE_DB_URL；upstash 令牌：CACHE_DB_TOKEN
 *
 * 兼容模式：未设置 METADATA_DB_TYPE 时，沿用旧的单体 NEXT_PUBLIC_STORAGE_TYPE
 * （localstorage/redis/upstash/kvrocks/sqlite），行为与历史版本完全一致。
 * 设置 METADATA_DB_TYPE 后进入"拆分模式"：元数据走关系库，IStorage 的
 * getCache/setCache/deleteCache/clearExpiredCache 及 calendar/invite 等 KV 直连
 * 通路走 CACHE_DB_TYPE。
 *
 * NEXT_PUBLIC_STORAGE_TYPE 仍保留两个用途（见 CATALOG_DECISIONS.md 第 10 节）：
 * 1) 旧部署的单体模式开关；2) 客户端 RUNTIME_CONFIG 的存储模式标记
 * （非 'localstorage' 即表示走服务端存储 API）。
 */

import path from 'path';

export type MetadataDbType = 'sqlite' | 'postgres' | 'mysql';
export type CacheDbType = 'redis' | 'kvrocks' | 'upstash' | 'none';

export interface StorageConfig {
  /** true = 拆分模式（METADATA_DB_TYPE 显式设置）；false = 旧单体模式 */
  split: boolean;
  metadataType: MetadataDbType | 'kv' | 'localstorage';
  metadataPath: string;
  metadataUrl: string;
  /** 服务端缓存通路类型（拆分模式取 CACHE_DB_TYPE；旧模式与主存储一致） */
  cacheType: CacheDbType | 'localstorage';
  cacheUrl: string;
  cacheToken: string;
  /** 旧 NEXT_PUBLIC_STORAGE_TYPE 的原始值（客户端标记、legacy 分支用） */
  legacyStorageType: string;
}

function normalizeMetadataType(raw: string | undefined): MetadataDbType | null {
  const v = raw?.trim().toLowerCase();
  if (v === 'sqlite') return 'sqlite';
  if (v === 'postgres' || v === 'postgresql') return 'postgres';
  if (v === 'mysql') return 'mysql';
  return null; // 未显式设置 → 旧模式
}

function normalizeCacheType(raw: string | undefined): CacheDbType | null {
  const v = raw?.trim().toLowerCase();
  if (v === 'redis') return 'redis';
  if (v === 'kvrocks') return 'kvrocks';
  if (v === 'upstash') return 'upstash';
  if (v === 'none') return 'none';
  return null;
}

let cached: StorageConfig | null = null;

export function getStorageConfig(): StorageConfig {
  if (cached) return cached;

  const legacy = (process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage')
    .trim()
    .toLowerCase();
  const metadataType = normalizeMetadataType(process.env.METADATA_DB_TYPE);

  if (!metadataType) {
    // 旧单体模式：元数据与缓存同一存储（历史行为）
    let cacheType: CacheDbType | 'localstorage';
    let metaKind: StorageConfig['metadataType'];
    if (legacy === 'redis' || legacy === 'kvrocks' || legacy === 'upstash') {
      cacheType = legacy as CacheDbType;
      metaKind = 'kv';
    } else if (legacy === 'sqlite') {
      cacheType = 'none'; // 缓存走 SqliteStorage 自带 cache 表
      metaKind = 'sqlite';
    } else {
      cacheType = 'localstorage';
      metaKind = 'localstorage';
    }
    cached = {
      split: false,
      metadataType: metaKind,
      metadataPath: '',
      metadataUrl: '',
      cacheType,
      cacheUrl: '',
      cacheToken: '',
      legacyStorageType: legacy
    };
    return cached;
  }

  // 拆分模式
  const cacheType = normalizeCacheType(process.env.CACHE_DB_TYPE) ?? 'none';
  const cacheUrl = process.env.CACHE_DB_URL || '';
  // 既有驱动（video-cache 等直连通路）从 KVROCKS_URL / REDIS_URL 读连接串，
  // 把新配置的 CACHE_DB_URL 映射过去，保证所有 KV 通路一致。
  if (cacheUrl && cacheType === 'kvrocks') process.env.KVROCKS_URL = cacheUrl;
  if (cacheUrl && cacheType === 'redis') process.env.REDIS_URL = cacheUrl;
  const metadataPath =
    process.env.METADATA_DB_PATH ||
    path.join(process.env.INIT_CWD || process.cwd(), 'data', 'lunatv.db');

  cached = {
    split: true,
    metadataType,
    metadataPath,
    metadataUrl: process.env.METADATA_DB_URL || '',
    cacheType,
    cacheUrl,
    cacheToken: process.env.CACHE_DB_TOKEN || '',
    legacyStorageType: legacy
  };
  return cached;
}

/**
 * 服务端缓存通路类型（calendar-cache、database-cache、video-proxy 等据此判断）。
 * 拆分模式未配置 CACHE_DB_TYPE 时，缓存表在元数据库内（sqlite 模式），据此报告 'sqlite'。
 */
export function getServerCacheType(): CacheDbType | 'localstorage' | 'sqlite' {
  const cfg = getStorageConfig();
  if (cfg.split && cfg.cacheType === 'none' && cfg.metadataType === 'sqlite') {
    return 'sqlite';
  }
  return cfg.cacheType;
}

/** 测试/热重载用：清空配置缓存 */
export function resetStorageConfigCache(): void {
  cached = null;
}
