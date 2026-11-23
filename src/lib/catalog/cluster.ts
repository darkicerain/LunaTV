/* eslint-disable no-console */
/**
 * 换源/档案查询服务（CATALOG_DESIGN.md §6.2 / §6.5 第 1 步"换源加速"）
 * 播放页用 (source, vodId) 反查 cluster → 取该 cluster 的其它源成员（跨源去重结果），
 * 并对每个成员优先读直链缓存，未命中可选回源。
 */

import type { ApiSite } from '@/lib/config';
import { getDetailFromApi } from '@/lib/downstream';
import type { SearchResult } from '@/lib/types';

import { getCatalogStore } from './db';
import { cachePlayLinks,getCachedPlayLinks } from './links';
import type { CatalogMember } from './types';

export interface ClusterSourceItem {
  sourceKey: string;
  vodId: string;
  title: string;
  year: string;
  remarks?: string | null;
  episodeCount: number;
  /** 直链缓存是否命中（命中可直接播放，无需回源） */
  cached: boolean;
  /** 命中的直链（仅当 cached=true 且带 ?links=1 时返回） */
  links?: string[];
  episodeTitles?: string[];
  lastSeenAt: number;
  missStreak: number;
  state: string;
}

/** 由 (sourceKey, vodId) 反查 clusterId */
export async function clusterIdForMember(
  sourceKey: string,
  vodId: string
): Promise<string | null> {
  const store = getCatalogStore();
  if (!store) return null;
  const member = await store.getMember(sourceKey, vodId);
  return member?.cluster_id ?? null;
}

/**
 * 列出某 cluster 的全部可用成员（换源面板数据）。
 * @param links 是否附带直链缓存内容
 */
export async function listClusterSources(
  clusterId: string,
  opts: { links?: boolean } = {}
): Promise<ClusterSourceItem[]> {
  const store = getCatalogStore();
  if (!store || !clusterId) return [];
  const members: CatalogMember[] = await store.listMembers(clusterId);
  // raw_year 已从 members 精简掉（§33）：年份统一取档案值
  const profile = await store.getProfile(clusterId);
  const profileYear = profile?.year ?? 0;

  const out: ClusterSourceItem[] = [];
  for (const m of members) {
    const hit = await getCachedPlayLinks(clusterId, m.source_key, m.vod_id);
    const item: ClusterSourceItem = {
      sourceKey: m.source_key,
      vodId: m.vod_id,
      title: m.raw_title,
      // raw_year 已从 members 移除（§33）：换源面板改用档案年份
      year: String(profileYear || ''),
      remarks: m.remarks,
      episodeCount: m.episode_group_cnt,
      cached: !!hit,
      lastSeenAt: m.last_seen_at,
      missStreak: m.miss_streak,
      state: m.state
    };
    if (hit && opts.links) {
      item.links = hit.links;
      item.episodeTitles = hit.episodeTitles;
    }
    out.push(item);
  }
  return out;
}

/**
 * 换源回源：对指定 cluster 成员拉取详情并回填直链缓存。
 * 返回 SearchResult（可直接用于播放页），失败返回 null。
 */
export async function fetchAndCacheMemberDetail(
  clusterId: string,
  apiSite: ApiSite,
  vodId: string
): Promise<SearchResult | null> {
  try {
    const detail = await getDetailFromApi(apiSite, vodId);
    if (detail?.episodes?.length) {
      await cachePlayLinks({
        clusterId,
        sourceKey: apiSite.key,
        vodId,
        links: detail.episodes,
        episodeTitles: detail.episodes_titles
      });
    }
    return detail;
  } catch (err) {
    console.error('[catalog] fetch member detail failed:', (err as Error)?.message ?? err);
    return null;
  }
}
