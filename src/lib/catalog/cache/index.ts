/**
 * ICatalogCache：目录 KV 缓存抽象（CATALOG_DESIGN.md §3.5 / §3.7）
 * key 前缀统一 cat:，TTL 默认 7 天，单值上限 256KB。
 */

import { type ICatalogCacheBackend,RedisCatalogCache } from './redis';
import { getCatalogConfig } from '../config';
import type { CachedPlayLinks } from '../types';

export type ICatalogCache = ICatalogCacheBackend;

export const CAT_KEYS = {
  play: (clusterId: string, sourceKey: string, vodId: string) =>
    `cat:play:${clusterId}:${sourceKey}:${vodId}`,
  query: (queryId: string) => `cat:q:${queryId}`,
  blacklist: (sourceKey: string) => `cat:bl:${sourceKey}`,
  syncLock: (sourceKey: string) => `cat:sync:lock:${sourceKey}`,
  syncProgress: (sourceKey: string) => `cat:sync:progress:${sourceKey}`
} as const;

let instance: ICatalogCache | null | undefined;

export function getCatalogCache(): ICatalogCache | null {
  if (instance !== undefined) return instance;
  const cfg = getCatalogConfig();
  if (!cfg.enabled || cfg.cacheType === 'none') {
    instance = null;
    return instance;
  }
  if (cfg.cacheType === 'upstash') {
    instance = null; // Upstash REST 驱动在 P4 前不启用（见 IMPLEMENTATION_DECISIONS.md）
    return instance;
  }
  instance = new RedisCatalogCache(cfg);
  return instance;
}

export function resetCatalogCacheForTest(): void {
  instance = undefined;
}

export type { CachedPlayLinks };
