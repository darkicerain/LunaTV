/**
 * 目录检索结果 → 统一 SearchResult 协议转换。
 * 供 /api/catalog/search 与 /api/search(/ws) 共用，保证前端聚合逻辑兼容。
 */

import type { SearchResult } from '@/lib/types';

import type { CatalogSearchHit } from './types';

type CatalogExtra = {
  cluster_id: string;
  catalog_member_count: number;
  /** 目录展示字段：评分/更新时间/地区/集数/人物（前端展示用） */
  catalog_meta: {
    doubanScore: number | null;
    tmdbScore: number | null;
    updatedAt: number | null;
    region: string | null;
    /** 展示用集数（§33），0 表示未知 */
    episodeCount: number;
    /** 人物行：导演在前，其次主演（前端卡片展示） */
    people: string | null;
  };
};

/** 兼容旧聚合行为：每个档案按成员（视频源）展开成多条结果 */
export function catalogHitsToSearchResults(hits: CatalogSearchHit[]): SearchResult[] {
  const results: SearchResult[] = [];
  const seen = new Set<string>();
  for (const h of hits) {
    for (const m of h.members) {
      const key = `${m.source_key}|${m.vod_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push(toSearchResult(h, m));
    }
  }
  return results;
}

/**
 * 以 profile 为主：每个档案只返回一条结果（取最优成员，members 已按
 * has_ext_id/hit_count 排序）。/api/catalog/search 使用，避免同一作品
 * 按多源重复返回（并保证 limit/offset 分页按档案计数）。
 */
export function catalogHitsToProfileResults(hits: CatalogSearchHit[]): SearchResult[] {
  const results: SearchResult[] = [];
  for (const h of hits) {
    const m = h.members[0];
    if (!m) continue;
    results.push(toSearchResult(h, m));
  }
  return results;
}

function toSearchResult(h: CatalogSearchHit, m: CatalogSearchHit['members'][number]): SearchResult {
  const extra: CatalogExtra = {
    cluster_id: h.clusterId,
    catalog_member_count: h.memberCount,
    catalog_meta: {
      doubanScore: h.doubanScore ?? null,
      tmdbScore: h.tmdbScore ?? null,
      updatedAt: h.updatedAt ?? null,
      region: h.region ?? null,
      episodeCount: h.episodeCount ?? 0,
      people: h.people ?? null
    }
  };
  return {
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
  } as SearchResult;
}
