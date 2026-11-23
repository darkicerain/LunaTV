/* eslint-disable no-console */
import { NextRequest, NextResponse } from 'next/server';

import { getCacheTime } from '@/lib/config';
import {
  getDbQueryCount,
  recordRequest,
  resetDbQueryCount,
} from '@/lib/performance-monitor';
import { mapWireItem } from '@/lib/shortdrama-categories';
import { getShortBindingsBySource } from '@/lib/shortdrama-sources';
import { DEFAULT_USER_AGENT } from '@/lib/user-agent';

// 强制动态路由，禁用所有缓存
export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';

/**
 * 短剧搜索接口（决策 §29）
 *
 * 各源自己的 short 分类 type_id 集合来自后台分类映射，过滤时只用该源自己的 id，
 * 不再各处硬编码关键词表。
 */
async function searchFromSource(
  api: string,
  typeIds: Set<number>,
  query: string,
  page: number,
  size: number,
  sourceKey: string,
) {
  const url = `${api}?ac=detail&wd=${encodeURIComponent(query)}&pg=${page}`;
  const response = await fetch(url, {
    headers: { 'User-Agent': DEFAULT_USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);

  const data = await response.json();
  const items = (data.list || [])
    .filter((item: any) => typeIds.has(Number(item.type_id)))
    .slice(0, size)
    .map((item: any) => mapWireItem(item, sourceKey));

  return {
    list: items,
    hasMore: Number(data.page ?? 1) < Number(data.pagecount ?? 1),
  };
}

export async function GET(request: NextRequest) {
  const startTime = Date.now();
  const startMemory = process.memoryUsage().heapUsed;
  resetDbQueryCount();

  const record = (statusCode: number) =>
    recordRequest({
      timestamp: startTime,
      method: 'GET',
      path: '/api/shortdrama/search',
      statusCode,
      duration: Date.now() - startTime,
      memoryUsed: (process.memoryUsage().heapUsed - startMemory) / 1024 / 1024,
      dbQueries: getDbQueryCount(),
      requestSize: 0,
      responseSize: 0,
    });

  try {
    const { searchParams } = request.nextUrl;
    const query = searchParams.get('query');
    const page = searchParams.get('page');
    const size = searchParams.get('size');

    if (!query) {
      record(400);
      return NextResponse.json(
        { error: '缺少必要参数: query' },
        { status: 400 },
      );
    }

    const pageNum = page ? parseInt(page) : 1;
    const pageSize = size ? parseInt(size) : 20;

    if (
      !Number.isFinite(pageNum) ||
      !Number.isFinite(pageSize) ||
      pageNum < 1 ||
      pageSize < 1
    ) {
      record(400);
      return NextResponse.json({ error: '参数格式错误' }, { status: 400 });
    }

    const sources = await getShortBindingsBySource();
    const results = await Promise.allSettled(
      sources.map((s) =>
        searchFromSource(s.api, s.typeIds, query, pageNum, pageSize, s.key),
      ),
    );

    const allItems = [];
    let hasMore = false;
    for (const r of results) {
      if (r.status === 'fulfilled') {
        allItems.push(...r.value.list);
        hasMore = hasMore || r.value.hasMore;
      }
    }

    const byName = new Map(allItems.map((item) => [item.name, item]));
    const list = Array.from(byName.values())
      .sort(
        (a, b) =>
          new Date(b.update_time).getTime() - new Date(a.update_time).getTime(),
      )
      .slice(0, pageSize);

    const cacheTime = await getCacheTime();
    const response = NextResponse.json({ list, hasMore });
    response.headers.set(
      'Cache-Control',
      `public, max-age=${cacheTime}, s-maxage=${cacheTime}`,
    );
    response.headers.set('CDN-Cache-Control', `public, s-maxage=${cacheTime}`);
    response.headers.set(
      'Vercel-CDN-Cache-Control',
      `public, s-maxage=${cacheTime}`,
    );
    response.headers.set('Vary', 'Accept-Encoding, User-Agent');

    record(200);
    return response;
  } catch (error) {
    console.error('[ShortDrama] 搜索短剧失败:', error);
    record(500);
    return NextResponse.json({ error: '服务器内部错误' }, { status: 500 });
  }
}
