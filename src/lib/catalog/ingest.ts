/* eslint-disable no-console */
/**
 * 沉淀入口：把 SearchResult / detail 数据旁路写入目录（CATALOG_DESIGN.md §5 Tier A）。
 * 所有函数都必须是"永不抛错"的 fire-and-forget 辅助，避免影响前台播放/搜索主链路。
 */

import { generateStorageKey } from '@/lib/db';
import type { SearchResult } from '@/lib/types';

import { getCatalogStore } from './db';
import type { IngestCandidate } from './types';

export function candidateFromSearchResult(r: SearchResult): IngestCandidate | null {
  if (!r?.id || !r?.source || !r?.title) return null;
  return {
    sourceKey: r.source,
    vodId: `${r.id}`,
    title: r.title,
    year: r.year,
    typeName: r.type_name,
    remarks: r.remarks,
    poster: r.poster,
    doubanId: r.douban_id && r.douban_id !== 0 ? r.douban_id : undefined,
    tmdbId: r.metadata?.tmdb_id || undefined,
    episodeGroupCount: Array.isArray(r.episodes) ? r.episodes.length : 0
  };
}

/** 单条沉淀；返回 clusterId 或 null（目录关闭/失败） */
export async function ingestSearchResult(r: SearchResult): Promise<string | null> {
  const store = getCatalogStore();
  if (!store) return null;
  const c = candidateFromSearchResult(r);
  if (!c) return null;
  try {
    const res = await store.ingest(c);
    return res.clusterId || null;
  } catch (err) {
    console.error('[catalog] ingest failed:', (err as Error)?.message ?? err);
    return null;
  }
}

/** 批量沉淀（搜索结果旁路）。fire-and-forget 由调用方决定。 */
export async function ingestSearchResults(results: SearchResult[]): Promise<void> {
  const store = getCatalogStore();
  if (!store || !results?.length) return;
  try {
    for (const r of results) {
      const c = candidateFromSearchResult(r);
      if (c) await store.ingest(c);
    }
  } catch (err) {
    console.error('[catalog] batch ingest failed:', (err as Error)?.message ?? err);
  }
}

/**
 * 详情旁路：沉淀元数据 + 写直链缓存（/api/detail 成功后调用，fire-and-forget）。
 */
export async function ingestDetailResult(result: SearchResult | any): Promise<void> {
  const store = getCatalogStore();
  if (!store || !result?.id || !result?.source || !result?.title) return;
  try {
    const c = candidateFromSearchResult(result);
    if (!c) return;
    const res = await store.ingest(c);
    if (res.clusterId && Array.isArray(result.episodes) && result.episodes.length > 0) {
      const { cachePlayLinks } = await import('./links');
      await cachePlayLinks({
        clusterId: res.clusterId,
        sourceKey: c.sourceKey,
        vodId: c.vodId,
        links: result.episodes,
        episodeTitles: Array.isArray(result.episodes_titles) ? result.episodes_titles : undefined,
        // 存完整详情对象，后续 /api/detail 命中可跳过一次上游请求
        detail: result
      });
    }
  } catch (err) {
    console.error('[catalog] detail ingest failed:', (err as Error)?.message ?? err);
  }
}

/**
 * 用户行为旁路（收藏/播放记录/提醒写入时）：沉淀目录元数据 + 记录旧 key→cluster 映射。
 * 不写 user_media_records（那是 P6 灰度开关下的双写），只做"关联预热"。
 * fire-and-forget。
 */
export async function ingestRecordBypass(args: {
  sourceKey: string;
  vodId: string;
  title: string;
  year?: string;
  cover?: string;
  remarks?: string;
  doubanId?: number | string;
  type?: string;
}): Promise<string | null> {
  const store = getCatalogStore();
  if (!store || !args.sourceKey || !args.vodId || !args.title) return null;
  try {
    const res = await store.ingest({
      sourceKey: args.sourceKey,
      vodId: args.vodId,
      title: args.title,
      year: args.year,
      poster: args.cover,
      remarks: args.remarks,
      doubanId: args.doubanId,
      typeName: args.type
    });
    if (res.clusterId) {
      await store.mapRecordKey(
        generateStorageKey(args.sourceKey, args.vodId),
        res.clusterId,
        true
      );
    }
    return res.clusterId || null;
  } catch (err) {
    console.error('[catalog] record bypass failed:', (err as Error)?.message ?? err);
    return null;
  }
}

/** 查旧 key（<source>+<vodId>）对应的 cluster（用户记录本地 ID 化用） */
export async function clusterIdForStorageKey(
  sourceKey: string,
  vodId: string
): Promise<string | null> {
  const store = getCatalogStore();
  if (!store) return null;
  try {
    const member = await store.getMember(sourceKey, vodId);
    if (member) return member.cluster_id;
    const mapped = await store.lookupRecordKey(generateStorageKey(sourceKey, vodId));
    return mapped && mapped.resolved === 1 ? mapped.cluster_id : null;
  } catch (err) {
    console.error('[catalog] cluster lookup failed:', (err as Error)?.message ?? err);
    return null;
  }
}
