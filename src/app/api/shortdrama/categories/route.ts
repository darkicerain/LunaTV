/* eslint-disable no-console */
import { NextResponse } from 'next/server';

import { getCacheTime } from '@/lib/config';
import { getShortDramaCategoryTree } from '@/lib/shortdrama-sources';

// 强制动态路由，禁用所有缓存
export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';

/**
 * 短剧分类接口（决策 §29）
 *
 * 苹果CMS 的 type_id 各源自定，跨源无意义（实测 id=46 在 lz 是「短剧」、
 * 在 bf 是「大陆综艺」）。旧实现把各源 class 按 `type_id_type_name` 去重后混合
 * 下发，导致同一逻辑分类重复出现、并且选中后其它源会返回综艺/动漫。
 *
 * 这里改为返回按**分类名**跨源聚合的规范分类，前台用名字作为选中值，
 * list 接口再把名字还原成各源自己的 type_id。
 */
export async function GET() {
  try {
    const { categories, source } = await getShortDramaCategoryTree();

    if (source === 'fallback') {
      console.warn(
        '[ShortDrama] 后台源分类映射中没有 short 分类，已按默认源分类树名称推断',
      );
    }

    const result = categories.map((cat) => ({
      type_name: cat.name,
      source_count: cat.bindings.length,
    }));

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

    return response;
  } catch (error) {
    console.error('[ShortDrama] 获取短剧分类失败:', error);
    return NextResponse.json({ error: '服务器内部错误' }, { status: 500 });
  }
}
