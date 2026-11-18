 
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
import type { CatalogSearchHit } from '@/lib/catalog/types';
import { getAvailableApiSites, getCacheTime } from '@/lib/config';
import { searchFromApi } from '@/lib/downstream';
import type { SearchResult } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Mode = 'catalog' | 'mixed' | 'live';

export async function GET(request: NextRequest) {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo?.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const q = (searchParams.get('q') || searchParams.get('query') || '').trim();
  if (!q) return NextResponse.json({ error: '缺少查询词' }, { status: 400 });
  const modeRaw = searchParams.get('mode');
  const mode: Mode =
    modeRaw === 'catalog' || modeRaw === 'live' ? modeRaw : 'mixed';
  const limit = Math.min(Math.max(Number(searchParams.get('limit')) || 20, 1), 50);

  const store = getCatalogStore();

  // 1) 目录结果 → 转成 SearchResult（每个 cluster 取最优成员）
  const catalogResults: SearchResult[] = [];
  const seen = new Set<string>();
  if (store && mode !== 'live') {
    let hits: CatalogSearchHit[] = [];
    try {
      hits = store.searchProfiles(q, limit);
    } catch {
      hits = [];
    }
    for (const h of hits) {
      for (const m of h.members) {
        const key = `${m.source_key}|${m.vod_id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        catalogResults.push({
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
          remarks: m.remarks ?? undefined,
          douban_id:
            h.primaryExtType === 'douban' && h.primaryExtId
              ? Number(h.primaryExtId) || undefined
              : undefined,
          // @ts-expect-error 目录元数据扩展字段（前端可选使用）
          cluster_id: h.clusterId,
          catalog_member_count: h.memberCount
        });
      }
    }
  }

  // 2) live 回源
  let liveResults: SearchResult[] = [];
  if (mode !== 'catalog') {
    const apiSites = await getAvailableApiSites(authInfo.username);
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
