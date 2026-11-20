/**
 * 目录检索结果 → 统一 SearchResult 协议转换。
 * 供 /api/catalog/search 与 /api/search(/ws) 共用，保证前端聚合逻辑兼容。
 */

import type { SearchResult } from '@/lib/types';

import type { CatalogSearchHit } from './types';

export function catalogHitsToSearchResults(hits: CatalogSearchHit[]): SearchResult[] {
  const results: SearchResult[] = [];
  const seen = new Set<string>();
  type CatalogExtra = {
    cluster_id: string;
    catalog_member_count: number;
    /** 目录展示字段：评分/更新时间/地区（前端展示用） */
    catalog_meta: {
      doubanScore: number | null;
      tmdbScore: number | null;
      updatedAt: number | null;
      region: string | null;
    };
  };
  for (const h of hits) {
    for (const m of h.members) {
      const key = `${m.source_key}|${m.vod_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const extra: CatalogExtra = {
        cluster_id: h.clusterId,
        catalog_member_count: h.memberCount,
        catalog_meta: {
          doubanScore: h.doubanScore ?? null,
          tmdbScore: h.tmdbScore ?? null,
          updatedAt: h.updatedAt ?? null,
          region: h.region ?? null
        }
      };
      results.push({
        id: m.vod_id,
        title: h.title,
        poster: h.poster ?? '',
        episodes: [],
        episodes_titles: [],
        source: m.source_key,
        source_name: m.source_key,
        year: h.year ? String(h.year) : '',
        type_name: h.typeName ?? undefined,
        class: h.kind || undefined,
        remarks: m.remarks || undefined,
        douban_id:
          h.primaryExtType === 'douban' && h.primaryExtId
            ? Number(h.primaryExtId) || undefined
            : undefined,
        ...extra
      } as SearchResult);
    }
  }
  return results;
}
