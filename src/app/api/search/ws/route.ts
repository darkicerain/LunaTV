/* eslint-disable @typescript-eslint/no-explicit-any,no-console */

import { NextRequest, NextResponse } from 'next/server';

import { getCatalogStore } from '@/lib/catalog/db';
import { catalogHitsToSearchResults } from '@/lib/catalog/search-results';
import { getConfig } from '@/lib/config';
import { yellowWords } from '@/lib/yellow';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  // 免登录观看：游客可搜索
  const { searchParams } = new URL(request.url);
  const query = searchParams.get('q');

  if (!query) {
    return new Response(
      JSON.stringify({ error: '搜索关键词不能为空' }),
      {
        status: 400,
        headers: {
          'Content-Type': 'application/json',
        },
      }
    );
  }

  const config = await getConfig();

  // 优先查本地目录索引：命中则以单个伪源事件直接返回，不再回源各视频源 API。
  const catalogStore = getCatalogStore();
  if (catalogStore) {
    let catalogResults: any[] = [];
    try {
      catalogResults = catalogHitsToSearchResults(catalogStore.searchProfiles(query, 50));
    } catch {
      catalogResults = [];
    }
    if (!config.SiteConfig.DisableYellowFilter) {
      catalogResults = catalogResults.filter((result) => {
        const typeName = result.type_name || '';
        return !yellowWords.some((word: string) => typeName.includes(word));
      });
    }
    if (catalogResults.length > 0) {
      const events = [
        { type: 'start', query, totalSources: 1, timestamp: Date.now() },
        {
          type: 'source_result',
          source: 'catalog',
          sourceName: '本地目录',
          results: catalogResults,
          timestamp: Date.now(),
        },
        {
          type: 'complete',
          totalResults: catalogResults.length,
          completedSources: 1,
          timestamp: Date.now(),
        },
      ];
      const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
      return new Response(body, {
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }
  }

  // 搜索只走本地目录索引，不回源各视频源 API（用户决策，见 CATALOG_DECISIONS）
  const events = [
    { type: 'start', query, totalSources: 0, timestamp: Date.now() },
    { type: 'complete', totalResults: 0, completedSources: 0, timestamp: Date.now() },
  ];
  const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
  return new Response(body, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
