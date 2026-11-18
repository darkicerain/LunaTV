import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { listClusterSources } from '@/lib/catalog/cluster';
import { getCatalogStore } from '@/lib/catalog/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/catalog/cluster/:id/sources?check=1
 * 换源专用：返回各成员的可播放状态（直链缓存命中即视为可播）。
 * check=1 时额外对未命中的成员做轻量 HEAD 探测（可选，成本高）。
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ clusterId: string }> }
) {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo?.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const store = getCatalogStore();
  if (!store) return NextResponse.json({ enabled: false });

  const { clusterId } = await params;
  const { searchParams } = new URL(request.url);
  const wantLinks = searchParams.get('links') === '1';

  const sources = await listClusterSources(clusterId, { links: wantLinks });
  return NextResponse.json({
    enabled: true,
    clusterId,
    sources: sources.map((s) => ({
      sourceKey: s.sourceKey,
      vodId: s.vodId,
      episodeCount: s.episodeCount,
      playable: s.cached,
      links: s.links,
      episodeTitles: s.episodeTitles
    })),
    count: sources.length
  });
}
