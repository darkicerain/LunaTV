/* eslint-disable no-console */
import { NextRequest, NextResponse } from 'next/server';

import { getCacheTime } from '@/lib/config';
import {
  getDbQueryCount,
  recordRequest,
  resetDbQueryCount,
} from '@/lib/performance-monitor';
import { getShortDramaPage } from '@/lib/shortdrama-sources';

// 强制动态路由，禁用所有缓存
export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';

/**
 * 短剧列表接口（决策 §29）
 *
 * 入参是**规范分类名**（category），不再是一个 type_id。
 * 服务端按分类名找到它在每个源自己的 type_id，只把 id 发给对应的源，
 * 因此不会再把别的源的综艺/动漫/伦理片混进来。
 */
export async function GET(request: NextRequest) {
  const startTime = Date.now();
  const startMemory = process.memoryUsage().heapUsed;
  resetDbQueryCount();

  const record = (statusCode: number, filter?: string) =>
    recordRequest({
      timestamp: startTime,
      method: 'GET',
      path: '/api/shortdrama/list',
      statusCode,
      duration: Date.now() - startTime,
      memoryUsed: (process.memoryUsage().heapUsed - startMemory) / 1024 / 1024,
      dbQueries: getDbQueryCount(),
      requestSize: 0,
      responseSize: 0,
      filter,
    });

  try {
    const { searchParams } = request.nextUrl;
    // 兼容旧参数名 categoryId
    const rawCategory =
      searchParams.get('category') ?? searchParams.get('categoryId');
    const page = searchParams.get('page');
    const size = searchParams.get('size');

    if (!rawCategory) {
      record(400);
      return NextResponse.json(
        { error: '缺少必要参数: category' },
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

    const result = await getShortDramaPage(rawCategory, pageNum, pageSize);

    const cacheTime = await getCacheTime();
    const response = NextResponse.json(result);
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

    record(
      200,
      `category:${rawCategory}|page:${pageNum}|size:${pageSize}|count:${result.list?.length || 0}`,
    );

    return response;
  } catch (error) {
    console.error('[ShortDrama] 获取短剧列表失败:', error);
    record(500);
    return NextResponse.json({ error: '服务器内部错误' }, { status: 500 });
  }
}
