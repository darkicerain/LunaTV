/* eslint-disable no-console */
import { NextRequest, NextResponse } from 'next/server';

import { getCacheTime } from '@/lib/config';
import {
  getDbQueryCount,
  recordRequest,
  resetDbQueryCount,
} from '@/lib/performance-monitor';
import {
  getShortDramaPage,
  getShortDramaPicks,
} from '@/lib/shortdrama-sources';

// 强制动态路由，禁用所有缓存
export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';

/**
 * 短剧推荐接口（决策 §29）
 *
 * 不带 category 时：每个具备 short 能力的源只贡献一条分类首页，避免某个源占满推荐位；
 * 带 category（规范分类名）时：按该分类在各源自己的 type_id 取第一页。
 */
export async function GET(request: NextRequest) {
  const startTime = Date.now();
  const startMemory = process.memoryUsage().heapUsed;
  resetDbQueryCount();

  const record = (statusCode: number) =>
    recordRequest({
      timestamp: startTime,
      method: 'GET',
      path: '/api/shortdrama/recommend',
      statusCode,
      duration: Date.now() - startTime,
      memoryUsed: (process.memoryUsage().heapUsed - startMemory) / 1024 / 1024,
      dbQueries: getDbQueryCount(),
      requestSize: 0,
      responseSize: 0,
    });

  try {
    const { searchParams } = request.nextUrl;
    const category = searchParams.get('category');
    const sizeParam = searchParams.get('size');
    const pageSize = sizeParam ? parseInt(sizeParam) : 10;

    if (!Number.isFinite(pageSize) || pageSize < 1) {
      record(400);
      return NextResponse.json({ error: '参数格式错误' }, { status: 400 });
    }

    const list = category
      ? (await getShortDramaPage(category, 1, pageSize)).list
      : await getShortDramaPicks(pageSize);

    const cacheTime = await getCacheTime();
    const response = NextResponse.json(list);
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
    console.error('[ShortDrama] 获取推荐短剧失败:', error);
    record(500);
    return NextResponse.json({ error: '服务器内部错误' }, { status: 500 });
  }
}
