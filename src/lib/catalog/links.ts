/**
 * 播放直链三层缓存的读写门面（CATALOG_DESIGN.md §3.5）
 * L2 = KV cat:play:<cluster>:<source>:<vod>，7 天 TTL，播放失败即时失效。
 */

import { getCatalogCache } from './cache';
import { CAT_KEYS } from './cache/index';
import { getCatalogConfig } from './config';
import type { CachedPlayLinks } from './types';

export interface PlayLinkHit {
  links: string[];
  episodeTitles?: string[];
  cachedAt: number;
}

/** L2 读取 */
export async function getCachedPlayLinks(
  clusterId: string,
  sourceKey: string,
  vodId: string
): Promise<PlayLinkHit | null> {
  const cache = getCatalogCache();
  if (!cache || !clusterId) return null;
  const entry: CachedPlayLinks | null = await cache.getPlayLinks(clusterId, sourceKey, vodId);
  if (!entry) return null;
  return { links: entry.links, episodeTitles: entry.episodeTitles, cachedAt: entry.cachedAt };
}

/** L2 写入（旁路，播放详情成功后调用） */
export async function cachePlayLinks(args: {
  clusterId: string;
  sourceKey: string;
  vodId: string;
  links: string[];
  episodeTitles?: string[];
}): Promise<boolean> {
  const cfg = getCatalogConfig();
  if (!cfg.enabled || !cfg.cacheUrl || cfg.cacheType === 'none') return false;
  const cache = getCatalogCache();
  if (!cache || !args.clusterId || args.links.length === 0) return false;
  return cache.setPlayLinks({
    clusterId: args.clusterId,
    sourceKey: args.sourceKey,
    vodId: args.vodId,
    links: args.links,
    episodeTitles: args.episodeTitles,
    ttlSeconds: cfg.ttlSeconds
  });
}

/** 播放失败/坏链：立即失效 */
export async function invalidatePlayLinks(
  clusterId: string,
  sourceKey: string,
  vodId: string
): Promise<void> {
  const cache = getCatalogCache();
  if (!cache) return;
  await cache.del(CAT_KEYS.play(clusterId, sourceKey, vodId));
}

/** 某源整体故障时按前缀批量失效（尽力而为） */
export async function invalidateSourceLinks(
  clusterId: string,
  sourceKey: string
): Promise<number> {
  const cache = getCatalogCache();
  if (!cache) return 0;
  const keys = await cache.scan(`cat:play:${clusterId}:${sourceKey}:`);
  for (const k of keys) await cache.del(k);
  return keys.length;
}
