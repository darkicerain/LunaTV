/* eslint-disable no-console, @typescript-eslint/no-explicit-any */
/**
 * KV 缓存后端工厂（用户决策 2026-11：缓存数据存 KV 数据库）
 *
 * 返回一个"仅用作缓存通路"的 IStorage 实例（复用既有 Redis/KVRocks/Upstash 驱动，
 * 其 getCache/setCache/deleteCache/clearExpiredCache 带 cache: 前缀实现）。
 * 元数据仍由关系库（SqliteStorage 等）负责，见 hybrid-storage.ts。
 * 返回 null 表示无 KV 缓存通路（none / 旧 localstorage 模式）。
 */

import { getStorageConfig } from './storage-config';
import { KvrocksStorage } from './kvrocks.db';
import { RedisStorage } from './redis.db';
import { UpstashRedisStorage } from './upstash.db';
import type { IStorage } from './types';

let cacheBackend: IStorage | null | undefined;

export function createCacheBackend(): IStorage | null {
  if (cacheBackend !== undefined) return cacheBackend;

  const cfg = getStorageConfig();
  if (!cfg.split) {
    // 旧单体模式：缓存与元数据同一存储，不需要独立通路
    cacheBackend = null;
    return cacheBackend;
  }

  // 注意：CACHE_DB_URL → KVROCKS_URL/REDIS_URL 的映射已在 storage-config 完成，
  // video-cache 等直连通路因此无需改动即可复用同一 KV 实例。
  switch (cfg.cacheType) {
    case 'redis':
      cacheBackend = new RedisStorage();
      break;
    case 'kvrocks':
      cacheBackend = new KvrocksStorage();
      break;
    case 'upstash':
      cacheBackend = new UpstashRedisStorage();
      break;
    default:
      console.warn('[storage] 未配置 CACHE_DB_TYPE，通用缓存通路关闭');
      cacheBackend = null;
  }
  return cacheBackend;
}

/** 测试用：重置单例 */
export function resetCacheBackendForTest(): void {
  cacheBackend = undefined;
}
