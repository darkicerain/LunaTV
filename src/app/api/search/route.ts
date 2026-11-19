/* eslint-disable no-console */

import { NextRequest, NextResponse } from 'next/server';

import { getCatalogStore } from '@/lib/catalog/db';
import { catalogHitsToSearchResults } from '@/lib/catalog/search-results';
import { getCacheTime, getConfig } from '@/lib/config';
import { getDbQueryCount, recordRequest, resetDbQueryCount } from '@/lib/performance-monitor';
import {
  buildResolutionFilterFromSearchParams,
  filterSearchResultsByResolution,
} from '@/lib/video-quality';
import type { SearchResult } from '@/lib/types';
import { yellowWords } from '@/lib/yellow';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const startTime = Date.now();
  const startMemory = process.memoryUsage().heapUsed;
  resetDbQueryCount();

  const { searchParams } = new URL(request.url);
  const query = searchParams.get('q');
  const resolutionFilter = buildResolutionFilterFromSearchParams(searchParams);

  if (!query) {
    const cacheTime = await getCacheTime();
    const successResponse = { results: [] };
    const responseSize = Buffer.byteLength(JSON.stringify(successResponse), 'utf8');

    recordRequest({
      timestamp: startTime,
      method: 'GET',
      path: '/api/search',
      statusCode: 200,
      duration: Date.now() - startTime,
      memoryUsed: (process.memoryUsage().heapUsed - startMemory) / 1024 / 1024,
      dbQueries: getDbQueryCount(),
      requestSize: 0,
      responseSize,
      filter: 'empty-query',
    });

    return NextResponse.json(
      successResponse,
      {
        headers: {
          'Cache-Control': `public, max-age=${cacheTime}, s-maxage=${cacheTime}`,
          'CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
          'Vercel-CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
          'Netlify-Vary': 'query',
        },
      }
    );
  }

  const config = await getConfig();

  // 优先查本地目录索引（已去重的档案+成员）。命中即直接返回，不再请求各视频源 API。
  const catalogStore = getCatalogStore();
  if (catalogStore) {
    let catalogResults: SearchResult[] = [];
    try {
      catalogResults = catalogHitsToSearchResults(catalogStore.searchProfiles(query, 50));
    } catch {
      catalogResults = [];
    }
    if (catalogResults.length > 0) {
      if (!config.SiteConfig.DisableYellowFilter) {
        catalogResults = catalogResults.filter((result) => {
          const typeName = result.type_name || '';
          return !yellowWords.some((word: string) => typeName.includes(word));
        });
      }
      catalogResults = filterSearchResultsByResolution(catalogResults, resolutionFilter);
      const cacheTime = await getCacheTime();
      const successResponse = { results: catalogResults, source: 'catalog' };
      recordRequest({
        timestamp: startTime,
        method: 'GET',
        path: '/api/search',
        statusCode: 200,
        duration: Date.now() - startTime,
        memoryUsed: (process.memoryUsage().heapUsed - startMemory) / 1024 / 1024,
        dbQueries: getDbQueryCount(),
        requestSize: 0,
        responseSize: Buffer.byteLength(JSON.stringify(successResponse), 'utf8'),
        filter: `query:${query}`,
      });
      return NextResponse.json(successResponse, {
        headers: { 'Cache-Control': `public, max-age=${Math.min(cacheTime, 60)}` },
      });
    }
  }

  // 搜索只走本地目录索引，不回源各视频源 API（用户决策，见 CATALOG_DECISIONS）
  const emptyResponse = { results: [], source: 'catalog' as const };
  recordRequest({
    timestamp: startTime,
    method: 'GET',
    path: '/api/search',
    statusCode: 200,
    duration: Date.now() - startTime,
    memoryUsed: (process.memoryUsage().heapUsed - startMemory) / 1024 / 1024,
    dbQueries: getDbQueryCount(),
    requestSize: 0,
    responseSize: Buffer.byteLength(JSON.stringify(emptyResponse), 'utf8'),
    filter: `query:${query}`,
  });

  return NextResponse.json(emptyResponse, { status: 200 });
}
