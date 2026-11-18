/**
 * 播放直链三层缓存的读写门面（CATALOG_DESIGN.md §3.5）
 * L2 = KV cat:play:<cluster>:<source>:<vod>，7 天 TTL，播放失败即时失效。
 */

import { getCatalogCache } from './cache';
import { CAT_KEYS } from './cache/index';
import { getCatalogConfig } from './config';
import { getCatalogStore } from './db';
import type { CachedPlayLinks } from './types';

export interface PlayLinkHit {
  links: string[];
  episodeTitles?: string[];
  /** 完整详情对象（/api/detail 返回体），存在时可跳过上游详情请求 */
  detail?: unknown;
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
  return {
    links: entry.links,
    episodeTitles: entry.episodeTitles,
    detail: entry.detail,
    cachedAt: entry.cachedAt
  };
}

/** L2 写入（旁路，播放详情成功后调用）。可携带完整详情对象，供 /api/detail 直读跳过上游。 */
export async function cachePlayLinks(args: {
  clusterId: string;
  sourceKey: string;
  vodId: string;
  links: string[];
  episodeTitles?: string[];
  detail?: unknown;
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
    detail: args.detail,
    ttlSeconds: cfg.ttlSeconds
  });
}

/**
 * 直链优先读取（§6 查询路径 / §6.5 换源加速）：
 * 由 (source, vodId) 反查 cluster → 读 cat:play，命中且带 detail 时返回完整详情对象。
 * 未命中或目录关闭返回 null（调用方走原有回源逻辑）。
 */
export async function getCachedDetail<T = unknown>(
  sourceKey: string,
  vodId: string
): Promise<T | null> {
  const store = getCatalogStore();
  if (!store) return null;
  try {
    const member = await store.getMember(sourceKey, vodId);
    if (!member) return null;
    const hit = await getCachedPlayLinks(member.cluster_id, sourceKey, vodId);
    if (hit?.detail) return hit.detail as T;
    return null;
  } catch {
    return null;
  }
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
