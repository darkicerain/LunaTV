/**
 * 目录检索结果 → 统一 SearchResult 协议转换。
 * 供 /api/catalog/search 与 /api/search(/ws) 共用，保证前端聚合逻辑兼容。
 */

import type { SearchResult } from '@/lib/types';

import type { CatalogSearchHit } from './types';

export function catalogHitsToSearchResults(hits: CatalogSearchHit[]): SearchResult[] {
  const results: SearchResult[] = [];
  const seen = new Set<string>();
  for (const h of hits) {
    for (const m of h.members) {
      const key = `${m.source_key}|${m.vod_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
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
        // @ts-expect-error 目录元数据扩展字段（前端可选使用）
        cluster_id: h.clusterId,
        catalog_member_count: h.memberCount,
      });
    }
  }
  return results;
}
