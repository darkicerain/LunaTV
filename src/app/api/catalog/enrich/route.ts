import { NextRequest, NextResponse } from 'next/server';

import { catalogApiGuard } from '@/lib/catalog/api-auth';
import { matchProfilesMissingDouban } from '@/lib/catalog/douban-match';
import { enrichCluster, enrichProfiles } from '@/lib/catalog/enrich';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/catalog/enrich
 * 元数据充实（CATALOG_DESIGN.md §4.6，优先级 豆瓣 > TMDB > CMS）。
 * body:
 *  - { clusterId, doubanId?, tmdbId? }：充实单个档案
 *  - { batch: true, limit?, onlyMissingPoster? }：批量处理（默认 50 个缺海报档案）
 *  - { matchDouban: true, limit? }：为没有 douban ID 的档案做豆瓣搜索相似度匹配并充实
 */
export async function POST(request: NextRequest) {
  const denied = await catalogApiGuard(request);
  if (denied) return denied;

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: '请求体应为 JSON' }, { status: 400 });
  }

  if (body?.clusterId) {
    const r = await enrichCluster(String(body.clusterId), {
      forceDoubanId: body.doubanId ? String(body.doubanId) : undefined,
      forceTmdbId: body.tmdbId ? String(body.tmdbId) : undefined
    });
    return NextResponse.json(r);
  }

  if (body?.matchDouban) {
    const limit = Number.isFinite(Number(body.limit)) ? Number(body.limit) : 20;
    const r = await matchProfilesMissingDouban({
      limit,
      kinds: Array.isArray(body.kinds) ? body.kinds.map(String) : undefined
    });
    return NextResponse.json(r);
  }

  if (body?.batch) {
    const limit = Number.isFinite(Number(body.limit)) ? Number(body.limit) : 50;
    const r = await enrichProfiles({
      limit,
      onlyMissingPoster: body.onlyMissingPoster !== false,
      kinds: Array.isArray(body.kinds) ? body.kinds.map(String) : undefined
    });
    return NextResponse.json(r);
  }

  return NextResponse.json({ error: '需要 clusterId 或 batch=true' }, { status: 400 });
}
