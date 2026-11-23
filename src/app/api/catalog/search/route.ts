 
/**
 * GET /api/catalog/search?q=&mode=catalog|mixed|live&limit=
 * 目录检索（CATALOG_DESIGN.md §6.2 混合模式）：
 *   - catalog：只查本地目录（去重后的档案+成员），最快
 *   - mixed  ：目录结果优先，并回源补齐 live（默认）
 *   - live   ：只回源（等价于 /api/search，同时旁路沉淀目录）
 * 返回统一 SearchResult[]，前端可与现有搜索结果直接合并。
 */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getCatalogStore } from '@/lib/catalog/db';
import { ingestSearchResults } from '@/lib/catalog/ingest';
import { catalogHitsToProfileResults } from '@/lib/catalog/search-results';
import type { CatalogSearchHit } from '@/lib/catalog/types';
import { getAvailableApiSites, getCacheTime } from '@/lib/config';
import { searchFromApi } from '@/lib/downstream';
import type { SearchResult } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Mode = 'catalog' | 'mixed' | 'live';

export async function GET(request: NextRequest) {
  // 免登录观看：游客可检索本地目录
  const authInfo = getAuthInfoFromCookie(request);

  const { searchParams } = new URL(request.url);
  const q = (searchParams.get('q') || searchParams.get('query') || '').trim();
  const modeRaw = searchParams.get('mode');
  let mode: Mode =
    modeRaw === 'catalog' || modeRaw === 'live' ? modeRaw : 'mixed';
  const limit = Math.min(Math.max(Number(searchParams.get('limit')) || 20, 1), 50);
  const offset = Math.max(0, Number(searchParams.get('offset')) || 0);

  // 筛选参数（CATALOG_DECISIONS §15）：任一存在时走筛选检索
  const filters = {
    kind: searchParams.get('kind') || undefined,
    typeName: searchParams.get('type_name') || undefined,
    actor: searchParams.get('actor') || undefined,
    director: searchParams.get('director') || undefined,
    tag: searchParams.get('tag') || undefined,
    region: searchParams.get('region') || undefined,
    language: searchParams.get('language') || undefined,
    year: Number(searchParams.get('year')) || undefined,
    yearFrom: Number(searchParams.get('year_from')) || undefined,
    yearTo: Number(searchParams.get('year_to')) || undefined
  };
  const hasFilter = Boolean(
    filters.kind || filters.typeName || filters.actor || filters.director || filters.tag ||
      filters.region || filters.language ||
      filters.year || filters.yearFrom || filters.yearTo
  );
  // 空关键词且无筛选条件：browse 模式，按热度分页浏览全库（只走本地目录，不回源）
  const isBrowse = !q && !hasFilter;
  if (isBrowse) mode = 'catalog';

  const store = getCatalogStore();

  // 1) 目录结果 → 转成 SearchResult（以 profile 为主，每个档案只出一条，取最优成员）
  let catalogResults: SearchResult[] = [];
  const seen = new Set<string>();
  if (store && mode !== 'live') {
    let hits: CatalogSearchHit[] = [];
    try {
      // 关键词检索也支持 offset：前端「加载更多」依赖它继续翻页（§33）
      hits =
        hasFilter || isBrowse
          ? store.searchProfilesFiltered({ query: q, ...filters, limit, offset })
          : store.searchProfiles(q, limit, offset);
    } catch {
      hits = [];
    }
    catalogResults = catalogHitsToProfileResults(hits);
    for (const r of catalogResults) seen.add(`${r.source}|${r.id}`);
  }
  // 带筛选时只走本地目录（演员/标签/年份筛选无法回源）
  if (hasFilter) mode = 'catalog';

  // 2) live 回源
  let liveResults: SearchResult[] = [];
  if (mode !== 'catalog') {
    const apiSites = await getAvailableApiSites(authInfo?.username);
    const settled = await Promise.allSettled(
      apiSites.map(async (site) => {
        try {
          return await searchFromApi(site, q);
        } catch {
          return [];
        }
      })
    );
    liveResults = settled
      .filter((r) => r.status === 'fulfilled')
      .flatMap((r) => (r as PromiseFulfilledResult<SearchResult[]>).value ?? []);
    // 旁路沉淀，不阻塞
    void ingestSearchResults(liveResults);
  }

  // 3) 合并：目录结果在前（已去重），live 按 (source,id) 去重补齐
  const merged: SearchResult[] = [];
  for (const r of catalogResults) {
    seen.add(`${r.source}|${r.id}`);
    merged.push(r);
  }
  for (const r of liveResults) {
    const key = `${r.source}|${r.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(r);
  }

  const cacheTime = await getCacheTime();
  return NextResponse.json(
    {
      results: merged.slice(0, limit * 3),
      catalogCount: catalogResults.length,
      liveCount: liveResults.length,
      mode,
      enabled: !!store
    },
    {
      headers: {
        'Cache-Control': `public, max-age=${Math.min(cacheTime, 60)}, s-maxage=${Math.min(cacheTime, 60)}`,
        'Netlify-Vary': 'query'
      }
    }
  );
}
